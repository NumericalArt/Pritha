import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {ExecutionCoordinator} from '../scripts/lib/execution-coordinator.mjs';
import {ProviderThreadRouting} from '../scripts/lib/provider-thread-routing.mjs';
import {providerProcessTreesExited} from '../scripts/lib/provider-process-proof.mjs';
import {taskAssignment} from '../scripts/lib/task-assignments.mjs';
import {CompatibleProviderService} from '../scripts/openai-compatible/provider-service.mjs';
import {startDirectChat,directAccountIdentity} from '../scripts/openai-compatible/direct-chat.mjs';

const model='small-text',identity='a'.repeat(64),transport='chat-completions';
function stream(returned=model,{finish='stop',done=true,usage=true}={}){
  const chunk=choices=>({model:returned,id:'response-1',choices});
  const events=[chunk([{index:0,delta:{role:'assistant',content:'54'},finish_reason:null}]),
    chunk([{index:0,delta:{},finish_reason:finish}])];
  if(usage)events.push({...chunk([]),usage:{prompt_tokens:31,completion_tokens:3,total_tokens:34}});
  return new Response(events.map(event=>'data: '+JSON.stringify(event)+'\n\n').join('')+(done?'data: [DONE]\n\n':''),{headers:{'content-type':'text/event-stream'}});
}
function fixture(){
  const network=[],reports=[],events=[],proofs=[];
  const opts={connectorId:'local',transport,chatId:'test_chat',model,effort:'default',cwd:'/fixture',sandbox:'read-only',directConnection:identity,
    modelContextTokens:8192,maxOutputTokens:1024,prompt:'23 + 31?',timeoutMs:10000,loadHistory:()=>[],
    beforeStart:proof=>proofs.push(proof),onEvent:event=>events.push(event),onProviderRequest:event=>reports.push(event)};
  let checks=0,closures=0;
  const deps={localConfiguration:()=>({identity}),startLocalServer:async input=>{
    await input.beforeStart({local:true});
    return {baseUrl:'http://127.0.0.1:23456/v1',verify:async()=>{checks++;},close:async()=>{closures++;return {processTreeExited:true};}};
  },readCredential:()=>assert.fail('Local must not read a credential'),fetchImpl:async(url,input)=>{network.push({url,headers:input.headers,body:JSON.parse(input.body),redirect:input.redirect});return stream();}};
  return {opts,deps,network,reports,events,proofs,get checks(){return checks;},get closures(){return closures;}};
}

test('direct local streams one plain user message, accounts observed usage and verifies the owned server',async()=>{
  const f=fixture(),run=await startDirectChat(f.opts,f.deps),result=await run.completion;
  assert.equal(result.ok,true);assert.equal(result.processTreeExited,true);
  assert.deepEqual(f.network,[{url:'http://127.0.0.1:23456/v1/chat/completions',headers:{'content-type':'application/json',accept:'text/event-stream'},redirect:'error',
    body:{model,messages:[{role:'user',content:'23 + 31?'}],max_tokens:1024,stream:true,stream_options:{include_usage:true}}}]);
  assert.equal(f.checks,2);assert.equal(f.closures,1);assert.equal(f.reports.length,1);
  assert.deepEqual(result.usage,{inputTokens:31,outputTokens:3,totalTokens:34});
  assert.equal(f.events.at(-1).item.text,'54');assert.equal(f.events.at(-1).type,'item.completed');
  assert.equal(f.events[0].thread_id,result.sessionId);
});

