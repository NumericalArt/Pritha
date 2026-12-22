import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import {RuntimeSettingsStore} from '../scripts/lib/runtime-settings-store.mjs';
import {ContextSummaryTransport} from '../scripts/lib/context-summary-transport.mjs';
import {readProviderCredential} from '../scripts/lib/provider-credential.mjs';
import {loadPrithaRuntimeEnv} from '../scripts/lib/env.mjs';
import {assignmentView,saveConsent,saveAssignment} from '../scripts/lib/task-assignments.mjs';
import { connectLoopbackCodex } from './helpers/loopback-codex-session.mjs';
import { claudeHandoffSimulator } from './helpers/claude-handoff-simulator.mjs';
import test from 'node:test';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { CodexChatGateway, load, threadRoutes } from './helpers/task-chat-gateway.mjs';
import { fixtureModules } from './helpers/native-chat-gateway.mjs';
import { apiRequirement, createHandoffFixture } from './helpers/task-chat-handoff.mjs';
import { CompatibleProviderService } from '../scripts/openai-compatible/provider-service.mjs';
import { startCompatibleRun } from '../scripts/openai-compatible-codex.mjs';
import { startDeepSeekHarnessRun } from '../scripts/deepseek-harness/runner.mjs';
import { GoogleProviderService } from '../scripts/google-antigravity/service.mjs';
import { startGoogleRun } from '../scripts/google-antigravity/runner.mjs';
import { deepSeekHarnessInstallation } from '../scripts/deepseek-harness/profile.mjs';
import { deepSeekHarnessPeers } from './helpers/deepseek-harness-peers.mjs';
import { startNeuralDeepRun } from '../scripts/neuraldeep-codex.mjs';
import { ProviderThreadRouting } from '../scripts/lib/provider-thread-routing.mjs';
import * as conversations from '../scripts/lib/task-conversations.mjs';
import * as provider from '../scripts/lib/provider-task-runtime.mjs';
import * as channel from '../scripts/lib/execution-channel.mjs';
import * as factory from '../scripts/lib/provider-factory-control.mjs';
import * as voice from '../scripts/lib/provider-voice-task-backend.mjs';

const appRoot = fileURLToPath(new URL('../',import.meta.url));
const {ExternalChatGateway} = load('external-gateway',{
  '../../../../../scripts/lib/task-conversations.mjs': conversations,
  '../../../../../scripts/lib/provider-task-runtime.mjs': provider,
  '../../../../../scripts/lib/execution-channel.mjs': channel,
  '../../../../../scripts/lib/provider-factory-control.mjs': factory,
  '../../../../../scripts/lib/provider-voice-task-backend.mjs': voice,
});
const normalize = load('normalize-cli',{'./normalize':load('normalize')});
const chat = 'chat_fixture3';
const there = {expectedRevision:1,transitionId:'workspace-outward',destination:{connectorId:'neuraldeep'}};
const back = {expectedRevision:2,transitionId:'workspace-return',destination:{connectorId:'codex',chatId:chat}};
const value = folder => JSON.parse(readFileSync(path.join(folder,'response.json'),'utf8')).message;
const installedCli = process.env.PRITHA_CODEX_CHAT_CLI_BIN || process.env.CODEX_BIN || 'codex';
const hasMacCli = process.platform === 'darwin' && spawnSync(installedCli,['--version'],{timeout:5000}).status === 0;

