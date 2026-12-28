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
import {startDirectChat,directAccountIdentity,directToolFramingBytes} from '../scripts/openai-compatible/direct-chat.mjs';
import {directToolSchemas} from '../scripts/openai-compatible/direct-tools.mjs';
import {handoffPacketPrefix,orderedLocalHandoff} from '../scripts/lib/task-handoff-packet.mjs';

const model='small-text',identity='a'.repeat(64),transport='chat-completions';
function stream(returned=model,{finish='stop',done=true,usage=true,content='54'}={}){
  const chunk=choices=>({model:returned,id:'response-1',choices});
  const events=[chunk([{index:0,delta:{role:'assistant',content},finish_reason:null}]),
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

test('a resumed Local agent keeps historical commands as reference and sends only the current tool proposal to approval',async t=>{
  const history=[{role:'user',content:'Run old-command once.'},{role:'assistant',content:'Old command result.'}];
  const handoff='Pritha Task Chat handoff v1\n'+JSON.stringify({entries:[{role:'assistant',text:'Approved handoff result.'}]});
  const prompt='Run the current command once.';
  const f=await agentFixture(t,(_body,n)=>n===1?toolStream('run_command',{argv:['/bin/echo','current']}):stream(),'decline');
  const opts={...f.options,resume:'saved-session',loadHistory:()=>history,handoffContext:handoff,prompt};
  const result=await (await startDirectChat(opts,f.deps)).completion;
  assert.equal(result.ok,true);assert.equal(result.sessionId,'saved-session');
  assert.deepEqual(f.bodies[0].messages.map(m=>m.role),['system','user']);
  const [policy,input]=f.bodies[0].messages;
  for(const sample of [history[0].content,history[1].content,handoff,prompt])assert.ok(!policy.content.includes(sample));
  assert.deepEqual(input.content.split('\n\n'),['Earlier completed dialogue (JSON)\n'+JSON.stringify(history),handoff,'Current user request\n'+prompt]);
  assert.equal(f.bodies[0].tool_choice,'auto');
  assert.deepEqual(f.approvals.map(a=>a.presentation.command),[['/bin/echo','current']]);
  const continued=f.bodies[1].messages;
  assert.equal(continued[0].role,'system');
  assert.match(continued[0].content,/actual results/);
  assert.notEqual(continued[0].content,policy.content);
  assert.deepEqual(continued[1],input);
  assert.equal(continued[2].tool_calls[0].function.name,'run_command');
  assert.equal(continued[3].tool_call_id,continued[2].tool_calls[0].id);
  assert.equal(JSON.parse(continued[3].content).status,'declined');
  assert.equal(f.bodies[1].tool_choice,'none');
});

test('resumed Local sends the reviewed reply intact, then separates its ordered values from the new tool output',async t=>{
  const prompt='Return the last value from the selected reply, followed by the contents of current.txt.';
  const history=[{role:'user',content:'What were the earlier values?'},{role:'assistant',content:'older-A older-B'}];
  const entry={role:'assistant',source:'claude',text:'{"values":["source-A","source-B"]}'};
  const handoff=handoffPacketPrefix+JSON.stringify({deliveryId:'reviewed-turn',entries:[entry]});
  async function read(reference,window){
    const f=await agentFixture(t,(_body,n)=>n===1?toolStream('read_file',{path:'current.txt'}):stream());
    writeFileSync(path.join(f.cwd,'current.txt'),'fresh-C');
    const budgets=[];
    const modelContextTokens=window ?? f.options.modelContextTokens;
    const run=await startDirectChat({...f.options,modelContextTokens,resume:'saved-session',prompt,handoffContext:reference,
      loadHistory:bytes=>{budgets.push(bytes);return history;}},f.deps);
    assert.equal((await run.completion).ok,true);
    assert.equal(f.bodies.length,2);
    assert.equal(JSON.parse(f.bodies[1].messages.at(-1).content).text,'fresh-C');
    return {budgets,bodies:f.bodies,modelContextTokens};
  }
  const plain=await read(undefined);
  const reviewed=await read(handoff);
  const initial=reviewed.bodies[0].messages;
  assert.deepEqual(initial[0],plain.bodies[0].messages[0]);
  const [archive,canonical,request]=initial[1].content.split('\n\n');
  assert.equal(archive,'Earlier completed dialogue (JSON)\n'+JSON.stringify(history));
  assert.equal(canonical,handoff);
  assert.equal(request,'Current user request\n'+prompt);
  const [policy,input]=reviewed.bodies[1].messages;
  assert.match(policy.content,/source order/);
  assert.ok(!policy.content.includes('source-A'));
  const [saved,reference,current]=input.content.split('\n\n');
  assert.equal(saved,archive);assert.equal(current,request);
  const packet=JSON.parse(reference.slice(handoffPacketPrefix.length));
  assert.equal(packet.deliveryId,'reviewed-turn');
  const [reply]=packet.entries;
  assert.deepEqual([reply.role,reply.source],['assistant','claude']);
  assert.deepEqual(reply.verbatimFragments.filter(x=>typeof x==='object'),[
    {position:'first (1/2)',value:'source-A'}, {position:'last (2/2)',value:'source-B'},
  ]);
  assert.equal(reply.verbatimFragments.map(x=>typeof x==='string'?x:x.value).join(''),entry.text);
  assert.equal(input.content.split('source-B').length-1,1);
  assert.deepEqual(reviewed.budgets,plain.budgets.map(b=>b-Buffer.byteLength(handoff)));
  const tight=await read(handoff,reviewed.modelContextTokens-reviewed.budgets[1]+Buffer.byteLength(JSON.stringify(history)));
  assert.deepEqual(tight.bodies[1].messages[0],plain.bodies[1].messages[0]);
  assert.deepEqual(tight.bodies[1].messages[1],initial[1]);
});

test('Local source positions preserve authorized text, opaque entries and the reviewed byte limit',()=>{
  const text='Releases сборка-1   сборка-2\tсборка-3, then ["v4.1", "v4.2"].';
  const entry={role:'assistant',source:'neuraldeep',text};
  const other=[{role:'user',source:'claude',text:'Keep old-1 old-2.'},
    {kind:'verified_command_result',source:'claude',output:'exit-1 exit-2'},
    {kind:'summary',requirements:[{quote:'keep the format'}]}];
  const encode=entries=>handoffPacketPrefix+JSON.stringify({deliveryId:'same',entries});
  const canonical=encode([entry,...other]);
  const rendered=orderedLocalHandoff(canonical,9000);
  const [reply,...rest]=JSON.parse(rendered.slice(handoffPacketPrefix.length)).entries;
  assert.deepEqual(rest,other);
  assert.equal(reply.verbatimFragments.map(x=>typeof x==='string'?x:x.value).join(''),text);
  assert.deepEqual(reply.verbatimFragments.filter(x=>typeof x==='object').map(x=>x.position),
    ['first (1/3)','middle (2/3)','last (3/3)','first (1/2)','last (2/2)']);
  assert.equal(orderedLocalHandoff(canonical,Buffer.byteLength(rendered)),rendered);
  assert.equal(orderedLocalHandoff(canonical,Buffer.byteLength(rendered)-1),null);
  assert.equal(orderedLocalHandoff(encode(other),9000),null);
  assert.equal(orderedLocalHandoff(encode([{...entry,text:'A single tag v2.'}]),9000),null);
  assert.equal(orderedLocalHandoff('Earlier handoff text.',9000),null);
  assert.equal(orderedLocalHandoff(handoffPacketPrefix+'{',9000),null);
});

test('Local resume budgets escaped dialogue by complete pairs and keeps the selected handoff and current question intact',async t=>{
  const f=await agentFixture(t,(_body,n)=>n===1?stream():toolStream('keep_answer',{arguments:{}}));
  const older=[{role:'user',content:'\\'.repeat(64)},{role:'assistant',content:'old answer'}];
  const recent=[{role:'user',content:'Which file?'},{role:'assistant',content:'résumé.txt'}];
  const rawBudget=Buffer.byteLength(JSON.stringify([...older,...recent]))-1;
  const prompt='Which result did we get?',handoffContext='Reviewed summary – no new command requested.';
  const fixed=directToolFramingBytes(true)+Buffer.byteLength(JSON.stringify(directToolSchemas(f.options.sandbox)));
  const modelContextTokens=fixed+64+Buffer.byteLength(prompt+handoffContext)+rawBudget;
  const options={...f.options,resume:'saved-session',prompt,handoffContext,modelContextTokens,maxOutputTokens:64,
    loadHistory:budget=>{assert.equal(budget,rawBudget);return [...older,...recent];}};
  assert.equal((await (await startDirectChat(options,f.deps)).completion).ok,true);
  const input=f.bodies[0].messages.at(-1).content;
  assert.ok(input.includes(JSON.stringify(recent)));assert.ok(!input.includes('old answer'));
  assert.ok(input.endsWith(handoffContext+'\n\nCurrent user request\n'+prompt));
  assert.equal(f.approvals.length,0);assert.equal(f.bodies.length,2);
  assert.deepEqual(f.bodies[1].messages.map(m=>m.role),['system','user']);
  assert.deepEqual(JSON.parse(f.bodies[1].messages[1].content.split('\n')[0]),{request:prompt});
  assert.ok(!JSON.stringify(f.bodies[1]).includes(handoffContext));
  assert.deepEqual(f.bodies[1].tools.map(t=>t.function.name),['run_command','consult_context','keep_answer']);
  await assert.rejects(startDirectChat({...options,modelContextTokens:modelContextTokens-rawBudget-1},f.deps),{code:'provider_input_limit'});
  assert.equal(f.bodies.length,2);
});

for(const lookup of [false,true])test('a saved Local draft waits for a new approved proposal with '+(lookup?'referenced':'explicit')+' argv',async t=>{
  const argv=['/bin/echo','current'],prompt=lookup?'Run the previously agreed command.':'Запусти echo current один раз.';
  const f=await agentFixture(t,(_body,n)=>{
    if(n===2 && lookup)return toolStream('consult_context',{});
    if(n===(lookup?3:2))return toolStream('run_command',{argv},{id:'actual'});
    return stream();
  },'decline');
  const options={...f.options,resume:'saved-session',handoffContext:'Reviewed old result.',prompt};
  assert.equal((await (await startDirectChat(options,f.deps)).completion).ok,true);
  assert.deepEqual(JSON.parse(f.bodies[1].messages[1].content.split('\n')[0]),{request:prompt});
  assert.deepEqual(f.bodies.map(body=>body.tool_choice),lookup?['auto','required','required','none']:['auto','required','none']);
  if(lookup){
    assert.deepEqual(f.bodies[2].messages,f.bodies[0].messages);
    assert.deepEqual(f.bodies[2].tools.map(tool=>tool.function.name),['run_command']);
  }
  assert.deepEqual(f.approvals.map(a=>a.presentation.command),[argv]);
  assert.equal(JSON.parse(f.bodies.at(-1).messages.at(-1).content).status,'declined');
  assert.equal(f.reports.length,lookup?4:3);
  assert.equal(f.events.filter(e=>e.item?.phase==='final_answer').length,1);
});

for(const next of ['run_command','keep_answer','text'])test('Local corrects command arguments received as text once, then receives '+next,async t=>{
  const misplaced=JSON.stringify({argv:['echo','discarded-text-only']});
  const argv=['echo','operator-approved'];
  const f=await agentFixture(t,(_body,n)=>{
    if(n===2 || (n===3 && next==='text'))return stream(model,{content:misplaced});
    if(n===3)return toolStream(next,next==='run_command'?{argv}:{});
    return stream();
  },'decline');
  const prompt=next==='keep_answer'?'What did the earlier command print?':'Run echo operator-approved.';
  const result=await (await startDirectChat({...f.options,resume:'saved-session',prompt,handoffContext:'Earlier result.'},f.deps)).completion;
  assert.deepEqual(f.bodies[2].tools,f.bodies[1].tools);
  assert.equal(f.bodies[2].tool_choice,'required');
  assert.deepEqual(JSON.parse(f.bodies[2].messages[1].content.split('\n')[0]),{request:prompt});
  assert.ok(!JSON.stringify(f.bodies[2]).includes('discarded-text-only'));
  assert.ok(!JSON.stringify(f.bodies[2]).includes('Earlier result.'));
  assert.deepEqual(f.approvals.map(a=>a.presentation.command),next==='run_command'?[argv]:[]);
  assert.equal(f.reports.length,next==='run_command'?4:3);
  assert.equal(result.ok,next!=='text');
  if(next==='text'){
    assert.equal(result.errorCode,'provider_response_incomplete');
    assert.equal(f.events.some(e=>e.item?.type==='agent_message'),false);
  }
});

test('an invalid Local decision or missing forced proposal cannot publish an unverified draft',async t=>{
  for(const name of ['unknown_decision','consult_context']){
    const f=await agentFixture(t,(_body,n)=>n===2?toolStream(name,{}):stream());
    const result=await (await startDirectChat({...f.options,resume:'saved-session',prompt:'Run echo current.'},f.deps)).completion;
    assert.equal(result.errorCode,'provider_response_incomplete');
    assert.equal(f.approvals.length,0);
    assert.equal(f.events.some(e=>e.item?.type==='agent_message'),false);
  }
});

test('resumed Local can continue an unfinished task and use the fresh command result',
  {skip:process.platform!=='darwin' && 'Requires the macOS command sandbox'},async t=>{
  const argv=['/bin/echo','fresh'];
  const f=await agentFixture(t,(_body,n)=>{
    if(n===1)return toolStream('read_file',{path:'note.txt'},{id:'read'});
    if(n===2)return toolStream('run_command',{argv},{id:'run'});
    return stream();
  });
  writeFileSync(path.join(f.cwd,'note.txt'),'fresh');
  const options={...f.options,resume:'saved-session',prompt:'Read note.txt, then print its contents with echo.'};
  assert.equal((await (await startDirectChat(options,f.deps)).completion).ok,true);
  assert.deepEqual(f.bodies.map(body=>body.tool_choice),['auto','auto','auto']);
  const firstResult=f.bodies[1].messages.at(-1),commandResult=f.bodies[2].messages.at(-1);
  assert.equal(firstResult.tool_call_id,'read');
  assert.equal(commandResult.tool_call_id,'run');
  const result=JSON.parse(commandResult.content);
  assert.equal(result.exitCode,0);assert.equal(result.text.trim(),'fresh');
  assert.deepEqual(f.approvals.map(a=>a.presentation.command),[argv]);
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