test('direct remote pins its credential and returned model and never retries a refused or incomplete stream',async()=>{
  const f=fixture(),options={...f.opts,connectorId:'openrouter',directConnection:directAccountIdentity('test-key'),effort:'low'};
  const seen=[];
  const deps={readCredential:()=> 'test-key',fetchImpl:async (url,req)=>{seen.push({url,req});return stream('different-model');}};
  const run=await startDirectChat(options,deps);
  assert.equal((await run.completion).errorCode,'runtime_identity_mismatch');assert.equal(seen.length,1);
  const {url,req}=seen[0];assert.equal(url,'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(req.headers.authorization,'Bearer test-key');assert.equal(req.redirect,'error');
  assert.deepEqual(JSON.parse(req.body).provider,{allow_fallbacks:false});assert.deepEqual(JSON.parse(req.body).reasoning,{effort:'low'});
  assert.equal(f.reports[0].usageKnown,false);assert.equal(f.events.some(e=>e.type==='item.completed'),false);
  const proof=f.proofs[0].evidence;assert.equal(providerProcessTreesExited(proof,[{pid:proof.pid,started:proof.started,state:'S'}]),false);
  assert.equal(providerProcessTreesExited(proof,[]),true);
  await assert.rejects(startDirectChat({...options,directConnection:identity},deps),{code:'runtime_identity_mismatch'});assert.equal(seen.length,1);
  const other=fixture();other.deps.fetchImpl=async()=>stream(model,{done:false});
  assert.equal((await (await startDirectChat(other.opts,other.deps)).completion).errorCode,'provider_response_incomplete');
  assert.equal(other.events.at(-1).item.status,'failed');assert.equal(other.reports.length,1);assert.equal(other.closures,1);
});

test('direct cancellation aborts the request and a long current message is refused before dispatch',async()=>{
  const f=fixture();let sent;const dispatched=new Promise(r=>sent=r);
  f.deps.fetchImpl=async(_url,{signal})=>new Promise((resolve,reject)=>{signal.addEventListener('abort',()=>reject(signal.reason),{once:true});sent();});
  const run=await startDirectChat(f.opts,f.deps);await dispatched;run.stop();
  assert.equal((await run.completion).errorCode,'operator_cancel');assert.equal(f.reports.length,1);assert.equal(f.closures,1);
  await assert.rejects(startDirectChat({...f.opts,prompt:'x'.repeat(9000)},f.deps),{code:'provider_input_limit'});
  assert.equal(f.reports.length,1);
});

test('text-only models do not require tools, Responses or a CLI for the lightweight preview',async()=>{
  const service=new CompatibleProviderService({connectorId:'openrouter',readCredential:()=> 'fixture',probeCli:()=>{throw Error('CLI should not run');},
    fetchImpl:async url=>Response.json(url.endsWith('/key')?{data:{is_free_tier:true}}:{data:[{id:'vendor/text',endpoints:['/api/v1/chat/completions'],architecture:{output_modalities:['text'],input_modalities:['text']}}]})});
  const preset={transport,modelId:'vendor/text',reasoningEffort:'default',timeoutMs:10000};
  const snapshot=await service.require(service.pinConfiguration(preset));
  assert.equal(snapshot.status,'ready');assert.equal(snapshot.capabilities.tools,false);assert.equal(snapshot.capabilities.approvals,false);
  assert.deepEqual(snapshot.capabilities.attachments,{files:false,images:false});
});

test('direct default and explicit CLI choices survive retries and reject an incompatible transport',t=>{
  const stateRoot=mkdtempSync(path.join(tmpdir(),'direct-route-'));
  const opts={stateRoot,directory:path.join(stateRoot,'routes')},routes=new ProviderThreadRouting(opts);
  t.after(()=>{routes.close();rmSync(stateRoot,{recursive:true,force:true});});
  const selected=taskAssignment({connectorId:'local',modelId:model,transport});
  assert.throws(()=>taskAssignment({...selected,connectorId:'codex'}),{code:'task_assignment_invalid'});
  const request={clientThreadId:'direct-request-1'};
  assert.deepEqual(routes.resolve(request,()=>selected),selected);
  assert.deepEqual(routes.resolve(request,()=>assert.fail('Never reread the default on retry')),selected);
  assert.throws(()=>routes.resolve({...request,transport:'codex-cli'},()=>selected),{code:'runtime_identity_mismatch'});
  assert.deepEqual(routes.resolve({clientThreadId:'direct-request-2',transport:'codex-cli'},()=>selected),{connectorId:'local',modelId:model});
});

function toolStream(name,args,{done=true,id='call_1'}={}){
  const arg=JSON.stringify(args),mid=Math.floor(arg.length/2);
  const event=(delta,finish_reason=null)=>'data: '+JSON.stringify({id:'step',model,choices:[{index:0,delta,finish_reason}]})+'\n\n';
  const first={index:0,id,type:'function',function:{name,arguments:arg.slice(0,mid)}};
  const next={index:0,function:{arguments:arg.slice(mid)}};
  return new Response(event({role:'assistant',tool_calls:[first]})+event({tool_calls:[next]})+event({},'tool_calls')+
    'data: '+JSON.stringify({id:'step',model,choices:[],usage:{prompt_tokens:58,completion_tokens:10,total_tokens:68}})+'\n\n'+(done?'data: [DONE]\n\n':''),
    {headers:{'content-type':'text/event-stream'}});
}
async function agentFixture(t,respond,decision='accept'){
  const f=fixture(),directory=mkdtempSync(path.join(tmpdir(),'direct-agent-')),cwd=path.join(directory,'workspace'),stateRoot=path.join(directory,'state');
  mkdirSync(cwd);mkdirSync(stateRoot);
  const coordinator=new ExecutionCoordinator({stateRoot}),lease=coordinator.claim(['fixture-workspace'],'direct-fixture',{kind:'turn',capacity:1}),approvals=[],bodies=[];
  t.after(()=>{lease.release();coordinator.close();rmSync(directory,{recursive:true,force:true});});
  const options={...f.opts,transport:'chat-completions-tools',root:process.cwd(),stateRoot,privateRoot:path.join(stateRoot,'local'),cwd,sandbox:'workspace-write',
    hostExecutionContext:{chatId:f.opts.chatId,turnId:'fixture_turn',coordinator,lease},
    approve:async request=>{approvals.push(request);return {decision};}};
  const deps={...f.deps,fetchImpl:async(_url,input)=>{const body=JSON.parse(input.body);bodies.push(body);return respond(body,bodies.length);}};
  return {...f,options,deps,cwd,bodies,approvals,coordinator};
}

test('streamed file calls bind approval and file version in the host, then continue with the actual results',async t=>{
  const f=await agentFixture(t,(_body,n)=>[()=>toolStream('read_file',{path:'note.txt'}),
    ()=>toolStream('edit_file',{path:'note.txt',old_text:'before',new_text:'after'},{id:'call_2'}),()=>stream()][n-1]());
  writeFileSync(path.join(f.cwd,'note.txt'),'before');
  const result=await (await startDirectChat(f.options,f.deps)).completion;
  assert.equal(result.ok,true);assert.equal(readFileSync(path.join(f.cwd,'note.txt'),'utf8'),'after');
  assert.equal(f.approvals.length,1);assert.equal(f.approvals[0].kind,'file_change_approval');
  assert.deepEqual(f.bodies[0].tools.map(tool=>tool.function.name),['list_files','read_file','write_file','edit_file','run_command','read_result']);
  assert.deepEqual(f.bodies[0].messages,[{role:'user',content:'23 + 31?'}]);
  assert.equal(f.bodies[1].messages.at(-1).role,'tool');assert.equal(JSON.parse(f.bodies[1].messages.at(-1).content).text,'before');
  assert.equal(f.bodies[2].messages.at(-1).tool_call_id,'call_2');assert.equal(f.reports.length,3);
  assert.deepEqual(result.usage,{inputTokens:147,outputTokens:23,totalTokens:170});
});

test('declining a command keeps its receipt and restricts the model to a final answer',async t=>{
  const f=await agentFixture(t,(_body,n)=>n===1?toolStream('run_command',{argv:['/bin/echo','test']}):stream(),'decline');
  const result=await (await startDirectChat(f.options,f.deps)).completion;
  assert.equal(result.ok,true);assert.equal(f.approvals.length,1);
  assert.deepEqual(f.approvals[0].presentation.command,['/bin/echo','test']);assert.equal(f.bodies[1].tool_choice,'none');
  const [receipt]=f.coordinator.listIntents({kind:'provider-tool'});assert.equal(receipt.state,'declined');assert.equal(receipt.processProof,undefined);
});

test('incomplete tool streams and undeclared tools cannot dispatch a host action',async t=>{
  for(const [name,done] of [['write_file',false],['factory_step',true]]){
    const f=await agentFixture(t,()=>toolStream(name,{path:'absent.txt',content:'no'},{done}));
    const result=await (await startDirectChat(f.options,f.deps)).completion;
    assert.equal(result.ok,false);assert.equal(f.approvals.length,0);assert.equal(f.bodies.length,1);assert.equal(existsSync(path.join(f.cwd,'absent.txt')),false);
  }
});

test('an exited agent owner needs separate exit proof for each sandboxed command',()=>{
  const owner={kind:'direct-http-owner',version:1,pid:456,started:'owner-start'};
  const command={version:1,session:101,leaderStarted:'command-start',escaped:[],coverage:'observed'};
  const proof={kind:'direct-agent-processes',version:1,owner,commands:[command]};
  assert.equal(providerProcessTreesExited(proof,[{pid:101,session:101,started:'command-start',state:'S'}]),false);
  assert.equal(providerProcessTreesExited(proof,[{pid:456,session:456,started:'owner-start',state:'S'}]),false);
  assert.equal(providerProcessTreesExited(proof,[]),true);
  assert.equal(providerProcessTreesExited({...proof,commands:[{...command,coverage:'unknown'}]},[]),false);
});
