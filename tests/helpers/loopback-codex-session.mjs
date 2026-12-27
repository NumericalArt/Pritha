import assert from 'node:assert/strict';
import * as childProcess from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { prepareProviderSandbox } from '../../scripts/lib/provider-sandbox.mjs';
import { load } from './task-chat-gateway.mjs';

// Real stdio App Server, real resume and history. Only the Responses service
// is simulated. The OS sandbox allows network access to this loopback port.
export async function connectLoopbackCodex(h, root, binary) {
  const calls=[];
  let serverError;
  const server=createServer(async(req,res)=>{
    try {
      assert.equal(req.method,'POST'); assert.equal(req.url,'/v1/responses');
      assert.equal(req.headers.authorization,'Bearer LOCAL_CODEX_FIXTURE');
      const chunks=[]; for await(const chunk of req) chunks.push(chunk);
      const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const user=body.input.filter(item=>item.role==='user').flatMap(item=>item.content.map(part=>part.text || ''));
      const context=user.find(text=>text.includes('Pritha Task Chat handoff v1\n'));
      const entries=context ? JSON.parse(context.slice(context.indexOf('{"deliveryId":')).split('\n')[0]).entries : [];
      calls.push({entries,model:body.model});
      const proof=entries.find(entry=>entry.kind==='verified_command_result');
      const answer=proof ? JSON.stringify({message:proof.output.trim()}) : 'Preserving the API format.';
      const id='resp_fixture_'+calls.length;
      const item={id:'msg_fixture_'+calls.length,type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:answer,annotations:[]}]};
      const response={id,object:'response',model:body.model,status:'completed',output:[item],usage:{input_tokens:40,output_tokens:8,total_tokens:48}};
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});
      for(const event of [{type:'response.created',response:{...response,status:'in_progress',output:[]}},
        {type:'response.output_item.done',output_index:0,item},{type:'response.completed',response}]) res.write('data: '+JSON.stringify(event)+'\n\n');
      res.end();
    } catch(error) {serverError=error;res.writeHead(400);res.end();}
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  let connection;
  const dispose = async () => {
    try {
      await connection?.dispose();
    } finally {
      const closed = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      await closed;
    }
  };
  h.native.runtime.dispose = dispose;
  const port=server.address().port;
  const temporary=mkdtempSync(path.join(h.f.directory,'codex-scratch-')), home=path.join(temporary,'home'), codexHome=path.join(temporary,'codex');
  for(const directory of [home,codexHome]) mkdirSync(directory,{mode:0o700});
  const model='codex-fixture';
  writeFileSync(path.join(codexHome,'config.toml'),[
    'model_provider = "fixture"','model = "'+model+'"','approval_policy = "never"','sandbox_mode = "read-only"',
    'web_search = "disabled"','check_for_update_on_startup = false','[analytics]','enabled = false',
    '[model_providers.fixture]','name = "Local fixture"','wire_api = "responses"','env_key = "PRITHA_FIXTURE_KEY"',
    'base_url = "http://127.0.0.1:'+port+'/v1"','supports_websockets = false','request_max_retries = 0','stream_max_retries = 0','',
  ].join('\n'),{mode:0o600});
  const storage=load('storage-identity',{}, {esModuleInterop:true});
  const spawn=(command,args,options)=>{
    const plan=prepareProviderSandbox({root,stateRoot:h.store.stateRoot,privateRoot:path.join(h.store.stateRoot,'private','app-server-test'),
      command,args,cwd:h.f.worktree,temporary,readRoots:[home,codexHome],writeRoots:[home,codexHome],loopbackPorts:[port],runtime:'codex'});
    return childProcess.spawn(plan.command,plan.args,{...options,env:{PATH:process.env.PATH,HOME:home,CODEX_HOME:codexHome,
      TMPDIR:temporary,PRITHA_FIXTURE_KEY:'LOCAL_CODEX_FIXTURE',LANG:'en_US.UTF-8'}});
  };
  const {AppServerConnection}=load('app-server',{
    './desktop-account':load('desktop-account'),
    'node:child_process':{...childProcess,spawn},'./storage-identity':{...storage,effectiveCodexHome:()=>codexHome},
    '@/lib/pritha-env':{prithaEnvValue:()=>undefined},'@/lib/realtime/pritha-runtime':{},'@/lib/settings/codex-binaries':{},
    '@/lib/settings/codex-model-catalog':{},'@/lib/pritha-paths':{},'./native-requests':{},'./private-store':{},
  },{esModuleInterop:true});
  const executable=path.isAbsolute(binary)?binary:childProcess.execFileSync('/usr/bin/which',[binary],{encoding:'utf8'}).trim();
  connection=new AppServerConnection('desktop_bundled',realpathSync(executable),h.f.worktree,()=>{});
  const {thread}=await connection.request('thread/start',{cwd:h.f.worktree,model,modelProvider:'fixture',approvalPolicy:'never',sandbox:'read-only'});
  assert.equal(thread.cwd,h.f.worktree);
  connection.markThreadLoaded(thread.id,model);
  await h.native.store.patch(h.binding.chatId,{nativeThreadId:thread.id,stateIdentityHash:connection.stateIdentityHash,modelId:model});
  h.native.runtime={
    provider:async()=>({view:{availability:'ready',stateIdentityHash:connection.stateIdentityHash,protocol:'app_server',capabilities:{historyPagination:false}}}),
    connection:async()=>connection,
    readThread:(_provider,threadId,includeTurns)=>connection.request('thread/read',{threadId,includeTurns}),
    historyRequest:(_provider,method,params)=>connection.request(method,params),dispose,
  };
  connection.setNotificationHandler((...args)=>h.native.handleNotification(...args));
  return {calls,threadId:thread.id,async completed(count,sessionId=thread.id) {
    for(let i=0;i<200;i++){
      if(serverError)throw serverError;
      let response;
      try{response=await connection.request('thread/read',{threadId:sessionId,includeTurns:true});}
      catch(error){
        // The app server can acknowledge the first turn before its history page exists.
        if(error.rpcCode!==-32601 || error.message!=='list_turns is not supported yet' || i===199)throw error;
        await delay(50);continue;
      }
      if(response.thread.turns.length===count && response.thread.turns.at(-1).status==='completed') return response.thread;
      if(response.thread.turns.at(-1)?.status==='failed') assert.fail('The local model turn failed: '+JSON.stringify(response.thread.turns.at(-1).error));
      await delay(50);
    }
    assert.fail('The isolated Codex session did not finish its local turn');
  }};
}
