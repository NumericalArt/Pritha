import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {ProviderTaskRuntime} from '../scripts/lib/provider-task-runtime.mjs';
import {ProviderHostTools} from '../scripts/lib/provider-host-tools.mjs';
import {voiceFactoryPaths,loadVoiceFactory,factoryArtifact} from '../scripts/agents-mother/voice-factory-state.mjs';
import {FactoryBudget} from '../scripts/agents-mother/factory-budget.mjs';

const root=fs.realpathSync(fileURLToPath(new URL('../',import.meta.url)));
const create=(id='typed_factory_create')=>({clientThreadId:id,source:'chat',factoryIntent:{action:'create-new-agent',slug:'typed-child'},workspace:{mode:'read-only'}});
const message=(id)=>({clientMessageId:id,input:[{type:'text',text:'Build the approved local product.'}]});
const until=async predicate=>{for(let i=0;i<400;i++){if(await predicate())return;await new Promise(resolve=>setTimeout(resolve,10));}assert.fail('Fixture did not settle');};
function fixture(t,connectorId='claude',capabilities={tools:true,approvals:true}){
  const directory=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'pritha-typed-factory-'))),stateRoot=path.join(directory,'state'),agentParent=path.join(directory,'children');fs.mkdirSync(stateRoot);fs.mkdirSync(agentParent);
  const runs=[],instances=[],tools=[];const settings={modelId:'pinned-model',reasoningEffort:'low',timeoutMs:30000,sandbox:'workspace-write'};
  const make=()=>{const runtime=new ProviderTaskRuntime({connectorId,root,stateRoot,agentParent,privateRoot:path.join(stateRoot,'private','task-chat'),executionDirectory:path.join(stateRoot,'execution'),configuration:()=>settings,preflight:async()=>({interrupt:true,steer:false,...capabilities}),launch:async input=>{
    await input.beforeStart({identity:'a'.repeat(64),evidence:{fixture:true}});await input.onEvent({type:'thread.started',thread_id:'11111111-2222-4333-8444-555555555555'});
    const host=new ProviderHostTools({...input,...input.hostExecutionContext,connectorId,onProcessEvidence:()=>{}});tools.push(host);
    let resolve;const completion=new Promise(done=>{resolve=done;});const run={input,host,resolve,completion,stop:()=>{resolve({ok:false,errorCode:'operator_cancel',processTreeExited:true});return true;}};runs.push(run);return run;
  }});instances.push(runtime);return runtime;};
  t.after(async()=>{for(const host of tools)await host.close();for(const runtime of instances)await runtime.dispose();fs.rmSync(directory,{recursive:true,force:true});});
  return {make,runs,settings,stateRoot,agentParent,directory};
}
for(const provider of ['claude','neuraldeep','openrouter','local'])test(`${provider}: explicit typed creation exposes real factory tools, pins readonly binding and replays after target creation`,async t=>{
  const f=fixture(t,provider),runtime=f.make(),input=create(),binding=(await runtime.create(input)).binding;
  assert.equal(binding.executionConfig.sandbox,'read-only');assert.equal(binding.workspace.mode,'read-only');assert.equal(binding.workspacePath,root);assert.equal(binding.workspace.factoryTarget,path.join(f.agentParent,'typed-child'));
  assert.deepEqual(binding.subject,{kind:'child',slug:'typed-child',phase:'interview'});
  await runtime.start(binding.chatId,message('typed_first_turn'));await until(()=>f.runs.length===1);
  const run=f.runs[0];assert(run.host.definitions.some(tool=>tool.name==='factory_step'));assert.equal(run.input.hostExecutionContext.factory.model,'pinned-model');assert.equal(run.input.sandbox,'read-only');assert.equal(run.input.cwd,root);
  await assert.rejects(run.host.call('write_file',{operation_id:'ordinary_write_denied',path:'unapproved.txt',content:'no',expected_sha256:null}),{code:'provider_tool_write_denied'});
  run.resolve({ok:true,processTreeExited:true});await until(()=>runtime.active.size===0);
  fs.mkdirSync(binding.workspace.factoryTarget);f.settings.modelId='changed-default';
  const restarted=f.make();assert.equal((await restarted.create(input)).binding.chatId,binding.chatId);
  for(const change of [{factoryIntent:{action:'create-new-agent',slug:'another-child'}},{settings:{modelId:'changed-model'}},{workspace:undefined}])await assert.rejects(restarted.create({...input,...change}),{code:'idempotency_conflict'});
  await restarted.start(binding.chatId,message('typed_after_restart'));await until(()=>f.runs.length===2);assert.equal(f.runs[1].input.model,'pinned-model');assert.deepEqual(f.runs[1].input.hostExecutionContext.factory,run.input.hostExecutionContext.factory);
  for(const key of ['factoryIntent','workspace']){
    const forged={...message('forged_'+key),[key]:key==='factoryIntent'?{action:'create-new-agent',slug:'elsewhere'}:{factorySlug:'elsewhere'}};
    await assert.rejects(restarted.start(binding.chatId,forged),{code:'runtime_identity_mismatch'});await assert.rejects(restarted.enqueue(binding.chatId,forged),{code:'runtime_identity_mismatch'});
  }
});
test('subject context alone never grants factory authority',async t=>{
  const f=fixture(t),runtime=f.make();f.settings.sandbox='read-only';
  const binding=(await runtime.create({clientThreadId:'context_only_creation',source:'chat',subject:{kind:'child',slug:'typed-child',phase:'interview'}})).binding;
  await runtime.start(binding.chatId,message('context_only_turn'));await until(()=>f.runs.length===1);
  assert.equal(binding.workspace.factorySlug,undefined);assert.equal(f.runs[0].input.hostExecutionContext.factory,undefined);assert(!f.runs[0].host.definitions.some(tool=>tool.name==='factory_step'));
  await assert.rejects(f.runs[0].host.call('factory_step',{operation_id:'forged_factory_action',action:'status'}),{code:'provider_tool_unknown'});
});
test('preparation and child checkpoints share the same budget across a real runtime restart',async t=>{
  const f=fixture(t,'neuraldeep'),runtime=f.make(),binding=(await runtime.create(create())).binding;
  await runtime.start(binding.chatId,message('budget_parent_start'));await until(()=>f.runs.length===1);
  const first=f.runs[0];assert.equal(first.input.tokenBudget,10_000_000);
  const request=(tokens)=>({status:'measured',usage:{totalTokens:tokens},reservedTokens:tokens,createdAt:'2026-11-09T12:00:00.000Z',finishedAt:'2026-11-09T12:00:01.000Z'});
  await first.input.onBudgetCheckpoint({requests:[request(1_000_000)]});
  first.resolve({ok:true,processTreeExited:true});await until(()=>runtime.active.size===0);
  const budget=new FactoryBudget({root,stateRoot:f.stateRoot,agentParent:f.agentParent,slug:'typed-child',chatId:binding.chatId,connectorId:'neuraldeep'});
  await budget.checkpoint('builder-attempt','build',{requests:[request(2_000_000)]});
  const restored=f.make();await restored.start(binding.chatId,message('budget_parent_resume'));await until(()=>f.runs.length===2);
  assert.equal(f.runs[1].input.tokenBudget,7_000_000);
  await assert.rejects(f.runs[1].input.onBudgetCheckpoint({requests:[{...request(0),status:'reserved',reservedTokens:7_000_001}]}),{code:'factory_token_budget_exhausted'});
  assert.equal(budget.view().observedTokens,3_000_000);
});
test('an observed native budget stop retains confirmed process exit and releases the completed turn',async t=>{
  const f=fixture(t,'claude');f.settings.authMode='local-cli-session';
  const runtime=f.make(),binding=(await runtime.create(create())).binding;
  await runtime.start(binding.chatId,message('native_budget_boundary'));await until(()=>f.runs.length===1);
  const run=f.runs[0];assert.equal(run.input.tokenBudget,undefined);
  await assert.rejects(run.input.onNativeUsage({usage:{totalTokens:10_000_000},usageKnown:true}),{code:'factory_token_budget_exhausted'});
  run.resolve({ok:false,errorCode:'factory_token_budget_exhausted',processTreeExited:true,usage:{totalTokens:10_000_000},usageKnown:true});
  await until(()=>runtime.active.size===0);
  const intent=runtime.execution.listIntents({kind:'turn',chatId:binding.chatId,limit:10})[0];
  assert.equal(intent.exitConfirmed,true);assert.equal(intent.errorCode,'factory_token_budget_exhausted');assert.equal(runtime.activeIntent(binding.chatId),null);
});
test('malformed intent, authority fields, existing targets and missing capabilities fail before chat creation',async t=>{
  const f=fixture(t),runtime=f.make(),base=create();
  for(const intent of [null,[],false,{action:'adopt',slug:'typed-child'},{action:'create-new-agent',slug:'../escape'},{action:'create-new-agent',slug:'/escape'},{...base.factoryIntent,provider:'openrouter'},{...base.factoryIntent,target:'/escape'},{...base.factoryIntent,approved:true}])await assert.rejects(runtime.create({...base,factoryIntent:intent}),{code:'chat_subject_invalid'});
  for(const extra of [{subject:{kind:'child',slug:'typed-child',phase:'interview'}},{workspace:{mode:'isolated'}},{workspace:{mode:'read-only',factorySlug:'typed-child'}},{workspace:{mode:'read-only',agentId:'other'}},{workspace:{mode:'read-only',baseRevision:'abc'}},{hostVoice:{topicId:'forged'}},{voice:{}},{factoryTarget:'/escape'},{connectorId:'openrouter'}])await assert.rejects(runtime.create({...base,...extra}),{code:'factory_intent_invalid'});
  await assert.rejects(runtime.create({clientThreadId:'ordinary_factory_payload',source:'chat',workspace:{mode:'read-only',factorySlug:'typed-child'},subject:{kind:'child',slug:'typed-child',phase:'interview'}}),{code:'voice_factory_subject_binding_required'});
  assert.equal(runtime.registry.list().data.length,0);
  fs.mkdirSync(path.join(f.agentParent,'typed-child'));await assert.rejects(runtime.create(base),{code:'factory_target_exists'});assert.equal(runtime.registry.list().data.length,0);
  for(const capabilities of [{tools:false,approvals:true},{tools:true,approvals:false}]){
    const missing=fixture(t,'claude',capabilities),r=missing.make();await assert.rejects(r.create(base),{code:'voice_factory_tools_unavailable'});assert.equal(r.registry.list().data.length,0);assert.equal(fs.existsSync(path.join(missing.stateRoot,'agents','voice-factory')),false);
  }
});
test('Local keeps the operator port across chat resumes and uses it for collision checks, the Contract and replay',{timeout:60000},async t=>{
  const f=fixture(t,'local'),runtime=f.make(),binding=(await runtime.create(create())).binding;
  const brief={identity:{name:'Typed Child',slug:'typed-child'},goal:'Check a proof revision.',user:'Print operator',
    successCriteria:['Matching revisions pass.'],coreFunctions:['Compare revisions'],technical:{runtimeFamily:'api',serviceMode:'process',primaryInterface:'api',secondaryInterfaces:'none',childModelProvider:'none',childModelId:'none'}};
  const product={http:[{functions:[1],path:'/check',input_json:{revision:'A'},expected_json:{ok:true}},{functions:[1],path:'/check',input_json:{revision:''},expected_json:{ok:false}}]};
  const args={brief,product,build_token_budget:10000};
  const operatorBrief=structuredClone(args);delete operatorBrief.brief.identity.slug;operatorBrief.brief.technical.port='3116';
  const send=async(r,id,text)=>{
    const index=f.runs.length;
    await r.start(binding.chatId,{...message(id),input:[{type:'text',text}]});await until(()=>f.runs.length>index);
    return f.runs[index];
  };
  const first=await send(runtime,'operator_port_first','Create this child.\n'+JSON.stringify(operatorBrief));
  first.resolve({ok:true,processTreeExited:true});await until(()=>runtime.active.size===0);
  const resumed=f.make(),retry=await send(resumed,'operator_port_retry','Continue. A diagnostic mentioned http://127.0.0.1:3000.');
  assert.equal(retry.input.hostExecutionContext.readRequestedFactoryPort(),'3116');
  const sibling=path.join(f.agentParent,'other-child');
  fs.mkdirSync(path.join(sibling,'operations'),{recursive:true});fs.writeFileSync(path.join(sibling,'AGENTS.md'),'# Sibling\n');
  fs.writeFileSync(path.join(sibling,'operations/manifest.json'),JSON.stringify({health_url:'http://127.0.0.1:3116/health'}));
  await assert.rejects(retry.host.call('factory_propose',args),{field:'brief.technical.port',message:/Port 3116 is already declared/});
  retry.resolve({ok:true,processTreeExited:true});await until(()=>resumed.active.size===0);
  const selected=await send(resumed,'operator_port_change','HTTP port: 3179');
  const result=await selected.host.call('factory_propose',args);
  assert.equal(result.isError,false,JSON.stringify(result.content));
  const paths=voiceFactoryPaths({root,stateRoot:f.stateRoot,agentParent:f.agentParent,slug:'typed-child'});
  const session=loadVoiceFactory(paths,{chatId:binding.chatId,connectorId:'local'});
  assert.equal(JSON.parse(fs.readFileSync(path.join(paths.directory,'brief.json'))).technical.port,'3179');
  assert.match(factoryArtifact(paths,session,'contract').text,/TYPED_CHILD_PORT=3179\b/);
  const wrong=structuredClone(args);wrong.brief.technical.port='3000';
  const replay=await selected.host.call('factory_step',{action:'propose',...wrong});
  const operationId=JSON.parse(result.content[0].text).operationId;
  assert.ok(operationId);assert.equal(JSON.parse(replay.content[0].text).operationId,operationId);
  const revision=structuredClone(args);revision.brief.technical.childModelConnection='child-owned';
  revision.brief.goal='Compare the submitted proof with the approved revision.';
  const revised=await selected.host.call('factory_propose',revision);
  assert.equal(revised.isError,false,JSON.stringify(revised.content));
  assert.equal(JSON.parse(fs.readFileSync(path.join(paths.directory,'brief.json'))).technical.port,'3179');
  selected.resolve({ok:true,processTreeExited:true});await until(()=>resumed.active.size===0);
});

