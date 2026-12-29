import assert from 'node:assert/strict';
import * as childProcess from 'node:child_process';
import {realpathSync} from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {loadPrithaRuntimeEnv} from '../../scripts/lib/env.mjs';
import {resolvePrithaStatePathFrom} from '../../scripts/lib/paths.mjs';
import {providerSettingsSnapshot,RuntimeSettingsStore} from '../../scripts/lib/runtime-settings-store.mjs';
import {readProviderCredential} from '../../scripts/lib/provider-credential.mjs';
import {TASK_TRANSPORTS} from '../../scripts/lib/provider-profile.mjs';
import {ClaudeProviderService} from '../../scripts/claude/provider-service.mjs';
import {NeuralDeepProviderService} from '../../scripts/neuraldeep/provider-service.mjs';
import {CompatibleProviderService} from '../../scripts/openai-compatible/provider-service.mjs';
import {startClaudeCodeRun} from '../../scripts/claude-code-runner.mjs';
import {startNeuralDeepRun} from '../../scripts/neuraldeep-codex.mjs';
import {startCompatibleRun} from '../../scripts/openai-compatible-codex.mjs';
import {GoogleProviderService} from '../../scripts/google-antigravity/service.mjs';
import {startGoogleRun} from '../../scripts/google-antigravity/runner.mjs';
import {CursorProviderService} from '../../scripts/cursor-grok/service.mjs';
import {startCursorRun} from '../../scripts/cursor-grok/runner.mjs';
import {startDirectChat} from '../../scripts/openai-compatible/direct-chat.mjs';
import {readLocalServerConfiguration,startOwnedLocalServer} from '../../scripts/openai-compatible/owned-local-server.mjs';
import {load} from './task-chat-gateway.mjs';
import {workspaceBackend} from './task-chat-workspace.mjs';
import {AcpStdio} from '../../scripts/lib/acp/stdio.mjs';

// Observe accepted writes on the real ACP pipe. Catalogue probes have no
// workspace MCP server. Keep only the test prompts from actual task sessions.
export function observeCursorPrompts(t){
  const sessions=new WeakMap(),calls=[];
  const {write,receive}=AcpStdio.prototype;
  AcpStdio.prototype.write=function(frame){
    const result=write.call(this,frame);
    const {method,params}=frame;
    if(['session/new','session/resume','session/load'].includes(method) && params.mcpServers?.some(s=>s.name==='pritha'))
      sessions.set(this,{method,restoredId:params.sessionId});
    if(method==='session/prompt' && sessions.has(this)){
      const text=params.prompt.map(part=>part.text).join('\n');
      calls.push({...sessions.get(this),sessionId:params.sessionId,text});
    }
    return result;
  };
  AcpStdio.prototype.receive=function(frame){
    const session=sessions.get(this);
    if(session && this.outgoing.get(frame.id)?.method===session.method && frame.result)
      session.confirmedId=frame.result.sessionId ?? frame.result._meta?.sessionId;
    return receive.call(this,frame);
  };
  t.after(()=>{Object.assign(AcpStdio.prototype,{write,receive});});
  return {calls,get entries(){
    const text=calls.at(-1)?.text;
    assert.ok(text,'Expected an actual Cursor ACP task prompt');
    const lines=text.split('\n'),packets=lines.filter(line=>line.startsWith('{"deliveryId":'));
    assert.equal(packets.length,lines.filter(line=>line==='Pritha Task Chat handoff v1').length);
    assert.ok(packets.length<=1,'Only one reviewed packet can be sent in a prompt');
    return packets.length?JSON.parse(packets[0]).entries:[];
  }};
}

