import assert from 'node:assert/strict';
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {nextFactoryAction,factoryOperationId} from '../scripts/agents-mother/factory-continuation.mjs';
import {readBoundFactoryProgress} from '../scripts/agents-mother/factory-progress.mjs';
import {factoryMilestone,factoryVoiceDisplay} from '../scripts/agents-mother/factory-milestone.mjs';
import {deliveryExplanation} from '../scripts/agents-mother/delivery-explanation.mjs';
import {scenarios,productFactoryFixture,until} from './helpers/product-factory.mjs';

test('Voice and Task Chat cannot turn the end of a controller reply into a completed product',()=>{
 const partial=factoryMilestone({phase:'card-blocked'},{status:'verified',blockers:[]},{commit:'tested'});
 assert.equal(partial.kind,'partial');assert.equal(factoryVoiceDisplay('complete',true,partial).complete,false);
 const blocked=factoryMilestone({}, {status:'blocked',blockers:[{code:'iteration_budget_exhausted',title:'Build attempts exhausted',question:'Continue?'}]},null);
 assert.match(blocked.summary,/attempts/);assert.equal(factoryVoiceDisplay('complete',true,blocked).status,'waiting_for_operator');assert.ok(factoryVoiceDisplay('complete',true,blocked).ceiling<100);
 assert.equal(factoryVoiceDisplay('aborted',true,blocked).complete,true);
 // Before the first saved step the workflow is unknown: a model-led request has
 // no document reviews, so only a started reviewed draft announces them.
 const notStarted=factoryMilestone(null,null,null);
 assert.equal(notStarted.kind,'proposal');assert.equal(notStarted.label,'Clarifying the task');assert.doesNotMatch(notStarted.summary,/review/i);
 assert.match(factoryMilestone({phase:'contract-draft'},null,null).summary,/in separate reviews/);
 // Both older accepted pilots still have this pre-acceptance factory phase.
 const accepted=factoryMilestone({phase:'awaiting-manual-acceptance'},{status:'accepted',acceptance:'accepted',blockers:[]},{commit:'tested'});
 assert.equal(factoryVoiceDisplay('complete',true,accepted).complete,true);
 assert.equal(factoryVoiceDisplay('complete',true).complete,true,'An unrelated ordinary task retains its terminal status');
});
test('planner stops at authority and uncertainty boundaries without an effect',()=>{
 const s={phase:'research',research:'r',pattern:'p',contract:'c',contractApproval:{sha256:'c'},outcome:'o',outcomeApproval:{sha256:'o'},researchStage:'published'};
 const plan=(patch,ledger)=>nextFactoryAction({...s,...patch},ledger);
 assert.deepEqual(plan({}),{kind:'step',action:'scaffold'});
 for(const p of [{contractApproval:null},{outcomeApproval:null},{running:{action:'deliver'}},{continuationPause:'scaffold'},{phase:'research',researchStage:'collected'},{runId:'bound'}])assert.equal(plan(p).kind,'wait');
 const ledger={run_id:'bound',status:'blocked',iteration:1,budget:{legacy_usage_unverified:false,unaccounted_attempts:[],tokens_used:10,max_tokens:20},blockers:[{code:'token_budget_exhausted',options:[{id:'verify-only'}]}]};
 assert.equal(plan({runId:'bound'},ledger).action,'verify');
 for(const l of [{...ledger,run_id:'foreign'},{...ledger,budget:{...ledger.budget,tokens_used:21}},{...ledger,budget:{...ledger.budget,legacy_usage_unverified:true}}])assert.equal(plan({runId:'bound'},l).kind,'wait');
 assert.equal(plan({runId:'bound',hostVerifiedIteration:1},ledger).kind,'wait');
 assert.notEqual(factoryOperationId({...s,chatId:'a'},'deliver'),factoryOperationId({...s,chatId:'b'},'deliver'));
});
test('an interrupted build resumes its own run from the ledger; a failed step is still inspected',()=>{
 const s={phase:'scaffolded',scaffoldRevision:'baseline',contract:'c',contractApproval:{sha256:'c'},outcome:'o',outcomeApproval:{sha256:'o'},continuationPause:'deliver',interruptedStep:{action:'deliver'},runId:'bound'};
 const ledger={run_id:'bound',status:'building',iteration:1,blockers:[],budget:{legacy_usage_unverified:false,tokens_used:10,max_tokens:20,unaccounted_attempts:[{executor_result:'executor/iteration-001.json',reason:'usage_unavailable'}]}};
 // The saved attempt is reconciled inside the resumed run, so unknown usage does not stop the resume itself.
 assert.deepEqual(nextFactoryAction(s,ledger),{kind:'step',action:'delivery_resume'});
 assert.deepEqual(nextFactoryAction(s,{...ledger,status:'blocked',blockers:[{code:'goal_usage_unavailable',options:[]}]}),{kind:'wait',reason:'delivery_decision'},'unmeasured usage of a finished attempt is settled by the user');
 assert.deepEqual(nextFactoryAction(s,{...ledger,status:'blocked',blockers:[{code:'verifier_modified',options:[]}],budget:{...ledger.budget,unaccounted_attempts:[]}}),{kind:'wait',reason:'delivery_decision'});
 const settled={...ledger,status:'verified',budget:{...ledger.budget,unaccounted_attempts:[]}};
 assert.deepEqual(nextFactoryAction(s,settled),{kind:'step',action:'delivery_status'},'the session first reads a run that settled without it');
 assert.deepEqual(nextFactoryAction({...s,phase:'delivery-verified'},settled),{kind:'step',action:'finish'});
 assert.deepEqual(nextFactoryAction(s,{...ledger,run_id:'foreign'}),{kind:'wait',reason:'reconcile'});
 const {runId,...unstarted}=s;assert.deepEqual(nextFactoryAction(unstarted,null),{kind:'step',action:'deliver'});
 // Without the host's interruption record the same pause is a failed step.
 for(const patch of [{interruptedStep:undefined},{interruptedStep:{action:'verify'}},{continuationPause:'scaffold',interruptedStep:{action:'scaffold'}}])
  assert.deepEqual(nextFactoryAction({...s,...patch},ledger),{kind:'wait',reason:'inspect_step'});
 assert.equal(factoryMilestone(s,deliveryExplanation(ledger),null).label,'Build paused');
 assert.equal(factoryVoiceDisplay('complete',true,factoryMilestone(s,deliveryExplanation(ledger),null)).status,'waiting_for_operator');
 assert.equal(factoryMilestone({...s,interruptedStep:undefined},deliveryExplanation(ledger),null).label,'Step paused');
});
test('expected implementation, repair, and a real interruption stay distinct without changing execution state',()=>{
 const state={phase:'scaffolded',scaffoldRevision:'baseline',outcomeApproval:{},running:{action:'deliver'}};
 const ledger={status:'building',phase:'implementation',iteration:1,version:1,blockers:[],budget:{tokens_used:0,max_tokens:100,max_iterations:2,legacy_usage_unverified:false,unaccounted_attempts:[]}};
 const before=structuredClone(ledger),show=(s=state,l=ledger)=>factoryMilestone(s,deliveryExplanation(l),null);
 assert.equal(show().summary,'The scaffold is ready. Implementing the agent behavior.');
 assert.equal(factoryVoiceDisplay('complete',true,show()).status,'running');
 assert.match(show(state,{...ledger,iteration:0,phase:'repair'}).summary,/Preparing to implement/);
 assert.match(show(state,{...ledger,iteration:2}).summary,/mismatch.*Fixing.*verifying again/);
 assert.match(show(state,{...ledger,status:'verifying'}).summary,/Checking the agent behavior/);
 assert.match(show(state,{...ledger,phase:'repair',failure_history:[{trial_ids:['build-executor']}]}).summary,/builder call.*checking the saved files/);
 assert.equal(show({...state,running:null}).kind,'reconcile');
 // The same saved marker without a turn that could own it is a stopped build, not progress.
 const idle=(s=state,l=ledger)=>factoryMilestone(s,deliveryExplanation(l),null,{turnActive:false});
 assert.deepEqual([idle().kind,idle().label],['stopped','Build paused']);assert.match(idle().summary,/Send a message in this chat to continue/);
 assert.equal(factoryVoiceDisplay('complete',true,idle()).status,'waiting_for_operator');
 assert.equal(factoryMilestone(state,deliveryExplanation(ledger),null,{turnActive:true}).label,'Implementing');
 assert.equal(idle({...state,running:{action:'scaffold'}},{...ledger,status:'created'}).label,'Step not confirmed');
 assert.match(show(state,{...ledger,status:'cancelled'}).summary,/ended without acceptance.*New work/);
 assert.match(show(state,{...ledger,status:'paused'}).summary,/waiting for a request to continue/);
 const blocked={...ledger,status:'blocked',blockers:[{code:'build_runtime_unavailable',summary:'secret-provider-log',options:[{id:'retry-after-upgrade'}]}]};
 const view=show(state,blocked);
 assert.equal(view.kind,'decision');assert.match(view.summary,/could not be connected.*paused.*restoring/);
 assert.equal(factoryVoiceDisplay('complete',true,view).status,'waiting_for_operator');
 assert.doesNotMatch(JSON.stringify(deliveryExplanation(blocked)),/secret-provider-log/);
 for(const continuationPause of ['research_collect','scaffold','deliver','finish']){
   const paused=show({...state,running:null,continuationPause});
   assert.ok(['stopped','partial'].includes(paused.kind));assert.doesNotMatch(paused.summary,/Implementing|Fixing/);
 }
 assert.match(show(state,{...blocked,blockers:[{code:'unknown-failure',summary:'private-log',options:[{id:'unknown-option'}]}]}).summary,/cause is not yet known.*log/);
 assert.deepEqual(ledger,before);
});
for(const scenario of scenarios)test(scenario.connectorId+': host continues after two decisions and hands off observed output from the exact revision',{timeout:120000},async t=>{
 const buildViews=[];
 const f=await productFactoryFixture(scenario,event=>{if(event==='build-started')buildViews.push(f.progress());},{automate:true});t.after(()=>f.close());
 const call=async(a,args)=>{const v=await f.call(a,args);assert.equal(v.error,undefined,JSON.stringify(v));assert.notEqual(v.ok,false,JSON.stringify(v));assert.notEqual(v.continuationFailed,true,JSON.stringify(v));return v;};
 const brief=f.brief;
 brief.technical.preset='generic';
 brief.technical.serviceMode='none';
 // A deterministic child can have the saved Pritha connection preference without a provider.
 if(scenario.connectorId==='claude')brief.technical.childModelConnection='pritha';
 await call('init',{brief,build_token_budget:10000,build_iteration_budget:2});
 const draft=f.artifact('contract');
 if(scenario.connectorId==='claude')assert.match(draft.text,/^- Child model connection: pritha$/m);
 assert.equal((await f.call('approve_contract',{expected_sha256:draft.sha256})).error,'scaffold_adapter_unavailable');
 assert.equal(f.pending().length,0);
 const edits=[{from:'- Service mode: none',to:'- Service mode: process'}];
 const declaredPort=draft.text.match(/^- `\.env\.example` variables:.*$/m)[0];
 const localPort='- `.env.example` variables: '+scenario.portVariable;
 if(declaredPort!==localPort)edits.push({from:declaredPort,to:localPort});
 const revised=edits.reduce((body,edit)=>body.replace(edit.from,edit.to),draft.text);
 assert.notEqual(revised,draft.text);
 await call('patch_draft',{artifact:'contract',expected_sha256:draft.sha256,edits,expected_result_sha256:createHash('sha256').update(revised).digest('hex')});
 assert.equal(f.state().continuationProfile,undefined);
 const approve=async kind=>{const pending=call('approve_'+kind,{expected_sha256:f.artifact(kind).sha256});await until(()=>f.pending().length===1);
   assert.equal(f.pending()[0].presentation.automaticContinuation,kind==='contract'?true:undefined);
   await f.answer();return pending;};
 assert.deepEqual((await approve('contract')).continued,['create_outcome']);
 assert.equal(f.state().continuationProfile,'api-local-v1');
 await call('prepare_product_trial',{expected_sha256:f.artifact('outcome').sha256,trial:f.trial});
 assert.deepEqual((await approve('outcome')).continued,['research','research_collect']);
 const page=await call('research_status',{offset:1});assert.equal(page.offset,1);assert.ok(page.sources[0].passages.length);
 const publish=await f.research();
 assert.equal(publish.continuationFailed,false,JSON.stringify(publish));assert.deepEqual(publish.continued,['scaffold','deliver','finish'],JSON.stringify(f.progress()));
 assert.equal(f.reviews.length,2);assert.equal(f.builds.length,1);
 assert.equal(buildViews.length,1);assert.equal(buildViews[0].milestone.kind,'building');
 assert.equal(buildViews[0].milestone.summary,'The scaffold is ready. Implementing the agent behavior.');
 assert.deepEqual(buildViews[0].delivery.blockers,[]);
 const opts={root:f.root,stateRoot:f.stateRoot,agentParent:f.paths.parent,slug:f.paths.slug,target:f.paths.target,chatId:f.chatId,connectorId:scenario.connectorId,model:scenario.model};
 const before=fs.readFileSync(f.paths.file);const view=readBoundFactoryProgress(opts);
 assert.equal(view.delivery?.status,'verified',JSON.stringify(view));
 assert.deepEqual(readBoundFactoryProgress(opts),view);
 assert.equal(readBoundFactoryProgress({...opts,chatId:'chat_foreign'}).available,false);
 assert.deepEqual(fs.readFileSync(f.paths.file),before);
 assert.ok(view.firstUse,JSON.stringify(publish.continuationResult));
 assert.equal(f.state().localApplication.status,'applied',JSON.stringify(f.state().localApplication));
 assert.equal(view.firstUse.directory,f.paths.target);
 assert.equal(view.firstUse.disposition,'applied-local-project');
 assert.equal(view.firstUse.modelVerification,undefined);
 assert.deepEqual(view.firstUse.observed.http,f.trial.http[0].expected_json);
 assert.equal(execFileSync('git',['rev-parse','HEAD'],{cwd:f.paths.target,encoding:'utf8'}).trim(),view.firstUse.commit);
 assert.equal(f.state().phase,'awaiting-manual-acceptance');
 const portable=fs.mkdtempSync(path.join(os.tmpdir(),'pritha-clean-product-'));t.after(()=>fs.rmSync(portable,{force:true,recursive:true}));
 execFileSync('git',['clone','--quiet','--no-local','--no-checkout',view.firstUse.directory,portable]);
 execFileSync('git',['checkout','--quiet','--detach',view.firstUse.commit],{cwd:portable});
 const result=execFileSync('/bin/sh',['-c',view.firstUse.commands.cli],{cwd:portable,env:{PATH:path.dirname(process.execPath)+':/usr/bin:/bin',HOME:portable},encoding:'utf8'});
 assert.deepEqual(JSON.parse(result),view.firstUse.observed.cli);
 fs.appendFileSync(path.join(view.firstUse.directory,scenario.entrypoint),'\n// changed\n');
 assert.equal(readBoundFactoryProgress(opts).firstUse,null,'Old evidence cannot hand off a changed revision');
});