test('a Local port selection is scoped to the child and to user messages through the admitted turn',async t=>{
  const runtime=fixture(t,'local').make(),binding=(await runtime.create(create())).binding;
  const save=(id,text)=>runtime.registry.reserveTurn(binding.chatId,{clientMessageId:id,text,request:message(id),attachments:[]}).turn.turnId;
  const other=save('other_child_port',JSON.stringify({brief:{identity:{slug:'another-child'},technical:{port:'3100'}}}));
  const direct=save('direct_child_port',JSON.stringify({identity:{name:'Typed Child'},technical:{port:80}}));
  assert.equal(runtime.registry.requestedFactoryPort(binding,direct),'80');
  const first=save('first_child_port','Use HTTP port 3116.');
  const conflict=save('two_child_ports','HTTP port: 3121\nHTTP port: 3122');
  const range=save('invalid_child_port','HTTP port: 70000');
  const change=save('later_child_port','technical.port=3188');
  assert.equal(runtime.registry.requestedFactoryPort(binding,other),null);
  assert.equal(runtime.registry.requestedFactoryPort(binding,first),'3116');
  for(const id of [conflict,range])assert.throws(()=>runtime.registry.requestedFactoryPort(binding,id),{code:'factory_requested_port_invalid'});
  assert.equal(runtime.registry.requestedFactoryPort(binding,change),'3188');
});