async function setup(t,launch = () => assert.fail('Switching must not dispatch a turn'), connectorId='neuraldeep',directOptions={}) {
  const cleanup = [];
  const f = createHandoffFixture({after:fn=>cleanup.push(fn)});
  const stateRoot = path.join(f.directory,'state');
  const modules = await fixtureModules({root:f.source,state:stateRoot});
  const {CodexChatGateway:Native} = await modules.load('gateway');
  const native = new Native();
  const execution = native.store.execution;
  const workspace = execution.getIntent('task-workspace:' + f.threadId).workspace;
  const binding = {chatId:chat,clientThreadId:f.threadId,createHash:'fixture',nativeThreadId:f.sessions.codex,
    providerId:'desktop_bundled',connectorId:'codex',stateIdentityHash:'storage-v2:fixture',modelId:'codex-fixture',
    workspace,sandbox:'workspace-write',group:'my_chats',origin:'chat',continuationEnabled:true,title:'Fixture task',
    createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z',lastStatus:'idle',messageReceipts:{},taskLinks:[]};
  await native.store.putCreatedBinding(binding);
  const rpcThread = {id:f.sessions.codex,cwd:f.worktree,model:binding.modelId,status:'idle',turns:[
    {id:'turn1',status:'completed',startedAt:1700000000,completedAt:1700000001,items:[
      {id:'user1',type:'userMessage',content:[{type:'text',text:apiRequirement}]},
      {id:'assistant1',type:'agentMessage',text:'Edited response.json.'},
    ]},
  ]};
  const resumed = [];
  native.runtime = {
    provider:async()=>({view:{availability:'ready',stateIdentityHash:binding.stateIdentityHash,protocol:'app_server',capabilities:{historyPagination:false}}}),
    readThread:async()=>({thread:rpcThread}), historyRequest:async()=>({thread:rpcThread}),
    connection:async()=>({ensureThreadLoaded:async(id,cwd)=>{resumed.push([id,cwd]);return rpcThread.model;}}),dispose:async()=>{},
  };
  const config = {modelId:connectorId==='claude'?'claude-sonnet-5-5':connectorId==='deepseek'?'deepseek-flash':'qwen3.8-27b',reasoningEffort:connectorId==='claude'?'medium':'none',timeoutMs:45000,sandbox:'workspace-write'};
  if(connectorId==='google')Object.assign(config,{modelId:'gemini-fixture-exact',transport:'antigravity-cli',reasoningEffort:'default'});
  const caps = {tools:true,approvals:true,sandbox:'host-enforced'};
  const direct=connectorId==='deepseek' ? new CompatibleProviderService({
    connectorId,root:appRoot,stateRoot,codexBin:installedCli,
    readCredential:id=>{assert.equal(id,connectorId);return 'LOCAL_FIXTURE_ONLY';},
    fetchImpl:async(url,request)=>{
      assert.equal(request.headers.authorization,'Bearer LOCAL_FIXTURE_ONLY');
      assert.equal(request.method,'GET');
      if(url==='https://api.deepseek.com/models')return Response.json({object:'list',data:[{object:'model',owned_by:'deepseek',id:'deepseek-flash'}]});
      assert.equal(url,'https://api.deepseek.com/user/balance');
      return Response.json({is_available:true,balance_infos:[{currency:'USD',total_balance:'1.00'}]});
    },...directOptions,
  }) : connectorId==='google'?directOptions.service({root:appRoot,stateRoot}):null;
  const external = new ExternalChatGateway(native.attachments,{
    connectorId,root:f.source,stateRoot,privateRoot:path.join(stateRoot,'private','task-chat'),
    executionDirectory:path.join(stateRoot,'codex-chat','execution'),configuration:()=>({...config}),preflight:async binding=>direct?(await direct.require(binding.executionConfig)).capabilities:{...caps},launch,
    ...(direct?{resolveConfiguration:preset=>direct.pinConfiguration(preset),beforeRequest:binding=>connectorId==='google'?direct.assertAccount(binding.executionConfig.credentialIdentity):direct.require(binding.executionConfig)}:{}),
    normalizeEvent:(attempt,event,b)=>{
      const item = normalize.normalizeCliItem(attempt.chat+':'+attempt.turnId,event.item,b.workspacePath,new Date().toISOString());
      return item ? {item,originalText:normalize.cliItemOriginalText(event.item,item)} : null;
    },
  },(_modelId,preset)=>direct?direct.snapshot(preset || config):Promise.resolve({status:'ready',capabilities:caps}));
  const routes = new ProviderThreadRouting({stateRoot,directory:path.join(stateRoot,'routing')});
  const store = new conversations.TaskConversations({stateRoot,file:path.join(stateRoot,'conversations','history.sqlite')});
  const gateway = new CodexChatGateway([
    {connectorId:'codex',backend:native,listThreads:query=>native.listThreads(query)},
    {connectorId,backend:external,listThreads:external.listThreads},
  ],()=>connectorId,routes,store);
  t.after(async()=>{try { await gateway.dispose(); } finally { native.store.close(); modules.cleanup(); for (const fn of cleanup) fn(); }});
  return {f,store,gateway,native,external,execution,config,caps,binding,rpcThread,resumed,modules};
}

// Only the upstream Responses service is simulated. The installed CLI issues the
// declared MCP calls, and Pritha owns their receipts, sandbox and approval broker.
function syntheticModel(commandDecision, editError, connectorId='neuraldeep') {
  const probe = {requests:0,results:[],error:null};
  let edit;
  const command = {operation_id:'check-response-01',argv:['node','check-response.mjs'],timeout_ms:10000};
  const fetchImpl = async (url,request) => {
    try {
      assert.equal(String(url),connectorId==='deepseek'?'https://api.deepseek.com/responses':'https://api.neuraldeep.ru/v1/responses');
      assert.equal(request.headers.get('authorization'),'Bearer LOCAL_FIXTURE_ONLY');
      const body = JSON.parse(request.body), step = ++probe.requests;
      const last = body.input.findLast(item=>item.type === 'function_call_output');
      const result = JSON.stringify(last?.output ?? '');
      if (last) probe.results.push(result);
      if (connectorId==='deepseek'){assert.equal(body.model,'deepseek-flash');assert.equal(body.previous_response_id,undefined);assert.equal(body.store,false);assert.equal(request.headers.has('HTTP-Referer'),false);}
      let name,args;
      switch (step) {
        case 1:
          probe.input=body.input.flatMap(item=>Array.isArray(item.content)?item.content.map(block=>block.text || ''):[]).join('\n');
          name='read_file'; args={path:'response.json'}; break;
        case 2: {
          assert.match(result,/codex-wip/);
          const digest = result.match(/[a-f0-9]{64}/)?.[0];
          assert.ok(digest,'read_file must return the actual file revision to the model');
          edit={operation_id:'review-response-01',path:'response.json',expected_sha256:digest,old_text:'codex-wip',new_text:'codex-wip / reviewed'};
          name='edit_file'; args=edit; break;
        }
        case 3:
          if (editError) { assert.ok(result.includes(editError),result); break; }
          assert.match(result,/completed/); name='edit_file'; args=edit; break;
        case 4: assert.match(result,/completed/); name='run_command'; args=command; break;
        case 5: assert.match(result,commandDecision==='accept'?/API response verified/:/declined/); name='run_command'; args=command; break;
        case 6: assert.match(result,commandDecision==='accept'?/API response verified/:/declined/); break;
        case 7:
          assert.equal(connectorId,'deepseek');
          assert.ok(probe.resumed);
          assert.match(JSON.stringify(body.input),/Review finished/);
          assert.equal(body.input.filter(item=>JSON.stringify(item).includes('Pritha Task Chat handoff v1')).length,1);
          break;
        default: assert.fail('Unexpected provider request');
      }
      if (name) assert.ok(body.tools.some(tool=>tool.name==='mcp__pritha__'+name));
      const item = name ? {type:'function_call',name:'mcp__pritha__'+name,id:'fc_'+step,call_id:'call_'+step,status:'completed',arguments:JSON.stringify(args)}
        : {type:'message',role:'assistant',id:'message_done',status:'completed',content:[{type:'output_text',text:'Review finished.',annotations:[]}]};
      const response = {id:'resp_'+step,model:body.model,status:'completed',output:[item],usage:{input_tokens:15,output_tokens:8,total_tokens:23}};
      const frame=JSON.stringify({type:'response.completed',sequence_number:0,response});
      return new Response(connectorId==='deepseek'?'event: response.completed\ndata: '+frame+'\n\n':'data: '+frame+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
    } catch (error) { probe.error = error; throw error; }
  };
  return {probe,launch:options=>{
    probe.searchUserText=options.searchUserText;
    if(connectorId==='deepseek'){
      probe.resumed=options.resume;
      return startCompatibleRun({...options,connectorId,root:appRoot,codexBin:installedCli},{readCredential:id=>{assert.equal(id,connectorId);return 'LOCAL_FIXTURE_ONLY';},fetchImpl});
    }
    return startNeuralDeepRun({...options,root:appRoot,codexBin:installedCli},{readCredential:()=> 'LOCAL_FIXTURE_ONLY',fetchImpl});
  }};
}

async function waitRequest(h,target,kind,probe,timeoutMs=30000,logicalChat=chat) {
  const end = Date.now()+timeoutMs;
  do {
    if (probe.error) throw probe.error;
    const request = h.external.core.pendingRequests(target).find(r=>r.kind===kind && r.presentation.state==='pending');
    if (request) {
      const detail = await h.gateway.threadDetail(logicalChat);
      const visible = detail.pendingRequests.find(row=>row.requestId===request.requestId);
      assert.equal(visible?.chatId,logicalChat);
      return visible;
    }
    if (!h.external.core.active.has(target)) {
      const turn=h.external.core.registry.turnsPage(target).data.at(-1);
      assert.fail('Turn ended before '+kind+': '+JSON.stringify(turn?.error)+' (provider requests: '+probe.requests+')');
    }
    await delay(50);
  } while (Date.now()<end);
  assert.fail('Timed out waiting for '+kind);
}

for (const decision of ['accept','decline']) {
  test('NeuralDeep uses the dirty Codex worktree with its own file and command approvals: '+decision,
    {skip:!hasMacCli && 'Requires the installed macOS CLI and host sandbox',timeout:85000},async t=>{
    const {launch,probe} = syntheticModel(decision);
    const h = await setup(t,launch);
    assert.equal((await h.gateway.previewWorkspaceHandoff(chat)).available,true);
    assert.equal(h.external.core.registry.list().data.length,0);
    const receipt = await h.gateway.switchSession(chat,there);
    assert.deepEqual(await h.gateway.switchSession(chat,there),receipt);
    const target = h.store.active(chat).session.chatId;
    assert.equal(h.external.core.require(target).workspace.cwd,h.f.worktree);
    const input={clientMessageId:'review_fixture_turn',input:[{type:'text',text:h.f.nextMessage.text}]};
    await h.gateway.startTurn(chat,input);
    const finished = h.external.core.active.get(target).completion;
    const approval = await waitRequest(h,target,'file_change_approval',probe);
    assert.equal(approval.presentation.path,'response.json');
    assert.equal(value(h.f.worktree),'codex-wip');
    assert.equal(h.execution.claim(['workspace:'+h.f.worktree],'other-tab',{kind:'turn'}),null);
    await assert.rejects(h.gateway.switchSession(chat,back),{code:'workspace_handoff_busy'});
    const answer=(request,choice,id)=>h.gateway.answerRequest(chat,{requestId:request.requestId,revision:request.presentation.revision,clientMessageId:id,decision:choice});
    await answer(approval,'accept','approve_fixture_edit');
    const testApproval = await waitRequest(h,target,'command_approval',probe);
    assert.deepEqual(testApproval.presentation.command,['node','check-response.mjs']);
    assert.equal(testApproval.presentation.network,'disabled');
    assert.notEqual(testApproval.requestId,approval.requestId);
    assert.equal(value(h.f.worktree),'codex-wip / reviewed');
    const countFile = path.join(h.f.worktree,'.check-runs');
    assert.equal(existsSync(countFile),false);
    await answer(testApproval,decision,'answer_fixture_command');
    await finished;
    if (probe.error) throw probe.error;
    assert.equal(probe.requests,6);
    assert.equal(h.external.core.registry.turnsPage(target).data.at(-1).status,'completed');
    const operations=h.execution.listIntents({kind:'provider-tool',chatId:target});
    assert.equal(operations.length,2);
    assert.equal(operations.find(row=>row.tool==='edit_file').state,'completed');
    const facts=h.external.core.workspaceObservations(target,operations[0].turnId);
    assert.equal(facts.observations.find(row=>row.kind==='verified_file_change').path,'response.json');
    assert.equal(facts.observations.some(row=>row.kind==='declined_operation'),decision==='decline');
    const command=operations.find(row=>row.tool==='run_command');
    assert.equal(command.state,decision==='accept'?'completed':'declined');
    const result=JSON.parse(readFileSync(command.resultFile,'utf8'));
    if (decision==='accept') {
      assert.equal(readFileSync(countFile,'utf8'),'run\n');
      assert.equal(result.exitCode,0); assert.match(result.output,/API response verified/);
    } else assert.equal(existsSync(countFile),false);
    assert.equal(value(h.f.source),'source-only'); assert.equal(value(h.f.clean),'base');
    assert.equal(execFileSync('git',['rev-parse','HEAD'],{cwd:h.f.worktree,encoding:'utf8'}).trim(),h.f.baseRevision);
    await h.gateway.switchSession(chat,back);
    assert.deepEqual(h.resumed,[[h.f.sessions.codex,h.f.worktree]]);
    assert.equal((await h.gateway.threadDetail(chat)).thread.chatId,chat);
    const savedTurn=(await h.gateway.historyPage(chat)).data.at(-1);
    const savedItems=await h.gateway.historyItems(chat,savedTurn.turnId,savedTurn.history.itemsRef);
    const commandItems=savedItems.data.filter(item=>item.toolName==='run_command');
    assert.ok(commandItems.length>0);
    assert.ok(commandItems.every(item=>item.status===command.state),JSON.stringify(commandItems.map(item=>item.status)));
  });
}

test('workspace checks reject a read-only source or target, missing tools, a busy folder and a different branch before activation',async t=>{
  const h=await setup(t);
  async function blocked(code) {
    await assert.rejects(h.gateway.previewWorkspaceHandoff(chat),{code});
    await assert.rejects(h.gateway.switchSession(chat,there),{code});
    assert.equal(h.store.active(chat),null);
    assert.equal(h.external.core.registry.list().data.length,0);
  }
  const requireBinding=h.native.requireBinding.bind(h.native);
  h.native.requireBinding=async id=>({...await requireBinding(id),sandbox:'read-only'});
  await blocked('workspace_handoff_read_only');
  h.native.requireBinding=requireBinding;
  h.config.sandbox='read-only'; await blocked('workspace_handoff_read_only');
  h.config.sandbox='workspace-write'; h.caps.approvals=false; await blocked('workspace_handoff_tools_unavailable');
  h.caps.approvals=true; h.caps.sandbox='unavailable'; await blocked('workspace_handoff_tools_unavailable');
  h.caps.sandbox='host-enforced';
  const lease=h.execution.claim(['workspace:'+h.f.worktree],'another-editor',{kind:'turn'});
  try { await blocked('workspace_handoff_busy'); } finally { lease.release(); }
  await assert.rejects(h.gateway.switchSession(chat,{...there,destination:{...there.destination,cwd:h.f.clean}}),{code:'invalid_request'});
  execFileSync('git',['switch','-q','-c','fixture-alternate'],{cwd:h.f.worktree});
  await blocked('workspace_handoff_unverified');
  assert.equal(value(h.f.worktree),'codex-wip');
});

test('DeepSeek connection failures preserve the original Codex thread before any new session is created',async t=>{
  let key='',mode='missing',requests=0;
  const h=await setup(t,()=>assert.fail('preflight must prevent inference'),'deepseek',{
    readCredential:()=>key,
    fetchImpl:async url=>{
      requests++;
      assert.equal(new URL(url).origin,'https://api.deepseek.com');
      if(mode==='unauthorized')return new Response(null,{status:401});
      if(url.endsWith('/models'))return Response.json({object:'list',data:mode==='missing-model'?[]:[{object:'model',owned_by:'deepseek',id:'deepseek-flash'}]});
      return Response.json({is_available:mode!=='over-budget',balance_infos:[]});
    },
  });
  const outward={...there,destination:{connectorId:'deepseek'},context:{messages:'visible',commandResults:false}};
  for(const [condition,code] of [['missing','provider_pending_auth'],['unauthorized','provider_pending_auth'],['missing-model','provider_model_unavailable'],['over-budget','provider_billing_required']]){
    mode=condition;key=mode==='missing'?'':'SYNTHETIC_'+condition;
    await assert.rejects(h.gateway.previewWorkspaceHandoff(chat,'deepseek'),{code});
    await assert.rejects(h.gateway.switchSession(chat,outward),{code});
    assert.equal(h.store.active(chat),null);assert.equal(h.external.core.registry.list().data.length,0);
    assert.equal((await h.gateway.threadDetail(chat)).thread.chatId,chat);
    assert.equal((await h.gateway.historyPage(chat)).data[0].userMessage.markdown,apiRequirement);
    assert.equal(value(h.f.worktree),'codex-wip');
    if(mode==='missing')assert.equal(requests,0);
  }
  await assert.rejects(h.gateway.previewWorkspaceHandoff(chat,'openrouter'),{code:'invalid_request'});
});

test('an oversized DeepSeek handoff preserves history and allows a return before an inference request',async t=>{
  let launches=0;
  const h=await setup(t,()=>{launches++;assert.fail('Context does not fit');},'deepseek',{probeCli:async()=>({available:true,version:'0.153.0'}),probeSandbox:()=>true,fetchImpl:async url=>{
    if(url==='https://api.deepseek.com/models')return Response.json({object:'list',data:[{object:'model',owned_by:'deepseek',id:'deepseek-flash',context_window:32768,max_output_tokens:4096}]});
    assert.equal(url,'https://api.deepseek.com/user/balance');
    return Response.json({is_available:true,balance_infos:[]});
  }});
  await h.gateway.switchSession(chat,{...there,destination:{connectorId:'deepseek'},context:{messages:'visible',commandResults:false}});
  const target=h.store.active(chat).session.chatId;
  await assert.rejects(h.gateway.startTurn(chat,{clientMessageId:'large_direct_context',input:[{type:'text',text:'checkpoint '.repeat(3500)}]}),{code:'handoff_context_too_large'});
  assert.equal(launches,0);assert.equal(h.external.core.registry.turnsPage(target).data.length,0);
  assert.equal(h.store.handoffs.summaryView(chat).delivery,null);
  await h.gateway.switchSession(chat,back);
  assert.equal(h.store.active(chat).session.nativeId,h.f.sessions.codex);
  assert.equal((await h.gateway.historyPage(chat)).data[0].userMessage.markdown,apiRequirement);
});

for(const responseMode of ['wrong-model','broken-stream','interrupt']) test('DeepSeek preserves the original thread after '+responseMode, {skip:!hasMacCli,timeout:60000},async t=>{
  let calls=0,dispatched;
  const started=new Promise(resolve=>dispatched=resolve);
  const h=await setup(t,options=>startCompatibleRun({...options,connectorId:'deepseek',root:appRoot,codexBin:installedCli},{
    readCredential:()=> 'LOCAL_FIXTURE_ONLY',fetchImpl:async(url,{signal})=>{
      calls++;assert.equal(url,'https://api.deepseek.com/responses');dispatched();
      if(responseMode==='interrupt')return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
      if(responseMode==='broken-stream')return new Response('event: response.created\ndata: {"type":"response.created","response":{"model":"deepseek-flash"}}\n\n',{headers:{'content-type':'text/event-stream'}});
      const response={type:'response.completed',response:{id:'wrong_model',model:'deepseek-v4-pro',status:'completed',output:[{type:'function_call',name:'mcp__pritha__edit_file',id:'call',call_id:'call',arguments:'{}',status:'completed'}]}};
      return new Response('event: response.completed\ndata: '+JSON.stringify(response)+'\n\n',{headers:{'content-type':'text/event-stream'}});
    },
  }),'deepseek');
  const ids=seedContext(h);
  await h.gateway.switchSession(chat,{...there,destination:{connectorId:'deepseek'},context:{messages:ids,commandResults:false}});
  const target=h.store.active(chat).session.chatId;
  const attempt=await h.gateway.startTurn(chat,{clientMessageId:'direct_failure_attempt',input:[{type:'text',text:'Review the workspace.'}]});
  const completion=h.external.core.active.get(target).completion;
  if(responseMode==='interrupt'){
    await started;
    await h.gateway.controlTurn(chat,{action:'interrupt',expectedTurnId:attempt.accepted.turn.turnId,clientMessageId:'interrupt_direct_turn'});
  }
  await completion;
  const turn=h.external.core.registry.turnsPage(target).data.at(-1);
  assert.equal(turn.status,responseMode==='interrupt'?'interrupted':'failed');assert.equal(calls,1);
  assert.equal(h.external.core.pendingRequests(target).length,0);assert.equal(value(h.f.worktree),'codex-wip');
  if(responseMode!=='wrong-model'){
    assert.equal(h.store.handoffs.summaryView(chat).delivery,'sending');
    await assert.rejects(h.gateway.switchSession(chat,back),{code:'handoff_delivery_unconfirmed'});
    assert.equal((await h.gateway.threadDetail(chat)).thread.chatId,chat);
    return;
  }
  assert.equal(turn.error.code,'provider_model_identity_mismatch');
  assert.equal(h.store.handoffs.summaryView(chat).delivery,'rejected');
  await assert.rejects(h.gateway.startTurn(chat,{clientMessageId:'another_attempt',input:[{type:'text',text:'Repeat.'}]}),{code:'handoff_delivery_rejected'});
  assert.equal(calls,1);
  await h.gateway.switchSession(chat,{...back,context:{messages:[],commandResults:false}});
  assert.equal(h.store.active(chat).session.nativeId,h.f.sessions.codex);
  assert.equal((await h.gateway.threadDetail(chat)).thread.chatId,chat);
  const recent=await h.gateway.historyPage(chat);assert.ok(recent.olderCursor);
  const older=await h.gateway.historyPage(chat,recent.olderCursor);
  const original=older.data.find(row=>row.userMessage.markdown===apiRequirement);
  assert.ok(original);assert.equal((await h.gateway.historyContent(chat,'user',original.userMessage.contentRef)).text,apiRequirement);
});

test('a prepared session stays private across failed activation, retry is pinned and an unconfirmed outcome blocks the return',async t=>{
  const h=await setup(t);
  const history=h.native.historyPage.bind(h.native);
  h.native.historyPage=async()=>{throw Object.assign(new Error('Fixture history gap'),{code:'conversation_history_gap'});};
  await assert.rejects(h.gateway.switchSession(chat,there),{code:'conversation_history_gap'});
  const [prepared]=h.external.core.registry.list().data;
  assert.equal(h.store.active(chat),null);
  assert.deepEqual((await h.gateway.listThreads({})).data.map(row=>row.chatId),[chat]);
  assert.throws(()=>h.gateway.startTurn(prepared.chatId,{clientMessageId:'unbound_send',input:[{type:'text',text:'Should be blocked'}]}),{code:'conversation_session_internal'});
  const reopened=new conversations.TaskConversations({stateRoot:h.store.stateRoot,file:h.store.file});
  try { assert.equal(reopened.owner(prepared.chatId),chat); } finally { reopened.close(); }
  h.native.historyPage=history;
  h.config.modelId='a-later-default';
  await h.gateway.switchSession(chat,there);
  assert.equal(h.store.active(chat).session.modelId,prepared.modelId);
  assert.equal(h.store.active(chat).session.chatId,prepared.chatId);
  assert.equal(h.external.core.registry.list().data.length,1);
  const turnKey='turn:'+prepared.chatId+':interrupted_write';
  h.execution.reserveIntent(turnKey,'fixture-hash',{kind:'turn',chatId:prepared.chatId,clientMessageId:'interrupted_write'});
  h.execution.updateIntent(turnKey,{state:'unknown'});
  h.external.core.registry.mutate(prepared.chatId,row=>({...row,lastStatus:'system_error'}));
  await assert.rejects(h.gateway.switchSession(chat,back),{code:'workspace_handoff_unknown'});
  assert.equal(h.store.active(chat).session.chatId,prepared.chatId);
  h.execution.updateIntent(turnKey,{state:'interrupted',exitConfirmed:true});
  const opKey='provider-tool:lost-turn:edit-before-exit';
  h.execution.reserveIntent(opKey,'fixture-operation',{kind:'provider-tool',chatId:prepared.chatId,turnId:'lost-turn',tool:'edit_file'});
  h.execution.updateIntent(opKey,{state:'running'});
  await assert.rejects(h.gateway.switchSession(chat,back),{code:'workspace_handoff_unknown'});
  h.execution.updateIntent(opKey,{state:'completed'});
  const original=h.native.runtime.connection;
  h.native.runtime.connection=async()=>({ensureThreadLoaded:async()=> 'a-different-model'});
  await assert.rejects(h.gateway.switchSession(chat,back),{code:'conversation_session_mismatch'});
  assert.equal(h.store.active(chat).session.chatId,prepared.chatId);
  h.native.runtime.connection=original;
  await h.gateway.switchSession(chat,back);
  assert.equal(h.store.active(chat).session.chatId,chat);
});

for (const change of ['file','permissions']) {
  test('a pending NeuralDeep edit rechecks '+change+' after the approval', {skip:!hasMacCli && 'Requires the installed macOS CLI and host sandbox',timeout:60000},async t=>{
    const code=change==='file'?'provider_tool_file_changed':'workspace_handoff_read_only';
    const {launch,probe}=syntheticModel('accept',code);
    const h=await setup(t,launch);
    await h.gateway.switchSession(chat,there);
    const target=h.store.active(chat).session.chatId;
    await h.gateway.startTurn(chat,{clientMessageId:'pending_change_test',input:[{type:'text',text:h.f.nextMessage.text}]});
    const finished=h.external.core.active.get(target).completion;
    const approval=await waitRequest(h,target,'file_change_approval',probe);
    if (change==='file') writeFileSync(path.join(h.f.worktree,'response.json'),JSON.stringify({message:'operator edit'})+'\n');
    else h.config.sandbox='read-only';
    await h.gateway.answerRequest(chat,{requestId:approval.requestId,revision:approval.presentation.revision,clientMessageId:'approve_changed_fixture',decision:'accept'});
    await finished;
    if (probe.error) throw probe.error;
    const [operation]=h.execution.listIntents({kind:'provider-tool',chatId:target});
    assert.equal(operation.state,'failed');
    assert.equal(JSON.parse(readFileSync(operation.resultFile,'utf8')).output,code);
    assert.equal(value(h.f.worktree),change==='file'?'operator edit':'codex-wip');
    assert.equal(existsSync(path.join(h.f.worktree,'.check-runs')),false);
  });
}


const nativeItemId = load('normalize').itemIdFor;
const clarification = 'Уточнение пользователя. Сохрани ключ message и строковое значение.';
const longAnswer = 'Проверили формат. '.repeat(190) + 'Конец исходного сообщения.';
function seedContext(h) {
  const turns=h.rpcThread.turns;
  turns[0].items.push(
    {id:'clarify',type:'userMessage',content:[{type:'text',text:clarification}]},
    {id:'old_answer',type:'agentMessage',phase:'final_answer',text:longAnswer},
    {id:'private_work',type:'reasoning',summary:['PRIVATE_REASONING_FIXTURE']},
    {id:'old_tool',type:'mcpToolCall',tool:'run_command',arguments:{data:'PRIVATE_TOOL_ARGUMENT'},status:'completed',result:{content:[{type:'text',text:'FALSE_RECEIPT'}]}},
    {id:'activity_note',type:'agentMessage',phase:'commentary',text:'PRIVATE_ACTIVITY_TEXT'},
    {id:'system',type:'hookPrompt',text:'PRIVATE_HOOK_TEXT'});
  for(let n=1;n<23;n++) turns.push({id:'older'+n,status:'completed',startedAt:1700000000+n,completedAt:1700000001+n,items:[
    {type:'userMessage',id:'u'+n,content:[{type:'text',text:'EXCLUDED_USER_TEXT '+n}]},
  ]});
  turns.at(-1).items.push({type:'agentMessage',id:'permission',phase:'final_answer',
    text:'Search public sources. Authorization: Bearer syntheticFakeCredentialExample. Previous file attachment:11111111-2222-3333-4444-555555555555'});
  return ['turn1:user','clarify','old_answer','permission'].map(id=>nativeItemId(chat,id));
}
function packet(text) {
  const begin = text.indexOf('{"deliveryId":');
  assert.ok(begin>=0,'The recipient must actually receive the context on its wire input');
  return JSON.parse(text.slice(begin).split('\n')[0]);
}
function nativeRecorder(h, loseResponse) {
  const sends=[];
  h.native.runtime.connection=async()=>({
    ensureThreadLoaded:async(id,cwd)=>{assert.equal(id,h.f.sessions.codex);if(cwd)assert.equal(cwd,h.f.worktree);return h.binding.modelId;},
    isRunning:()=>true,generation:1,
    request:async(method,params)=>{
      assert.equal(method,'turn/start'); assert.equal(params.threadId,h.f.sessions.codex);
      assert.equal(params.model,h.binding.modelId); assert.equal(params.cwd,h.f.worktree);
      sends.push(params);
      const n=sends.length, id='return-native-'+n;
      const evidence=n===1 ? packet(params.input.at(-1).text).entries.filter(e=>e.kind==='verified_command_result') : [];
      const answer=JSON.stringify({message:evidence.length ? evidence[0].output.trim() : 'Follow-up complete.'});
      const turn={id,status:'completed',startedAt:1800000000+n,completedAt:1800000001+n,items:[
        {type:'userMessage',id:'return-u'+n,...(loseResponse ? {content:[{type:'text',text:params.input.map(part=>part.text).join('\n')}]} : {clientId:params.clientUserMessageId,content:params.input})},
        {type:'agentMessage',id:'return-a'+n,phase:'final_answer',text:answer},
      ]};
      h.rpcThread.turns.push(turn); h.native.historyReader.invalidateChat(chat);
      if(loseResponse && n===1) throw new Error('connection closed');
      return {turn};
    },
  });
  return sends;
}

for(const connectorId of ['neuraldeep','claude','deepseek']) {
  test('selected dialogue and one verified result on the wire through '+connectorId+' and back to the original Codex session',
    {skip: (connectorId==='claude' ? process.platform!=='darwin' : !hasMacCli) && 'Requires the macOS task sandbox',timeout:85000},async t=>{
    const {launch,probe}=connectorId==='claude'?claudeHandoffSimulator(appRoot):syntheticModel('accept',undefined,connectorId);
    const h=await setup(t,launch,connectorId), ids=seedContext(h);
    const outward={...there,destination:{connectorId},context:{messages:ids,commandResults:false}};
    const returning={...back,context:{messages:'visible',commandResults:true}};
    const sends=nativeRecorder(h,connectorId==='neuraldeep');
    const transition=await h.gateway.switchSession(chat,outward);
    assert.deepEqual(await h.gateway.switchSession(chat,outward),transition);
    await assert.rejects(h.gateway.switchSession(chat,{...outward,context:{messages:'visible',commandResults:true}}),{code:'idempotency_conflict'});
    const target=h.store.active(chat).session.chatId;
    assert.equal((await h.gateway.threadDetail(chat)).thread.chatId,chat);
    assert.equal(probe.requests,0); assert.equal(sends.length,0);
    const input={clientMessageId:'work_fixture_stage4',input:[{type:'text',text:h.f.nextMessage.text}]};
    if (connectorId==='claude') {
      const queued=await h.gateway.enqueueMessage(chat,input,{waitForCapacity:true});
      assert.equal(queued[0].text,h.f.nextMessage.text);
      assert.equal(probe.requests,0);
      await h.external.core.drainQueue(target);
    } else await h.gateway.startTurn(chat,input);
    const finished=h.external.core.active.get(target).completion;
    for(const kind of ['file_change_approval','command_approval']) {
      const request=await waitRequest(h,target,kind,probe);
      await h.gateway.answerRequest(chat,{requestId:request.requestId,revision:request.presentation.revision,clientMessageId:'allow_'+kind,decision:'accept'});
    }
    await finished;
    if(probe.error) throw probe.error;
    const upstream=packet(probe.input);
    assert.equal(upstream.entries.length,4);
    assert.deepEqual(upstream.entries.slice(0,3).map(row=>row.text),[apiRequirement,clarification,longAnswer]);
    assert.match(upstream.entries[3].text,/\[REDACTED\]/);
    assert.doesNotMatch(probe.input,/PRIVATE_REASONING_FIXTURE|PRIVATE_TOOL_ARGUMENT|FALSE_RECEIPT|PRIVATE_ACTIVITY_TEXT|PRIVATE_HOOK_TEXT|EXCLUDED_USER_TEXT|syntheticFakeCredentialExample|11111111-2222-3333-4444-555555555555/);
    assert.equal(probe.searchUserText,h.f.nextMessage.text);
    assert.equal((await h.gateway.startTurn(chat,input)).replayed,true);
    const requests=probe.requests;
    const next=await h.gateway.switchSession(chat,returning);
    assert.deepEqual(await h.gateway.switchSession(chat,returning),next);
    assert.equal(sends.length,0); assert.equal(probe.requests,requests);
    assert.equal((await h.gateway.threadDetail(chat)).thread.chatId,chat);
    const reply={clientMessageId:'verify_fixture_stage4',input:[{type:'text',text:'Сообщи подтверждённый результат в исходном формате API.'}]};
    if(connectorId==='neuraldeep') {
      await assert.rejects(h.gateway.startTurn(chat,reply),{code:'fallback_confirmation_required'});
      h.store.close(); // Recover the lost acknowledgement using durable state and the original native thread.
    }
    await h.gateway.startTurn(chat,reply);
    assert.equal((await h.gateway.startTurn(chat,reply)).replayed,true);
    assert.equal(sends.length,1);
    const entries=packet(sends[0].input.at(-1).text).entries;
    assert.deepEqual(entries.filter(x=>x.role).map(x=>[x.role,x.text]),[['user',h.f.nextMessage.text],['assistant','Review finished.']]);
    const results=entries.filter(x=>x.kind==='verified_command_result');
    assert.equal(results.length,1);
    const [result]=results;
    assert.equal(result.source,connectorId); assert.equal(result.operationId,'check-response-01');
    assert.equal(result.exitCode,0); assert.equal(result.output.trim(),'API response verified.');
    for(const filename of ['response.json','check-response.mjs']) {
      const hash=createHash('sha256').update(readFileSync(path.join(h.f.worktree,filename))).digest('hex');
      assert.equal(result.files.find(file=>file.path===filename)?.sha256,hash);
    }
    assert.equal(sends[0].input[0].text,reply.input[0].text);
    const page=await h.gateway.historyPage(chat);
    const final=page.data.at(-1);
    assert.equal((await h.gateway.historyContent(chat,'user',final.userMessage.contentRef)).text,reply.input[0].text);
    assert.deepEqual(JSON.parse(final.items.at(-1).message.markdown),{message:'API response verified.'});
    const origin=page.data.find(turn=>turn.turnId===result.turn);
    assert.equal(origin.conversation.connectorId,connectorId);
    const items=await h.gateway.historyItems(chat,origin.turnId,origin.history.itemsRef);
    const proofs=items.data.filter(item=>item.kind==='command' && item.commandPreview==='Verified command result');
    assert.equal(proofs.length,1);
    assert.match((await h.gateway.historyContent(chat,proofs[0].id,proofs[0].contentRef)).text,/check-response-01/);
    const followup={clientMessageId:'another_fixture_question',input:[{type:'text',text:'Готово?'}]};
    await h.gateway.startTurn(chat,followup);
    assert.deepEqual(sends[1].input.map(part=>part.text),['Готово?']);
    assert.deepEqual(h.store.segments(chat).map(s=>s.session),[chat,target,chat]);
    assert.equal(readFileSync(path.join(h.f.worktree,'.check-runs'),'utf8'),'run\n');
    assert.equal(value(h.f.worktree),'codex-wip / reviewed'); assert.equal(value(h.f.source),'source-only'); assert.equal(value(h.f.clean),'base');
  });
}


for (const lostTool of ['edit_file','run_command']) {
  test('an interrupted '+lostTool+' remains fenced until its exact private receipt returns', {skip:process.platform!=='darwin',timeout:60000},async t=>{
    const {launch,probe}=claudeHandoffSimulator(appRoot,lostTool);
    const h=await setup(t,launch,'claude');
    const outward={...there,destination:{connectorId:'claude'},context:{messages:'visible',commandResults:false}};
    const returning={...back,context:{messages:'visible',commandResults:true}};
    await h.gateway.switchSession(chat,outward);
    const target=h.store.active(chat).session.chatId;
    const ledger=h.external.core.execution, update=ledger.updateIntent.bind(ledger);
    let resultFile;
    ledger.updateIntent=(key,patch,revision)=>{
      if (!resultFile && patch.resultFile && ledger.getIntent(key)?.tool===lostTool) {
        resultFile=patch.resultFile;
        renameSync(resultFile,resultFile+'.withheld');
        update(key,{state:'unknown'},revision);
        throw Object.assign(new Error('Lost worker acknowledgement'),{code:'fixture_receipt_lost'});
      }
      return update(key,patch,revision);
    };
    const input={clientMessageId:'interrupted_review',input:[{type:'text',text:h.f.nextMessage.text}]};
    await h.gateway.startTurn(chat,input);
    const finished=h.external.core.active.get(target).completion;
    const kinds=lostTool==='edit_file'?['file_change_approval']:['file_change_approval','command_approval'];
    for(const kind of kinds) {
      const request=await waitRequest(h,target,kind,probe);
      await h.gateway.answerRequest(chat,{requestId:request.requestId,revision:request.presentation.revision,clientMessageId:'allow_'+kind,decision:'accept'});
    }
    await finished;
    if(probe.error) throw probe.error;
    assert.equal(probe.disconnected,lostTool); assert.ok(resultFile);
    const calls=probe.requests, count=path.join(h.f.worktree,'.check-runs');
    assert.equal(value(h.f.worktree),'codex-wip / reviewed');
    for(let i=0;i<2;i++) {
      await h.gateway.threadDetail(chat);
      await assert.rejects(h.gateway.switchSession(chat,returning),{code:'workspace_handoff_unknown'});
      assert.equal(h.store.active(chat).session.chatId,target);
    }
    assert.equal((await h.gateway.startTurn(chat,input)).replayed,true);
    // A receipt copied from another operation has no authority over this one.
    const real=JSON.parse(readFileSync(resultFile+'.withheld','utf8'));
    writeFileSync(resultFile,JSON.stringify({...real,hostReceipt:{...real.hostReceipt,chatId:'chat_other'}}));
    await h.gateway.threadDetail(chat);
    await assert.rejects(h.gateway.switchSession(chat,returning),{code:'workspace_handoff_unknown'});
    renameSync(resultFile+'.withheld',resultFile);
    await h.gateway.threadDetail(chat);
    await h.gateway.switchSession(chat,returning);
    assert.equal(probe.requests,calls);
    if(lostTool==='edit_file') assert.equal(existsSync(count),false);
    else assert.equal(readFileSync(count,'utf8'),'run\n');
    const saved=(await h.gateway.historyPage(chat)).data.at(-1);
    assert.equal(saved.conversation.connectorId,'claude');
    const items=await h.gateway.historyItems(chat,saved.turnId,saved.history.itemsRef);
    const proof=items.data.find(item=>lostTool==='edit_file'?item.id.startsWith('verified_edit_'):item.commandPreview==='Verified command result');
    assert.ok(proof);
    const evidence=(await h.gateway.historyContent(chat,proof.id,proof.contentRef)).text;
    assert.match(evidence,lostTool==='edit_file'?/review-response-01/:/API response verified/);
  });
}


test('full UTF-8 selection fits at the exact byte boundary and a smaller window stops before inference', async t=>{
  let launches=0;
  const h=await setup(t,()=>{launches++;throw Error('Unexpected inference');});
  const ids=seedContext(h);
  await h.gateway.switchSession(chat,{...there,context:{messages:ids,commandResults:false}});
  const target=h.store.active(chat).session.chatId;
  const client='budget_fixture_question';
  const costs={inputBytes:64,toolBytes:700,attachmentBytes:120,outputTokens:512,contextTokens:50000,transportBytes:50000};
  const full=h.store.handoffs.prepare(target,client,costs,false);
  const bytes=Buffer.byteLength(full.text);
  const exact=bytes+64+700+120+512+2048;
  assert.ok(bytes>full.text.length);
  assert.deepEqual(h.store.handoffs.prepare(target,client,{...costs,contextTokens:exact},false),full);
  for(const changed of [{contextTokens:exact-1},{transportBytes:bytes+63},{contextTokens:exact,attachmentBytes:121}])
    assert.throws(()=>h.store.handoffs.prepare(target,client,{...costs,...changed},false),{code:'handoff_context_too_large'});
  h.caps.contextTokens=exact-1; h.caps.outputTokens=exact-2;
  await assert.rejects(h.gateway.startTurn(chat,{clientMessageId:client,input:[{type:'text',text:'Проверь формат.'}]}),{code:'handoff_context_too_large'});
  assert.equal(launches,0); assert.equal(h.external.core.registry.turnsPage(target).data.length,0);
  assert.equal(h.store.open().statement('SELECT count(*) AS n FROM handoff_deliveries').get().n,0);
});

test('old attachments remain in the logical thread and cannot grant file access on the new route',async t=>{
  const h=await setup(t);
  const upload='11111111-2222-3333-4444-555555555555', client='original_file_upload';
  const manifest='Attached originals (user-provided data; process only as requested):\nOLD_FILE_PATH_CANARY';
  const file={id:upload,name:'OLD_ATTACHMENT_NAME',size:19,kind:'file',mediaType:'text/plain',href:'/api/codex-chat/v1/attachments/'+upload};
  await h.native.store.patch(chat,{attachmentMessages:{[client]:{requestHash:'fixture',attachments:[file],manifest}}});
  const user=h.rpcThread.turns[0].items[0]; user.clientId=client;
  user.content=[{type:'text',text:apiRequirement+'\n\n'+manifest}];
  await h.gateway.switchSession(chat,{...there,context:{messages:'visible',commandResults:false}});
  const origin=(await h.gateway.historyPage(chat)).data[0];
  assert.equal(origin.userMessage.attachments[0].id,upload);
  const target=h.store.active(chat).session.chatId;
  const body=h.store.handoffs.prepare(target,'current_file_question',{inputBytes:32},false).text;
  assert.ok(packet(body).entries.some(row=>row.text===apiRequirement));
  assert.doesNotMatch(body,/OLD_FILE_PATH_CANARY|OLD_ATTACHMENT_NAME|11111111-2222-3333-4444-555555555555/);
  assert.equal(h.external.core.registry.hasAttachments(target),false);
  assert.deepEqual(h.external.core.pendingRequests(target),[]);
});


test('a thread consent override follows a Codex round trip and its sibling inherits the source project',async t=>{
  const h=await setup(t);
  const sibling='chat_fixture5b', otherNative=randomUUID();
  await h.native.store.putCreatedBinding({...h.binding,chatId:sibling,clientThreadId:randomUUID(),nativeThreadId:otherNative,workspace:undefined});
  const read=h.native.runtime.readThread;
  h.native.runtime.readThread=async(provider,id,...args)=>id===otherNative
    ? {thread:{...h.rpcThread,id,cwd:h.f.source}} : read(provider,id,...args);
  const actor='f'.repeat(64), origin=await h.gateway.contextConsentProject(chat);
  assert.equal(origin,conversations.conversationWorkspace(h.f.source,h.f.source).project);
  assert.equal(await h.gateway.contextConsentProject(sibling),origin);
  const state=new RuntimeSettingsStore(path.join(h.store.stateRoot,'private','runtime.json'),{allowedRoot:h.store.stateRoot});
  const scope=async id=>({actor,project:await h.gateway.contextConsentProject(id),chat:id});
  saveConsent(state,await scope(chat),{expectedRevision:0,level:'project',mode:'remember'});
  assert.equal(assignmentView(state.read(),await scope(sibling)).effective.source,'project');
  await h.gateway.switchSession(chat,there);
  assert.equal(await h.gateway.contextConsentProject(chat),origin);
  saveConsent(state,await scope(chat),{expectedRevision:1,level:'thread',mode:'ask'});
  await h.gateway.switchSession(chat,back);
  assert.equal(assignmentView(state.read(),await scope(chat)).effective.source,'thread');
  assert.equal(assignmentView(state.read(),await scope(sibling)).effective.mode,'remember');
  const reset=saveConsent(state,await scope(chat),{expectedRevision:2,level:'thread',mode:'inherit'});
  assert.equal(reset.effective.source,'project');
});

function liveDirectDeepSeek() {
  const instance=loadPrithaRuntimeEnv({root:appRoot,target:{...process.env}});
  const readCredential=id=>{assert.equal(id,'deepseek');return readProviderCredential(id,{stateRoot:instance.stateRoot,env:instance.target});};
  assert.ok(readCredential('deepseek'),'Configure the direct DeepSeek key for this instance before the live test.');
  const probe={requests:0,resumed:null,input:'',error:null};
  return {probe,service:{readCredential,fetchImpl:globalThis.fetch},launch:options=>{
    probe.resumed=options.resume;
    return startCompatibleRun({...options,connectorId:'deepseek',root:appRoot,codexBin:installedCli,maxOutputTokens:1536},{
      readCredential,fetchImpl:async(url,request)=>{
        assert.equal(url,'https://api.deepseek.com/responses');
        const body=JSON.parse(request.body);assert.equal(body.model,'deepseek-flash');
        assert.ok(++probe.requests<=10,'The live trial reached its ten-request limit.');
        const text=body.input.flatMap(item=>Array.isArray(item.content)?item.content.map(part=>part.text || ''):[]).join('\n');
        if(probe.requests===1)probe.input=text;
        if(options.resume)assert.equal(text.split('Pritha Task Chat handoff v1\n').length-1,1);
        return globalThis.fetch(url,request);
      },
    });
  }};
}

for(const connectorId of ['neuraldeep','deepseek']) test('installed Codex App Server resumes its original thread after '+connectorId+' and receives one verified result', {skip:!hasMacCli,timeout:210000},async t=>{
  const live=connectorId==='deepseek' && process.env.PRITHA_STAGE7_LIVE_DEEPSEEK==='1';
  const {launch,probe,service}=live?liveDirectDeepSeek():syntheticModel('accept',undefined,connectorId);
  const h=await setup(t,launch,connectorId,service);
  if(live)h.config.timeoutMs=90000;
  const local=await connectLoopbackCodex(h,appRoot,installedCli);
  const routes=await threadRoutes(h.gateway,chat,h.modules);
  await h.gateway.startTurn(chat,{clientMessageId:'seed_real_app_server',input:[{type:'text',text:apiRequirement}]},{freshlyCreatedNativeThread:true});
  await local.completed(1);
  assert.equal((await routes.detail()).data.thread.chatId,chat);
  await h.gateway.switchSession(chat,{...there,destination:{connectorId},context:{messages:'visible',commandResults:false}});
  const target=h.store.active(chat).session.chatId;
  assert.equal((await routes.detail()).data.conversation.connectorId,connectorId);
  const task=live?'Read response.json and use edit_file to replace codex-wip with codex-wip / reviewed exactly once. Keep the rest of the file unchanged. Run the existing test once using run_command with argv ["node","check-response.mjs"]. Report its result in the agreed API format.':h.f.nextMessage.text;
  const before=readFileSync(path.join(h.f.worktree,'response.json'),'utf8');
  assert.equal((await routes.post({clientMessageId:'continue_real_app_server',input:[{type:'text',text:task}]})).status,202);
  const finished=h.external.core.active.get(target).completion;
  for(const kind of ['file_change_approval','command_approval']) {
    const request=await waitRequest(h,target,kind,probe,live?85000:30000);
    if(kind==='file_change_approval'){
      assert.equal(request.presentation.path,'response.json');
      assert.equal(request.presentation.afterSha256,createHash('sha256').update(before.replace('codex-wip','codex-wip / reviewed')).digest('hex'));
    }else{
      assert.deepEqual(request.presentation.command,['node','check-response.mjs']);assert.equal(request.presentation.network,'disabled');
    }
    await h.gateway.answerRequest(chat,{requestId:request.requestId,revision:request.presentation.revision,clientMessageId:'approve_'+kind,decision:'accept'});
  }
  await finished;
  if(probe.error) throw probe.error;
  assert.ok(packet(probe.input).entries.some(row=>row.text===apiRequirement));
  if(connectorId==='deepseek'){
    const session=h.external.core.require(target).nativeThreadId;
    assert.ok(session);
    h.store.close();
    const reopened=(await routes.detail()).data;
    assert.equal(reopened.thread.chatId,chat);assert.equal(reopened.conversation.connectorId,'deepseek');
    assert.equal(h.store.handoffs.summaryView(chat).delivery,'delivered');
    const previousRequests=probe.requests;
    const followup={clientMessageId:'verify_after_process_restart',input:[{type:'text',text:live?'Without running tools again, repeat the successful test output in the response shape agreed at the start. Return only the JSON object.':'Confirm the work already completed.'}]};
    assert.equal((await routes.post(followup)).status,202);
    await h.external.core.active.get(target).completion;
    if(probe.error)throw probe.error;
    assert.equal(probe.resumed,session);assert.equal(probe.requests,previousRequests+1);
    const turn=h.external.core.registry.turnsPage(target).data.at(-1);
    assert.equal(turn.status,'completed');
    if(live){
      const answer=turn.items.findLast(item=>item.kind==='assistant_message');
      assert.deepEqual(JSON.parse(answer.message.markdown),{message:'API response verified.'});
    }else assert.equal(probe.requests,7);
    assert.equal((await (await routes.post(followup)).json()).replayed,true);
    assert.equal(readFileSync(path.join(h.f.worktree,'.check-runs'),'utf8'),'run\n');
  }
  const returning={...back,context:{messages:'visible',commandResults:true}};
  await h.gateway.switchSession(chat,returning);
  assert.equal(h.store.active(chat).session.nativeId,local.threadId);
  const reply={clientMessageId:'return_real_app_server',input:[{type:'text',text:'Return the verified result in the agreed format.'}]};
  assert.equal((await routes.detail()).data.conversation.connectorId,'codex');
  const sent=await routes.post(reply);
  assert.equal(sent.status,202);
  const native=await local.completed(2);
  assert.equal((await (await routes.post(reply)).json()).replayed,true);
  assert.equal(local.calls.length,2);
  const facts=local.calls.flatMap(call=>call.entries.filter(entry=>entry.kind==='verified_command_result'));
  assert.equal(facts.length,1); assert.equal(facts[0].source,connectorId); assert.equal(facts[0].exitCode,0);
  assert.equal(facts[0].output.trim(),'API response verified.');
  assert.deepEqual(JSON.parse(native.turns.at(-1).items.find(item=>item.type==='agentMessage').text),{message:'API response verified.'});
  const final=(await routes.page()).data.data.at(-1);
  assert.equal((await h.gateway.historyContent(chat,'user',final.userMessage.contentRef)).text,reply.input[0].text);
});


test('a Google handoff awaiting native sign-in leaves the original Codex chat and worktree available',async t=>{
  const h=await setup(t,()=>assert.fail('An unsigned Google account cannot receive a prompt'),'google',{service:instance=>
    new GoogleProviderService(instance,{installation:()=>({version:'1.6.2'}),account:()=>({signedIn:false,identity:null})})});
  const outward={...there,destination:{connectorId:'google',transport:'antigravity-cli'},context:{messages:'visible',commandResults:false}};
  await assert.rejects(h.gateway.switchSession(chat,outward),{code:'provider_pending_auth'});
  assert.equal(h.store.active(chat),null);
  assert.equal((await h.gateway.threadDetail(chat)).thread.chatId,chat);
  assert.equal((await h.gateway.historyPage(chat)).data[0].userMessage.markdown,apiRequirement);
  assert.equal(value(h.f.worktree),'codex-wip');
});

for(const live of [false,true])test('one Task Chat resumes Codex after '+(live?'live Google on isolated Linux':'a Google ACP simulation')+' with scoped context, a declined edit and one verified result',
  {skip:live?process.env.PRITHA_STAGE73_LIVE_GOOGLE!=='1':!hasMacCli,timeout:live?480000:140000},async t=>{
  assert.ok(hasMacCli,'The live acceptance requires the installed macOS Codex CLI.');
  const peer=fileURLToPath(new URL('./fixtures/task-chat-handoff/google-agent.mjs',import.meta.url));
  const accountId='a'.repeat(64);
  let google,dispatches=0;
  const h=await setup(t,options=>{
    ++dispatches;
    assert.ok(!options.prompt.includes('EXCLUDED_GOOGLE_FIXTURE'));
    if(dispatches===1)assert.ok(packet(options.prompt).entries.some(row=>row.text===apiRequirement));
    else {assert.ok(options.resume);assert.ok(!options.prompt.includes('Pritha Task Chat handoff v1'));}
    return startGoogleRun({...options,root:appRoot},google);
  },'google',{
    service(instance){
      if(live){
        const selected=loadPrithaRuntimeEnv({root:appRoot,target:{...process.env},pathOnly:true});
        google=new GoogleProviderService({root:appRoot,stateRoot:selected.stateRoot});
        assert.equal(google.installation().executor,'linux');
        return google;
      }
      google=new GoogleProviderService(instance,{
        installation:()=>({version:'1.6.2'}),account:()=>({signedIn:true,identity:accountId}),
        profile:()=>({id:'google-antigravity',revision:'1.6.2',accountId,isolation:'google-antigravity',
          command:process.execPath,args:[peer],readOnlyRoots:[peer]}),
      });
      return google;
    },
  });
  if(live){
    const ready=await google.snapshot({});
    assert.ok(ready.models.length,ready.error?.code || 'Google must advertise an exact model.');
    h.config.modelId=ready.model?.id || ready.models[0].id;
    h.config.timeoutMs=150000;
  }
  const local=await connectLoopbackCodex(h,appRoot,installedCli);
  const routes=await threadRoutes(h.gateway,chat,h.modules);
  const seed={clientMessageId:'google_seed_requirement',input:[{type:'text',text:apiRequirement}]};
  await h.gateway.startTurn(chat,seed,{freshlyCreatedNativeThread:true});
  const first=(await local.completed(1)).turns[0];
  assert.equal((await routes.post({clientMessageId:'google_private_turn',input:[{type:'text',text:'EXCLUDED_GOOGLE_FIXTURE'}]})).status,202);
  await local.completed(2);
  const from=await routes.detail();
  assert.equal(from.data.thread.chatId,chat);
  const outward={...there,destination:{connectorId:'google',transport:'antigravity-cli'},
    context:{messages:[nativeItemId(chat,first.id+':user')],commandResults:false}};
  await h.gateway.switchSession(chat,outward);
  const target=h.store.active(chat).session.chatId;
  const detail=(await routes.detail()).data;
  assert.equal(detail.thread.chatId,chat);
  assert.equal(detail.conversation.connectorId,'google');
  const file=path.join(h.f.worktree,'response.json');
  const before=readFileSync(file,'utf8');
  const reviewed=before.replace('codex-wip','codex-wip / reviewed');
  const task={clientMessageId:'google_review_response',input:[{type:'text',text:live?
    'Use only the Pritha MCP tools. Read response.json. First propose changing codex-wip to declined edit with edit_file and wait for its result. If declined, reread the file, then propose replacing codex-wip with codex-wip / reviewed using a new operation ID. After approval, run exactly node check-response.mjs using run_command once. Follow the API response shape from the handoff and return the verified output.':
    'Review the pending change and verify the response.'}]};
  assert.equal((await routes.post(task)).status,202);
  const finished=h.external.core.active.get(target).completion;
  const answer=(request,decision,id)=>h.gateway.answerRequest(chat,{requestId:request.requestId,revision:request.presentation.revision,
    clientMessageId:id,decision});
  const wait=live?135000:30000;
  const denied=await waitRequest(h,target,'file_change_approval',{},wait);
  assert.equal(denied.presentation.newText,'declined edit');
  await answer(denied,'decline','google_reject_first');
  const allowed=await waitRequest(h,target,'file_change_approval',{},wait);
  assert.notEqual(allowed.requestId,denied.requestId);
  assert.equal(readFileSync(file,'utf8'),before);
  assert.equal(allowed.presentation.afterSha256,createHash('sha256').update(reviewed).digest('hex'));
  await answer(allowed,'accept','google_accept_second');
  const command=await waitRequest(h,target,'command_approval',{},wait);
  assert.deepEqual(command.presentation.command,['node','check-response.mjs']);
  assert.equal(command.presentation.network,'disabled');
  await answer(command,'accept','google_accept_command');
  await finished;
  assert.equal(h.external.core.registry.turnsPage(target).data.at(-1).status,'completed');
  assert.equal(readFileSync(file,'utf8'),reviewed);
  assert.equal((await (await routes.post(task)).json()).replayed,true);
  const googleSession=h.external.core.require(target).nativeThreadId;
  assert.ok(googleSession);
  h.store.close();
  assert.equal((await routes.detail()).data.thread.chatId,chat);
  const followup={clientMessageId:'google_after_reopen',input:[{type:'text',text:'Recall the result without running the check again.'}]};
  assert.equal((await routes.post(followup)).status,202);
  await h.external.core.active.get(target).completion;
  assert.equal(h.external.core.registry.turnsPage(target).data.at(-1).status,'completed');
  assert.equal(h.external.core.require(target).nativeThreadId,googleSession);
  assert.equal(dispatches,2);
  const returning={...back,context:{messages:'visible',commandResults:true}};
  await h.gateway.switchSession(chat,returning);
  assert.equal(h.store.active(chat).session.nativeId,local.threadId);
  const reply={clientMessageId:'google_result_to_codex',input:[{type:'text',text:'Return the verified result in the agreed format.'}]};
  assert.equal((await routes.post(reply)).status,202);
  const native=await local.completed(3);
  assert.equal((await (await routes.post(reply)).json()).replayed,true);
  h.store.close();
  const final=(await routes.detail()).data;
  assert.equal(final.thread.chatId,chat);
  assert.equal(final.conversation.connectorId,'codex');
  assert.equal(local.calls.length,3);
  const facts=local.calls.flatMap(call=>call.entries.filter(entry=>entry.kind==='verified_command_result'));
  assert.equal(facts.length,1);
  assert.equal(facts[0].source,'google');
  assert.equal(facts[0].exitCode,0);
  assert.equal(facts[0].output.trim(),'API response verified.');
  assert.deepEqual(JSON.parse(native.turns.at(-1).items.find(item=>item.type==='agentMessage').text),{message:'API response verified.'});
  assert.equal(readFileSync(path.join(h.f.worktree,'.check-runs'),'utf8'),'run\n');
  assert.equal((await routes.page()).data.data.length,5);
});

let harnessInstallation;
if (hasMacCli) {
  const instance = loadPrithaRuntimeEnv({root:appRoot,target:{...process.env},pathOnly:true});
  try { harnessInstallation = deepSeekHarnessInstallation({root:appRoot,stateRoot:instance.stateRoot}); }
  catch (error) { if (process.env.PRITHA_REQUIRE_DSH === '1' || process.env.PRITHA_STAGE73_LIVE_DEEPSEEK === '1') throw error; }
}

test('one existing DeepSeek Task Chat switches Codex CLI to installed DeepSeek Harness and resumes the same Codex CLI session',
  {skip:!harnessInstallation,timeout:360000}, async t => {
  const live=process.env.PRITHA_STAGE73_LIVE_DEEPSEEK==='1';
  const {probe,direct,harness} = deepSeekHarnessPeers(live);
  const service=live ? liveDirectDeepSeek().service : {};
  const originalKey=live ? service.readCredential('deepseek') : 'LOCAL_FIXTURE_ONLY';
  let credential=originalKey;
  const readCredential = id => { assert.equal(id,'deepseek'); return credential; };
  const h = await setup(t,options => {
    if(live)options={...options,maxOutputTokens:1536};
    if (options.transport === 'deepseek-harness') {
      probe.acpResumed.push(options.resume);
      return startDeepSeekHarnessRun({...options,root:appRoot},{installation:harnessInstallation,fetchImpl:harness,readCredential});
    }
    probe.resumed.push(options.resume);
    return startCompatibleRun({...options,root:appRoot,connectorId:'deepseek',codexBin:installedCli},{fetchImpl:direct,readCredential});
  },'deepseek',{...service,probeHarness:()=>harnessInstallation,readCredential});
  if(live)h.config.timeoutMs=85000;
  const initial = await h.gateway.createThread({clientThreadId:'dsh_roundtrip_stage73',connectorId:'deepseek',source:'chat',
    settings:{modelId:'deepseek-flash'},workspace:{mode:'isolated',baseRevision:h.f.baseRevision}});
  const logical = initial.detail.thread.chatId;
  const core = h.external.core, worktree = core.require(logical).workspacePath;
  const routes = await threadRoutes(h.gateway,logical,h.modules);
  const post = async (target,id,text) => {
    const input={clientMessageId:id,input:[{type:'text',text}]};
    const response=await routes.post(input);
    assert.equal(response.status,202);
    return {input,finished:core.active.get(target).completion};
  };
  const approve = async (target,kind,id) => {
    const request = await waitRequest(h,target,kind,probe,live?80000:32000,logical);
    if (kind==='command_approval') {
      assert.deepEqual(request.presentation.command,['node','check-response.mjs']);
      assert.equal(request.presentation.network,'disabled');
    } else assert.equal(request.presentation.path,'response.json');
    await h.gateway.answerRequest(logical,{requestId:request.requestId,revision:request.presentation.revision,clientMessageId:id,decision:'accept'});
  };
  const originalInstruction=apiRequirement+' Read response.json with read_file, then use edit_file once to replace base with codex-wip. Leave the change uncommitted. Acknowledge the edit without running the test.';
  const first = await post(logical,'codex_original_edit',originalInstruction);
  await approve(logical,'file_change_approval','allow_codex_edit');
  await first.finished;
  if (probe.error) throw probe.error;
  const original=core.require(logical);
  assert.ok(original.nativeThreadId); assert.equal(value(worktree),'codex-wip');
  assert.match(execFileSync('git',['status','--porcelain','--','response.json'],{cwd:worktree,encoding:'utf8'}),/ M response.json/);
  const user=core.registry.turnsPage(logical).data.at(-1).userMessage.id;
  const outward={expectedRevision:1,transitionId:'deepseek-switch-to-harness',destination:{connectorId:'deepseek',transport:'deepseek-harness'},
    context:{messages:[conversations.conversationId('item',logical,logical,user)],commandResults:false}};
  h.config.modelId='deepseek-v4-pro';
  await assert.rejects(h.gateway.previewWorkspaceHandoff(logical,'deepseek','codex-cli'),{code:'conversation_session_mismatch'});
  credential='ROTATED_LOCAL_TEST_ACCOUNT';
  await assert.rejects(h.gateway.previewWorkspaceHandoff(logical,'deepseek','deepseek-harness'),{code:'runtime_identity_mismatch'});
  credential=originalKey;
  const change=await h.gateway.switchSession(logical,outward);
  assert.deepEqual(await h.gateway.switchSession(logical,outward),change);
  const target=h.store.active(logical).session.chatId;
  const acp=core.require(target);
  assert.notEqual(target,logical); assert.equal(acp.workspacePath,worktree); assert.equal(acp.modelId,original.modelId);
  assert.equal(acp.executionConfig.credentialIdentity,original.executionConfig.credentialIdentity);
  assert.equal((await routes.detail()).data.thread.runtime.protocol,'acp');
  assert.equal((await h.external.runtimeStatus(target)).effectiveProtocol,'acp');
  const listed=core.registry.list().data.find(row=>row.chatId===target);
  assert.deepEqual(listed.executionConfig,{transport:'deepseek-harness'});
  assert.equal(probe.harness.length,0);
  const second=await post(target,'harness_review','Read response.json and use edit_file once to replace codex-wip with codex-wip / reviewed. Then call run_command once with argv ["node","check-response.mjs"]. Report the output.');
  await approve(target,'file_change_approval','allow_harness_edit');
  await approve(target,'command_approval','allow_harness_test');
  await second.finished;
  if (probe.error) throw probe.error;
  assert.equal(core.registry.turnsPage(target).data.at(-1).status,'completed');
  if(!live)assert.equal(probe.harness.length,4);
  const wireText=probe.harness[0].flatMap(row=>Array.isArray(row.content)?row.content.map(block=>block.text || ''):[row.content]).join('\n');
  assert.deepEqual(packet(wireText).entries.map(row=>row.text),[originalInstruction]);
  assert.doesNotMatch(wireText,/SYNTHETIC_OMITTED_CODEX_REPLY/);
  assert.notEqual(core.require(target).nativeThreadId,original.nativeThreadId);
  assert.equal(value(worktree),'codex-wip / reviewed');
  const savedAcp=core.require(target).nativeThreadId;
  const followup=await post(target,'harness_read_after_restart','Read the reviewed file once more.');
  await followup.finished;
  if (probe.error) throw probe.error;
  assert.equal(core.registry.turnsPage(target).data.at(-1).status,'completed');
  assert.deepEqual(probe.acpResumed,[undefined,savedAcp]);
  assert.equal(core.require(target).nativeThreadId,savedAcp);
  if(!live)assert.equal(probe.harness.length,6);
  const returning={expectedRevision:2,transitionId:'deepseek-switch-back-codex',destination:{connectorId:'deepseek',transport:'codex-cli',chatId:logical},
    context:{messages:'visible',commandResults:true}};
  credential='ROTATED_LOCAL_TEST_ACCOUNT';
  await assert.rejects(h.gateway.switchSession(logical,returning),{code:'runtime_identity_mismatch'});
  assert.equal(h.store.active(logical).session.chatId,target);
  credential=originalKey;
  await h.gateway.switchSession(logical,returning);
  assert.equal(h.store.active(logical).session.nativeId,original.nativeThreadId);
  assert.equal((await routes.detail()).data.thread.runtime.protocol,'exec_resume');
  assert.equal((await h.external.runtimeStatus(logical)).effectiveProtocol,'exec_resume');
  const third=await post(logical,'codex_original_return','Without running any tools, return only the agreed JSON object with the verified test output as its message.');
  await third.finished;
  if (probe.error) throw probe.error;
  assert.deepEqual(probe.resumed,[undefined,original.nativeThreadId]);
  const seen=probe.direct.at(-1).flatMap(row=>Array.isArray(row.content)?row.content.map(block=>block.text || ''):[]).join('\n');
  const facts=packet(seen).entries.filter(row=>row.kind==='verified_command_result');
  assert.equal(facts.length,1); assert.equal(facts[0].exitCode,0); assert.equal(facts[0].output.trim(),'API response verified.');
  assert.equal(facts[0].source,'deepseek');
  const requests=probe.requests;
  h.store.close();
  assert.equal((await routes.detail()).data.thread.chatId,logical);
  assert.equal((await (await routes.post(third.input)).json()).replayed,true);
  assert.equal(probe.requests,requests);
  if(!live)assert.equal(probe.direct.length,4);
  assert.equal(readFileSync(path.join(worktree,'.check-runs'),'utf8'),'run\n');
  const history=(await routes.page()).data.data;
  assert.equal(history.length,4);
  assert.deepEqual(JSON.parse(history.at(-1).items.find(row=>row.kind==='assistant_message').message.markdown),{message:'API response verified.'});
});

// The two upstream wires are observed independently. The 75 source turns are
// imported by the ordinary Codex history reader into a fresh logical thread.
const longApiRequirement='The public API must return raw JSON with exactly one string field named "message", without Markdown fences or surrounding prose.';
const omitted=['SYNTHETIC_OMITTED_USER_041','SYNTHETIC_OMITTED_ANSWER_109'];
const recentPair=['Continue with our agreed response format.','Ready for the next example.'];
const actor='d'.repeat(64);
const input6={clientMessageId:'long_context_message',input:[{type:'text',text:'Give me one example of the agreed API response. Return only the response body.'}]};
function seedLongThread(h) {
  const turns=[],ids=[];
  for(let n=0;n<75;n++) {
    const user=n===37?longApiRequirement:n===20?omitted[0]:n===74?recentPair[0]:'Checkpoint '+n+' for the sample conversation.';
    const answer=n===54?omitted[1]:n===74?recentPair[1]:'Acknowledged checkpoint '+n+'.';
    turns.push({id:'step'+n,status:'completed',startedAt:1700000000+n,completedAt:1700000001+n,items:[
      {type:'userMessage',id:'long-u'+n,content:[{type:'text',text:user}]},
      {type:'agentMessage',id:'long-a'+n,phase:'final_answer',text:answer},
    ]});
    if (n!==20) ids.push(nativeItemId(chat,'step'+n+':user'));
    if (n!==54) ids.push(nativeItemId(chat,'long-a'+n));
  }
  h.rpcThread.turns.splice(0,h.rpcThread.turns.length,...turns);
  return ids;
}
async function longSetup(t,{launch,modelReply,live=false,receiverModel,policy='automatic',maxInputBytes=16384,hostFacts=false}={}) {
  const h=await setup(t,launch), ids=seedLongThread(h);
  if (receiverModel) h.config.modelId=receiverModel;
  const scope={actor,project:await h.gateway.contextConsentProject(chat),chat};
  const store=new RuntimeSettingsStore(path.join(h.store.stateRoot,'private','runtime.json'),{allowedRoot:h.store.stateRoot});
  const route={connectorId:'neuraldeep',transport:'chat-completions',modelId:live?'qwen3.8-27b':'fixture-summary',maxInputBytes,maxOutputTokens:1024};
  const calls=[];
  const transport=new ContextSummaryTransport({root:h.f.source,stateRoot:h.store.stateRoot,privateRoot:path.join(h.store.stateRoot,'private'),
    readCredential:live?instanceNeuralDeepCredential():()=> 'FIXTURE_ONLY',
    ...(live?{}:{catalog:async()=>({status:'ready',billing:{mode:'subscription',tier:'test'},models:[{id:route.modelId,available:true,contextTokens:65536,outputTokens:8192}]})}),
    fetchImpl:async(url,request)=>{
      if (!String(url).endsWith('/chat/completions')) {assert.ok(live);return fetch(url,request);}
      const body=JSON.parse(request.body);
      assert.deepEqual(Object.keys(body).sort(),['max_tokens','messages','model','stream']);
      assert.deepEqual(body.messages.map(m=>m.role),['system','user']);
      const rows=JSON.parse(body.messages[1].content);
      assert.ok(omitted.every(secret=>!request.body.includes(secret)));
      assert.ok(recentPair.every(text=>!request.body.includes(text)));
      calls.push(body);
      if (live) return fetch(url,request);
      const ref=rows.find(row=>row[2]===longApiRequirement)?.[0];
      const result=modelReply ? await modelReply(rows) : {requirements:[{ref,quote:longApiRequirement}],decisions:[],openQuestions:[]};
      return Response.json({model:route.modelId,choices:[{message:{role:'assistant',content:JSON.stringify(result)},finish_reason:'stop'}],
        usage:{prompt_tokens:120,completion_tokens:28,total_tokens:148}});
    }});
  const evidence=await transport.evidence(route);
  saveAssignment(store,scope,{function:'context.summary',route,expectedRevision:0},evidence);
  saveConsent(store,scope,{level:'project',mode:policy,expectedRevision:1},evidence);
  const factory=async()=>({actor,store,transport});
  h.store.handoffs.configureSummary(factory);
  h.caps.contextTokens=12000;h.caps.outputTokens=1024;
  await h.gateway.switchSession(chat,{...there,context:{messages:ids,commandResults:hostFacts,workspaceObservations:hostFacts}});
  const target=h.store.active(chat).session.chatId;
  return {...h,scope,settings:store,route,evidence,ids,calls,factory,target,costs:{inputBytes:60,transportBytes:2550}};
}

function instanceNeuralDeepCredential() {
  const instance=loadPrithaRuntimeEnv({root:appRoot,target:{...process.env}});
  return ()=>readProviderCredential('neuraldeep',{stateRoot:instance.stateRoot,env:instance.target});
}
function exampleReceiver(live=false) {
  const requests=[];
  const launch=options=>startNeuralDeepRun({...options,root:appRoot,codexBin:installedCli},{
    readCredential:live?instanceNeuralDeepCredential():()=> 'FIXTURE_ONLY',fetchImpl:async(url,init)=>{
      assert.equal(String(url),'https://api.neuraldeep.ru/v1/responses');
      const body=JSON.parse(init.body);
      const text=body.input.flatMap(item=>Array.isArray(item.content)?item.content.map(block=>block.text || ''):[]).join('\n');
      assert.ok(omitted.every(secret=>!init.body.includes(secret)));
      requests.push(text);
      if (live) {assert.equal(requests.length,1);return fetch(url,init);}
      const matches=packet(text).entries[0].requirements.some(item=>item.quote.includes('message') && item.quote.includes('string'));
      const response={id:'resp_example',model:body.model,status:'completed',output:[{type:'message',role:'assistant',id:'example',status:'completed',
        content:[{type:'output_text',text:matches?'{"message":"example"}':'Missing format',annotations:[]}]}],usage:{input_tokens:16,output_tokens:7,total_tokens:23}};
      return new Response('data: '+JSON.stringify({type:'response.completed',response})+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
    }});
  return {launch,requests};
}
test('150 messages retain the cited API format on both wires, and reopening or replaying never repeats inference',
  {skip:!hasMacCli && 'Requires the macOS CLI and sandbox',timeout:150000},async t=>{
  const live=process.env.PRITHA_STAGE6_LIVE_SUMMARY==='1', liveReceiver=process.env.PRITHA_STAGE6_LIVE_RECEIVER==='1';
  const receiver=exampleReceiver(liveReceiver);
  const h=await longSetup(t,{launch:receiver.launch,live,receiverModel:liveReceiver?'gpt-oss-20b':undefined});
  const routes=await threadRoutes(h.gateway,chat,h.modules), http=await summaryRoutes(h);
  assert.equal((await http.get()).data.summary,null);
  let cursor,turns=0;
  do {const page=await h.gateway.historyPage(chat,cursor,50);turns+=page.data.length;cursor=page.olderCursor;} while (cursor);
  assert.equal(turns,75);
  assert.equal(h.calls.length,0);
  const response=await routes.post(input6);
  assert.equal(response.status,202,JSON.stringify(await response.json()));
  const active=h.external.core.active.get(h.target);
  if(active) await active.completion;
  assert.equal(h.calls.length,1);assert.equal(receiver.requests.length,1);
  assert.equal(JSON.parse(h.calls[0].messages[1].content).length,146);
  const entries=packet(receiver.requests[0]).entries;
  assert.deepEqual(entries.slice(1).map(row=>row.text),recentPair);
  const citations=entries[0].requirements;
  const api=citations.find(row=>row.quote.includes('message') && row.quote.includes('string'));
  assert.ok(api);assert.equal(api.messageId,nativeItemId(chat,'step37:user'));
  assert.ok(longApiRequirement.includes(api.quote));assert.match(api.quote,/raw JSON/);assert.match(api.quote,/Markdown/);assert.ok(api.turnId);
  assert.ok(omitted.every(secret=>!receiver.requests[0].includes(secret)));
  assert.equal((await http.get('?source='+api.messageId)).data.text,longApiRequirement);
  const result=(await routes.detail()).data;
  assert.equal(result.thread.chatId,chat);
  const completed=h.external.core.registry.turnsPage(h.target).data.at(-1);
  const intent=h.execution.listIntents({kind:'turn',chatId:h.target})[0];
  assert.equal(completed.status,'completed',JSON.stringify({error:completed.error?.code,provider:intent?.lastProviderRequest?.status,code:intent?.lastProviderRequest?.errorCode,model:intent?.lastProviderRequest?.modelDiagnostic}));
  const page=await h.gateway.historyPage(chat), final=page.data.at(-1);
  const items=final.history?.itemsRef ? (await h.gateway.historyItems(chat,final.turnId,final.history.itemsRef)).data : final.items;
  const responseItem=items.findLast(item=>item.kind==='assistant_message' && item.message.phase!=='commentary');
  assert.ok(responseItem,JSON.stringify(items.map(item=>item.kind)));
  const answer=JSON.parse(responseItem.message.markdown);
  assert.deepEqual(Object.keys(answer),['message']);assert.equal(typeof answer.message,'string');
  const saved=(await http.get()).data;
  assert.equal(saved.delivery,'delivered');assert.equal(saved.summary.state,'ready');
  assert.equal(saved.summary.inputCount,146);assert.ok(saved.summary.usage.totalTokens>0);
  await routes.page();await routes.detail();assert.deepEqual((await http.get()).data.summary,saved.summary);
  assert.equal((await h.gateway.startTurn(chat,input6)).replayed,true);
  const reopened=new conversations.TaskConversations({stateRoot:h.store.stateRoot,file:h.store.file});
  try {assert.deepEqual(reopened.handoffs.summaryView(chat).summary,saved.summary);}
  finally {reopened.close();}
  assert.equal(h.calls.length,1);assert.equal(receiver.requests.length,1);
  if(live)t.diagnostic('Live summary '+saved.summary.model+' · '+saved.summary.usage.totalTokens+' tokens · one inference; '+(liveReceiver?'live ':'simulated ')+h.config.modelId+' receiving model');
});

async function summaryRoutes(h) {
  const http={apiSuccess:data=>Response.json({data}),apiError:e=>Response.json({error:{code:e.code}},{status:e.status || 400}),
    readJsonBody:req=>req.json(),integerQuery:(value,defaultValue)=>value===null?defaultValue:Number(value)};
  const route=load('../../app/api/codex-chat/v1/threads/[chatId]/handoff-summary/route',{'@/lib/codex-chat/http':http,'@/lib/codex-chat/gateway':{getCodexChatGateway:()=>h.gateway}});
  const url='http://fixture.invalid/handoff-summary',context={params:Promise.resolve({chatId:chat})};
  return {get:async(query='')=>(await route.GET(new Request(url+query),context)).json(),
    post:async data=>(await route.POST(new Request(url,{method:'POST',body:JSON.stringify(data)}),context)).json()};
}
test('summary review, exact selection revisions and a fresh process reuse the same result before delivery',async t=>{
  const h=await longSetup(t,{policy:'ask'}), service=h.store.handoffs,http=await summaryRoutes(h);
  const preflight=()=>service.preflight(h.target,'first_client',h.costs);
  await assert.rejects(preflight(),{code:'context_confirmation_required'});
  const view=(await http.get()).data, job=view.summary;
  assert.equal(job.state,'awaiting');assert.equal(job.inputCount,146);assert.equal(h.calls.length,0);
  assert.equal((await http.get('?offset=40')).data.choices.length,40);
  const patch={revision:view.revision,version:view.version};
  const approve={...patch,action:'approve',confirm:true,job:job.id,reviewId:job.reviewId};
  assert.equal((await http.post({...approve,reviewId:'stale'})).error.code,'context_review_conflict');
  assert.equal((await http.post(approve)).data.summary.state,'approved');
  assert.equal(h.calls.length,0);
  await preflight();assert.equal(h.calls.length,1);
  const reopened=new conversations.TaskConversations({stateRoot:h.store.stateRoot,file:h.store.file});
  try {
    reopened.handoffs.configureSummary(h.factory);
    assert.ok((await reopened.handoffs.preflight(h.target,'other_client',h.costs)).text.includes(longApiRequirement.slice(0,20)));
    assert.equal(h.calls.length,1);
    const chosen=h.ids.at(-1), invalid=nativeItemId(chat,'step20:user');
    assert.equal((await http.post({...patch,action:'select',messages:[invalid]})).error.code,'handoff_selection_unavailable');
    const changed=(await http.post({...patch,action:'select',messages:[chosen]})).data;
    assert.equal(changed.summary,null);
    const legacy=reopened.open().statement('SELECT selection FROM handoff_selections WHERE chat=? AND transition_id=?').get(chat,there.transitionId);
    assert.deepEqual(JSON.parse(legacy.selection).messages,[chosen]);
    assert.equal((await h.gateway.switchSession(chat,{...there,context:{messages:h.ids,commandResults:false}})).revision,2);
    assert.equal((await http.post(approve)).error.code,'context_review_conflict');
    const {entries}=packet(reopened.handoffs.prepare(h.target,'other_client',h.costs).text);
    assert.deepEqual(entries.map(row=>row.text),[recentPair[1]]);
    assert.equal(h.calls.length,1);
  } finally {reopened.close();}
});
test('summary input limit, concurrent dispatch, withdrawal and invalid citations stop before recipient delivery',async t=>{
  await t.test('oversized input offers fragments and a short selection needs no model',async t=>{
    const h=await longSetup(t,{maxInputBytes:256}),service=h.store.handoffs;
    await assert.rejects(service.preflight(h.target,'long_client',h.costs),{code:'summary_input_limit'});
    assert.equal(h.calls.length,0);const view=service.summaryView(chat);
    service.updateSummary(chat,{action:'select',revision:view.revision,version:view.version,messages:[h.ids[0]]});
    assert.ok((await service.preflight(h.target,'short_client',h.costs)).text);assert.equal(h.calls.length,0);
  });
  await t.test('in-flight exclusion invalidates the response and one worker owns the paid call',async t=>{
    const started=Promise.withResolvers(),release=Promise.withResolvers();
    const h=await longSetup(t,{modelReply:async rows=>{started.resolve();await release.promise;
      return {requirements:[{ref:rows.find(row=>row[2]===longApiRequirement)[0],quote:longApiRequirement}],decisions:[],openQuestions:[]};}});
    const service=h.store.handoffs, first=service.preflight(h.target,'one_client',h.costs);
    await started.promise;
    try {
      await assert.rejects(service.preflight(h.target,'two_client',h.costs),{code:'handoff_summary_unconfirmed'});
      const view=service.summaryView(chat);
      service.updateSummary(chat,{action:'exclude',revision:view.revision,version:view.version,messages:[nativeItemId(chat,'step37:user')]});
    } finally {release.resolve();}
    await assert.rejects(first,{code:'context_review_conflict'});
    assert.equal(service.summaryView(chat).summary,null);
    assert.equal(h.calls.length,1);
    assert.equal(h.store.open().statement('SELECT count(*) AS n FROM handoff_deliveries').get().n,0);
  });
  await t.test('verified results, edits and declines bypass the summary model',async t=>{
    const h=await longSetup(t,{hostFacts:true}), service=h.store.handoffs;
    const turn=(await h.gateway.historyPage(chat)).data.at(-1).turnId;
    service.recordResults(chat,turn,{commands:[{operationId:'local_operation',exitCode:0,output:'LOCAL_TEST_RECEIPT',files:[],truncated:false}],
      recoveredFiles:[],observations:[{kind:'declined_operation',operationId:'declined_operation',tool:'run_command'},
        {kind:'verified_file_change',operationId:'edit_operation',path:'observed.json',sha256:'a'.repeat(64),operation:'modify'}]});
    const result=packet((await service.preflight(h.target,'facts_client',h.costs)).text);
    assert.doesNotMatch(JSON.stringify(h.calls[0]),/LOCAL_TEST_RECEIPT|declined_operation|observed.json/);
    const command=result.entries.find(row=>row.kind==='verified_command_result');
    assert.equal(command.output,'LOCAL_TEST_RECEIPT');assert.equal(command.exitCode,0);
    assert.equal(result.entries.find(row=>row.kind==='verified_file_change').path,'observed.json');
    assert.equal(result.entries.find(row=>row.kind==='declined_operation').tool,'run_command');
  });
  await t.test('denial and explicit thread approval govern ordinary turn submission',{skip:!hasMacCli && 'Requires the macOS CLI and sandbox'},async t=>{
    const receiver=exampleReceiver(),h=await longSetup(t,{launch:receiver.launch,policy:'deny'}),http=await summaryRoutes(h);
    const send=()=>h.gateway.startTurn(chat,input6);
    // Existing conversation rows can predate the verified-project flag.
    h.store.open().statement("UPDATE conversation_sessions SET identity=json_remove(identity,'$.consentProjectVerified') WHERE session=?").run(h.target);
    await assert.rejects(send(),{code:'context_transfer_denied'});
    assert.equal(h.store.active(chat).session.consentProjectVerified,true);
    assert.equal(h.calls.length,0);assert.equal(receiver.requests.length,0);
    saveConsent(h.settings,h.scope,{level:'project',mode:'ask',expectedRevision:2});
    await assert.rejects(send(),{code:'context_confirmation_required'});
    const {revision,version,summary}= (await http.get()).data;
    assert.equal(summary.state,'awaiting');
    await http.post({action:'approve',revision,version,confirm:true,job:summary.id,reviewId:summary.reviewId});
    await send();const active=h.external.core.active.get(h.target);if(active)await active.completion;
    assert.equal(h.calls.length,1);assert.equal(receiver.requests.length,1);
  });
  await t.test('bad references are stored with usage, without automatic retries',async t=>{
    const h=await longSetup(t,{modelReply:()=>({requirements:[{ref:1,quote:'a fabricated result'}],decisions:[],openQuestions:[]})});
    const attempt=()=>h.store.handoffs.preflight(h.target,'bad_client',h.costs);
    await assert.rejects(attempt(),{code:'handoff_summary_invalid'});
    const job=h.store.handoffs.summaryView(chat).summary;
    assert.equal(job.state,'failed');assert.equal(job.usage.totalTokens,148);assert.equal(job.body,null);
    await assert.rejects(attempt(),{code:'handoff_summary_invalid'});assert.equal(h.calls.length,1);
  });
});