async function nativeCodex(h,binary,model,startsWithCodex,createCodexSeed) {
  const cleanSpawn=(file,args,options)=>{
    const env=Object.fromEntries(['HOME','CODEX_HOME','PATH','TMPDIR','LANG','LC_ALL'].filter(key=>options.env[key]).map(key=>[key,options.env[key]]));
    return childProcess.spawn(file,args,{...options,env});
  };
  const storage=load('storage-identity',{}, {esModuleInterop:true});
  const {AppServerConnection}=load('app-server',{
    'node:child_process':{...childProcess,spawn:cleanSpawn},'./storage-identity':storage,
    './desktop-account':load('desktop-account'),
    '@/lib/pritha-env':{prithaEnvValue:()=>undefined},'@/lib/realtime/pritha-runtime':{},'@/lib/settings/codex-binaries':{},
    '@/lib/settings/codex-model-catalog':{},'@/lib/pritha-paths':{},'./native-requests':{},'./private-store':{},
  },{esModuleInterop:true});
  const providerId='desktop_bundled';
  const connection=new AppServerConnection(providerId,binary,h.f.worktree,()=>{});
  const ownedThreads=new Set();
  const dispatches=[];
  const request=connection.request.bind(connection);
  connection.request=async(method,params,...rest)=>{
    let dispatch;
    if(method==='thread/start')assert.equal(params.cwd,h.f.worktree);
    if(method==='turn/start'){
      assert.ok(ownedThreads.has(params.threadId));
      const packets=params.input.filter(part=>part.type==='text' && part.text.startsWith('Pritha Task Chat handoff v1\n'));
      assert.ok(packets.length<=1,'A native dispatch contains at most one handoff');
      const packet=packets.length?JSON.parse(packets[0].text.split('\n').at(-1)):null;
      dispatch={threadId:params.threadId,entries:packet?.entries ?? [],input:params.input};
      dispatches.push(dispatch);
    }
    const result=await request(method,params,...rest);
    if(dispatch)dispatch.nativeTurnId=result.turn.id;
    if(method==='thread/start'){
      assert.equal(result.thread.cwd,h.f.worktree);
      assert.ok(result.thread.id,'App Server must identify the newly created thread');
      ownedThreads.add(result.thread.id);
      assert.equal(result.model,model);
      assert.equal(result.modelProvider,'openai');
    }
    return result;
  };
  const dispose=async()=>{
    try { for(const threadId of ownedThreads)await request('thread/archive',{threadId}); }
    finally { await connection.dispose(); }
  };
  h.native.runtime.dispose=dispose;
  const account=await connection.request('account/read',{refreshToken:false});
  assert.equal(account.account?.type,'chatgpt','Expected the connected Codex subscription');
  const models=[];
  let cursor;
  do{
    const page=await connection.request('model/list',{includeHidden:true,...(cursor?{cursor}:{})});
    models.push(...page.data);cursor=page.nextCursor;
  }while(cursor);
  const selectedModel=models.find(row=>row.id===model || row.model===model);
  assert.ok(selectedModel,'Configured Codex model missing from account catalogue');
  const modelOptions=[{id:model,inputModalities:selectedModel.inputModalities,
    contextTokens:selectedModel.contextWindow ?? selectedModel.contextWindowTokens,outputTokens:selectedModel.maxOutputTokens}];
  const defaults={
    cwd:h.f.worktree,model,modelProvider:'openai',approvalPolicy:'never',sandbox:'workspace-write',
    config:{web_search:'disabled','shell_environment_policy.inherit':'core'},
    baseInstructions:'Complete the synthetic workspace test using only its exact command. Do not start other tools or access other projects.',
  };
  const view={providerId,availability:'ready',stateIdentityHash:connection.stateIdentityHash,protocol:'app_server',capabilities:{historyPagination:false}};
  let count=0;
  if(startsWithCodex){
    const seed=createCodexSeed && await createCodexSeed(binary,defaults);
    if(seed)ownedThreads.add(seed);
    const initial=seed ? await connection.request('thread/resume',{threadId:seed,...defaults}) : await connection.request('thread/start',defaults);
    const {thread}=initial;
    if(seed){
      assert.equal(thread.id,seed);
      assert.equal(thread.cwd,h.f.worktree);
      assert.equal(initial.model,model);
      assert.equal(initial.modelProvider,'openai');
    }
    connection.markThreadLoaded(thread.id,model);
    await h.native.store.patch(h.binding.chatId,{nativeThreadId:thread.id,stateIdentityHash:connection.stateIdentityHash,modelId:model});
  }
  // When Codex is a destination, Task Chat creates its binding during commit.
  h.native.runtime={
    provider:async()=>({providerId,view}),effectiveProvider:async()=>({providerId,view}),
    status:async()=>({effectiveProvider:providerId,availability:view.availability,providers:[view],models:modelOptions,
      selected:{modelId:model,sandboxMode:'workspace_write',approvalMode:defaults.approvalPolicy}}),
    threadDefaults:()=>defaults,modelOptions:async()=>modelOptions,
    modelInputModalities:async()=>selectedModel.inputModalities,
    connection:async()=>connection,
    readThread:(_provider,threadId,includeTurns)=>connection.request('thread/read',{threadId,includeTurns}),
    historyRequest:(_provider,method,params)=>connection.request(method,params),
    dispose,
  };
  connection.setNotificationHandler((...args)=>h.native.handleNotification(...args));
  async function nextCompletedTurn(session){
    const binding=await h.native.store.get(session);
    const threadId=binding.nativeThreadId;
    assert.ok(ownedThreads.has(threadId),'Read the Codex thread created for this fixture');
    assert.equal(binding.workspace.cwd,h.f.worktree);
    const expected=dispatches[count++];
    assert.ok(expected?.nativeTurnId && expected.threadId===threadId,'Wait for the acknowledged native turn');
    const deadline=Date.now()+150000;
    do{
      let data;
      try { data=await connection.request('thread/read',{threadId,includeTurns:true}); }
      catch(error){
        // The first acknowledgement can precede creation of the readable history.
        if(count!==1 || error.rpcCode!==-32601 || error.message!=='list_turns is not supported yet')throw error;
        await delay(120);
        continue;
      }
      const turn=data.thread.turns.find(row=>row.id===expected.nativeTurnId);
      if(turn?.status==='completed' && !h.native.activeTurns.has(session))return turn;
      if(turn?.status==='failed' || turn?.status==='interrupted')throw new Error('native_turn_'+turn.status);
      await delay(120);
    }while(Date.now()<deadline);
    throw new Error('native_completion_timeout');
  }
  return {route:{connectorId:'codex',transport:TASK_TRANSPORTS.codex,modelId:model},dispatches,nextCompletedTurn,
    get wire(){return dispatches.at(-1)?.entries;},async completed(_step,session,proof){
    const turn=await nextCompletedTurn(session);
    const matching=turn.items.filter(row=>row.type==='commandExecution' && row.aggregatedOutput?.trim()===proof);
    assert.deepEqual(matching.map(row=>row.exitCode),[0],'Expected one native command returning the fresh test proof; observed '+JSON.stringify(
      turn.items.map(row=>({type:row.type,exitCode:row.exitCode,bytes:row.aggregatedOutput?.length}))));
  }};
}