test('typed entry prepares private drafts without a redundant approval and cannot adopt its draft in another chat',{timeout:60000},async t=>{
  const f=fixture(t),runtime=f.make(),binding=(await runtime.create(create())).binding;
  await runtime.start(binding.chatId,message('typed_worker_turn'));await until(()=>f.runs.length===1);const run=f.runs[0];
  const brief={identity:{name:'Typed Child',slug:'typed-child'},goal:'Count lines in a local text file.',user:'Local operator',successCriteria:['Returns the exact JSON line count.'],coreFunctions:['Count a selected file'],nonGoals:['No network or services'],technical:{runtimeFamily:'cli',primaryInterface:'CLI',serviceMode:'none',repositoryResearchPolicy:'not-applicable',repositoryAdoptionMode:'none',repositoryResearchWaiverReason:'A deterministic line counter needs no third-party repository.'}};
  const call=run.host.call('factory_step',{operation_id:'typed_factory_init',action:'init',brief,build_token_budget:10000});
  assert.equal(runtime.pendingRequests(binding.chatId).length,0);
  const result=JSON.parse((await call).content[0].text);assert.equal(result.status,'completed',result.text);
  const p=voiceFactoryPaths({root,stateRoot:f.stateRoot,agentParent:f.agentParent,slug:'typed-child'}),state=loadVoiceFactory(p,{chatId:binding.chatId,connectorId:'claude'});
  assert.equal(state.phase,'contract-draft');assert.equal(factoryArtifact(p,state,'contract').frontmatter.status,'draft');assert.equal(state.contractApproval,undefined);assert.equal(state.outcomeApproval,undefined);assert.equal(fs.existsSync(p.target),false);
  assert.equal((await runtime.create(create())).binding.chatId,binding.chatId);
  await assert.rejects(runtime.create(create('another_factory_chat')),{code:'factory_target_exists'});
  await assert.rejects(run.host.call('factory_step',{operation_id:'outcome_without_approval',action:'create_outcome'}),{code:'factory_contract_approval_required'});
});

for(const provider of ['claude','neuraldeep'])test(`${provider}: explicit factory status retains the chat and replay receipt without a parent inference`,async t=>{
  const f=fixture(t,provider),runtime=f.make(),binding=(await runtime.create(create('factory_control_create'))).binding;
  const input={...message('factory_control_status'),factoryAction:{operation_id:'factory_control_status_01',action:'status'}};
  const started=await runtime.start(binding.chatId,input);
  await until(()=>runtime.active.size===0);
  assert.equal(f.runs.length,0);
  assert.equal(runtime.registry.turn(binding.chatId,started.accepted.turn.turnId).status,'completed');
  assert.equal(runtime.require(binding.chatId).nativeThreadId,binding.nativeThreadId);
  assert.equal(runtime.require(binding.chatId).modelId,'pinned-model');
  const replay=await f.make().start(binding.chatId,input);
  assert.equal(replay.replayed,true);assert.equal(replay.accepted.turn.turnId,started.accepted.turn.turnId);assert.equal(f.runs.length,0);
  await assert.rejects(runtime.start(binding.chatId,{...input,factoryAction:{...input.factoryAction,action:'finish'}}),{code:'idempotency_conflict'});
});

test('explicit factory control rejects authority, retargeting, attachments and queueing before dispatch',async t=>{
  const f=fixture(t),runtime=f.make(),binding=(await runtime.create(create('factory_control_guards'))).binding;
  const input={...message('factory_control_invalid'),factoryAction:{operation_id:'factory_control_guard_01',action:'status'}};
  for(const factoryAction of [null,[],{}, {...input.factoryAction,approved:true},{...input.factoryAction,root:'/other'}, {...input.factoryAction,action:'approve_contract'}, {...input.factoryAction,action:'init'}, {...input.factoryAction,operation_id:'../escape'},{...input.factoryAction,action:'delivery_resume',answer:42}])await assert.rejects(runtime.start(binding.chatId,{...input,factoryAction}),{code:'factory_control_invalid'});
  await assert.rejects(runtime.start(binding.chatId,{...input,attachments:['image']}),{code:'factory_control_invalid'});
  await assert.rejects(runtime.enqueue(binding.chatId,input),{code:'factory_control_queue_denied'});
  assert.equal(f.runs.length,0);assert.equal(runtime.registry.turnsPage(binding.chatId).data.length,0);
  const ordinary=(await runtime.create({clientThreadId:'ordinary_control_scope',source:'chat',workspace:{mode:'read-only'}})).binding;
  await assert.rejects(runtime.start(ordinary.chatId,input),{code:'factory_control_invalid'});
});