export function liveInstance(){
  const a=loadPrithaRuntimeEnv({target:{...process.env}});
  const real={root:a.root,stateRoot:a.stateRoot,env:a.target};
  const getPath=(...parts)=>resolvePrithaStatePathFrom(real,'private',...parts);
  const doc=new RuntimeSettingsStore(getPath('interface-lab','pritha-control-center','realtime','runtime-settings.json'),{allowedRoot:a.stateRoot}).read();
  const presets=providerSettingsSnapshot(doc,{legacy:doc}).providerPresets;
  return {real,getPath,presets,summaryRoute:doc.contextSummary?.route ?? null};
}

export async function liveExecutors(h,ids,{real,getPath,presets},{maxTurnMs=240000,createCodexSeed,localFetch}={}){
  const binary=(variable,name)=>realpathSync(real.env[variable] || childProcess.execFileSync('/usr/bin/which',[name],{encoding:'utf8'}).trim());
  const credential=id=>readProviderCredential(id,real);
  const result={};
  for(const id of new Set(ids)){
    const options={...real,privateRoot:getPath('task-chat',id),readCredential:credential};
    const config={...presets[id],sandbox:'workspace-write',timeoutMs:Math.min(presets[id].timeoutMs,maxTurnMs)};
    const route={connectorId:id,modelId:config.modelId,transport:TASK_TRANSPORTS[id]};
    let service,snapshot,resolveConfiguration,preflight,launch,beforeRequest;
    if(id==='codex'){
      result[id]=await nativeCodex(h,binary('PRITHA_CODEX_CHAT_CLI_BIN','codex'),config.modelId,ids[0]==='codex',createCodexSeed);
      continue;
    }
    if(id==='claude'){
      const claudeBin=binary('PRITHA_CLAUDE_CLI_BIN','claude');
      service=new ClaudeProviderService({...options,claudeBin});
      resolveConfiguration=preset=>service.resolveConfiguration(preset);
      route.modelId=(await resolveConfiguration(config)).modelId;
      preflight=async b=>(await service.require(b.executionConfig)).capabilities;
      snapshot=(_model,preset)=>service.snapshot(preset || config);
      launch=opts=>startClaudeCodeRun({...opts,root:real.root,claudeBin,allowSearch:false},{readCredential:credential});
    }else if(id==='neuraldeep'){
      const codexBin=binary('PRITHA_CODEX_CHAT_CLI_BIN','codex');
      // Start this thread with an empty account cache. Credentials still come
      // from its registered instance, exactly as they do for the real runner.
      service=new NeuralDeepProviderService({
        ...options,codexBin,stateRoot:h.stateRoot,
        privateRoot:path.join(h.stateRoot,'private','task-chat','neuraldeep'),
      });
      preflight=b=>service.require(b.modelId);
      snapshot=model=>service.snapshot(model || config.modelId);
      launch=opts=>startNeuralDeepRun({...opts,root:real.root,codexBin,allowSearch:false},{readCredential:credential});
    }else if(['local','deepseek','openrouter'].includes(id)){
      const local=id==='local',codexBin=local?undefined:binary('PRITHA_CODEX_CHAT_CLI_BIN','codex');
      if(local)route.transport=config.transport='chat-completions-tools';
      service=new CompatibleProviderService({...options,connectorId:id,codexBin});
      resolveConfiguration=preset=>service.pinConfiguration(preset);
      preflight=async b=>(await service.require(b.executionConfig)).capabilities;
      snapshot=(_model,preset)=>service.snapshot(preset || config);
      if(!local)beforeRequest=b=>service.require(b.executionConfig);
      launch=local?opts=>startDirectChat({...opts,connectorId:id,root:real.root},{
        fetchImpl:localFetch,
        localConfiguration:(_options,preset)=>readLocalServerConfiguration(real,preset),
        startLocalServer:(options,config)=>startOwnedLocalServer({...options,root:real.root,stateRoot:real.stateRoot},config),
      }):opts=>startCompatibleRun({...opts,connectorId:id,codexBin,root:real.root},{readCredential:credential});
    }else if(id==='google' || id==='cursor'){
      const google=id==='google';
      service=google?new GoogleProviderService(real):new CursorProviderService(real);
      snapshot=(_model,preset)=>service.snapshot(preset || config);
      const catalogue=await snapshot();
      assert.equal(catalogue.status,'ready',catalogue.error?.code);
      const model=catalogue.models.find(m=>m.id===catalogue.model?.id && (google || m.selection==='exact'));
      assert.ok(model,'Select an exact account model before the live test');
      route.modelId=config.modelId=model.id;
      resolveConfiguration=preset=>service.pinConfiguration(preset);
      preflight=async b=>(await service.require(b.executionConfig)).capabilities;
      beforeRequest=b=>service.assertAccount(b.executionConfig.credentialIdentity);
      launch=opts=>(google?startGoogleRun:startCursorRun)({...opts,root:real.root},service);
    }
    const backend=workspaceBackend(h,id,{configuration:()=>config,preflight,resolveConfiguration,beforeRequest,launch},snapshot);
    result[id]={route,backend};
  }
  return result;
}