test('a confirmed NeuralDeep failure before init can continue in a new chat with its original measured budget',async t=>{
  const f=fixture(t,'neuraldeep'),runtime=f.make(),first=(await runtime.create(create('early_failure_first'))).binding;
  await runtime.start(first.chatId,message('early_failure_message'));await until(()=>f.runs.length===1);
  await f.runs[0].input.onBudgetCheckpoint({requests:[{status:'measured',usage:{totalTokens:16615},reservedTokens:16615,createdAt:'2026-11-11T12:00:00.000Z',finishedAt:'2026-11-11T12:00:01.000Z'}]});
  f.runs[0].resolve({ok:false,errorCode:'neuraldeep_model_identity_mismatch',processTreeExited:true});await until(()=>runtime.active.size===0);
  const next=(await runtime.create(create('early_failure_new_chat'))).binding;
  await runtime.start(next.chatId,message('early_failure_new_message'));await until(()=>f.runs.length===2);
  assert.equal(f.runs[1].input.tokenBudget,10_000_000-16615);
  assert.equal(runtime.registry.turnsPage(first.chatId).data[0].status,'failed');
  const paths=voiceFactoryPaths({root,stateRoot:f.stateRoot,agentParent:f.agentParent,slug:'typed-child'});
  assert.equal(fs.existsSync(paths.file),false);assert.equal(fs.existsSync(paths.target),false);
});

test('answering a persisted Contract card resumes the provider chat once and applies the saved exact decision',{timeout:30000},async t=>{
  const f=fixture(t),runtime=f.make(),binding=(await runtime.create(create('late_approval_create'))).binding;
  await runtime.start(binding.chatId,message('late_approval_turn'));await until(()=>f.runs.length===1);
  const run=f.runs[0],brief={identity:{name:'Typed Child',slug:'typed-child'},goal:'Count lines in a local text file.',user:'Local operator',successCriteria:['Returns the exact JSON line count.'],coreFunctions:['Count a selected file'],technical:{runtimeFamily:'cli',primaryInterface:'CLI',serviceMode:'none',repositoryResearchPolicy:'not-applicable',repositoryAdoptionMode:'none',repositoryResearchWaiverReason:'A deterministic line counter needs no third-party repository.'}};
  await run.host.call('factory_step',{operation_id:'late_approval_init',action:'init',brief,build_token_budget:10000});
  const paths=voiceFactoryPaths({root,stateRoot:f.stateRoot,agentParent:f.agentParent,slug:'typed-child'});
  const state=()=>loadVoiceFactory(paths,{chatId:binding.chatId,connectorId:'claude'}),sha=factoryArtifact(paths,state(),'contract').sha256;
  const operation=run.host.call('factory_step',{operation_id:'late_approval_contract',action:'approve_contract',expected_sha256:sha}).catch(error=>error);
  await until(()=>runtime.pendingRequests(binding.chatId).length===1);
  run.input.cancelPendingApprovals();await run.host.close();await operation;
  run.resolve({ok:false,errorCode:'provider_request_expired',processTreeExited:true});await until(()=>runtime.active.size===0);
  const request=runtime.pendingRequests(binding.chatId)[0];assert.ok(request);assert.equal(state().contractApproval,undefined);
  const answer={requestId:request.requestId,revision:request.presentation.revision,clientMessageId:'late_approval_answer',decision:'accept'};
  assert.equal((await runtime.answerRequest(binding.chatId,answer)).resumeRequired,true);await until(()=>f.runs.length===2);
  await runtime.answerRequest(binding.chatId,answer);assert.equal(f.runs.length,2);
  const result=JSON.parse((await f.runs[1].host.call('factory_step',{operation_id:'late_approval_apply',action:'approve_contract',expected_sha256:sha})).content[0].text);
  assert.equal(result.status,'completed',JSON.stringify(result));assert.ok(state().contractApproval);assert.equal(runtime.pendingRequests(binding.chatId).length,0);
});
