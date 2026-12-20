import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {FactoryBudget,readFactoryBudget,factoryBudgetForRun,FACTORY_STABILITY_BUDGET} from '../scripts/agents-mother/factory-budget.mjs';
import {scaffoldCapability} from '../scripts/agents-mother/scaffold/capabilities.mjs';

function fixture(t){
  const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'pritha-factory-budget-')));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  for(const name of ['root','state','children'])fs.mkdirSync(path.join(base,name));
  const options={root:path.join(base,'root'),stateRoot:path.join(base,'state'),agentParent:path.join(base,'children'),slug:'budget-child',chatId:'chat_budget_fixture',connectorId:'neuraldeep'};
  return {options,budget:new FactoryBudget(options)};
}
const row=(tokens,status='measured',reserve=tokens,seconds=1)=>({status,reservedTokens:reserve,usage:status==='measured'?{totalTokens:tokens}:null,
  createdAt:'2026-11-09T10:00:00.000Z',finishedAt:new Date(Date.parse('2026-11-09T10:00:00.000Z')+seconds*1000).toISOString()});

test('one durable budget includes preparation, build and resumed work without double charges',async t=>{
  const {options,budget}=fixture(t);await budget.ensure();
  await budget.checkpoint('parent-1','preparation',{requests:[row(2_000_000)]});
  await budget.checkpoint('build-1','build',{requests:[row(3_000_000)]});
  const resumed=new FactoryBudget(options);
  await resumed.checkpoint('parent-1','preparation',{requests:[row(2_000_000)]});
  await resumed.checkpoint('parent-2','preparation',{requests:[row(1_000_000)]});
  const value=readFactoryBudget(options);
  assert.equal(value.observedTokens,6_000_000);assert.equal(value.preparationTokens,3_000_000);assert.equal(value.buildTokens,3_000_000);
  assert.equal(value.remainingTokens,4_000_000);assert.equal(value.activeMs,3000);assert.equal(value.usageKnown,true);
});
test('parent and child reservations compete for the same limit before either dispatches',async t=>{
  const {options,budget}=fixture(t);await budget.ensure();
  const second=new FactoryBudget(options);
  const outcomes=await Promise.allSettled([budget.checkpoint('parent','preparation',{requests:[row(0,'reserved',6_000_000)]}),second.checkpoint('child','build',{requests:[row(0,'reserved',6_000_000)]})]);
  assert.equal(outcomes.filter(value=>value.status==='fulfilled').length,1);
  assert.equal(outcomes.find(value=>value.status==='rejected').reason.code,'factory_token_budget_exhausted');
  assert.equal(budget.view().chargedTokens,6_000_000);
});
test('unknown usage retains its conservative charge and measured settlement releases only that reservation',async t=>{
  const {budget}=fixture(t);await budget.checkpoint('old','preparation',{requests:[row(0,'unknown',500_000)]});
  assert.equal(budget.view().usageKnown,false);assert.equal(budget.check().remainingTokens,9_500_000);
  await budget.checkpoint('new','build',{requests:[row(0,'reserved',300_000)]});
  await budget.checkpoint('new','build',{requests:[row(80_000,'measured',300_000)]});
  assert.equal(budget.view().chargedTokens,580_000);assert.equal(budget.view().observedTokens,80_000);
  assert.equal(budget.view().uncertainAttempts,1);
});
test('a stale delivery receipt settles a native build once and preserves the factory elapsed time', async t => {
  const { budget } = fixture(t);
  const id = 'codex-build:run:1';
  await budget.observe(id, 'build', { source: 'native-counter', observedTokens: 0, chargedTokens: 1000, activeMs: 800, usageKnown: false });
  const measured = { source: 'native-counter', observedTokens: 70, chargedTokens: 70, activeMs: 500, usageKnown: true };
  await budget.observe(id, 'build', measured);
  assert.equal(budget.view().activeMs, 800);
  await budget.observe(id, 'build', { ...measured, activeMs: 1000 });
  await budget.observe(id, 'build', measured);
  const value = budget.view();
  assert.equal(value.activeMs, 1000);
  assert.equal(value.chargedTokens, 70);
  assert.equal(value.reservationTokens, 0);
  await assert.rejects(budget.observe(id, 'build', { ...measured, observedTokens: 69, chargedTokens: 69 }), { code: 'factory_budget_receipt_conflict' });
});
test('time is active request time, excludes approval gaps, and cannot be reset with a new object',async t=>{
  const {options,budget}=fixture(t);
  const first=row(40),second={...row(50),createdAt:'2026-11-09T18:00:00.000Z',finishedAt:'2026-11-09T18:00:02.000Z'};
  await budget.checkpoint('parent','preparation',{requests:[first,second]});
  assert.equal(new FactoryBudget(options).view().activeMs,3000);
  await assert.rejects(budget.checkpoint('parent','preparation',{requests:[first]}),{code:'factory_budget_receipt_conflict'});
  await budget.native('native-parent','preparation',100,1000);await budget.native('native-parent','preparation',100,0);
  await budget.native('native-parent','preparation',120,500);
  assert.equal(budget.view().observedTokens,210);assert.equal(budget.view().activeMs,4500);
});
test('verified archive evidence restores legacy cached input once and preserves the original Goal receipt',async t=>{
  const {budget}=fixture(t),id='codex-build:run:1',proof={goalTokens:70,cachedInputTokens:180,totalTokens:250,archiveSha256:'a'.repeat(64)};
  const measured={observedTokens:70,chargedTokens:70,activeMs:100,usageKnown:true,source:'native-counter'};
  await budget.observe(id,'build',measured);
  await budget.reconcileBuildUsage(id,proof);await budget.reconcileBuildUsage(id,proof);
  await budget.observe(id,'build',measured);
  assert.equal(budget.view().buildTokens,250);assert.equal(budget.view().activeMs,100);
  assert.equal(Object.values(JSON.parse(fs.readFileSync(budget.p.file)).attempts)[0].observedTokens,70);
  await budget.observe(id,'build',{...measured,observedTokens:250,chargedTokens:250});
  assert.equal(budget.view().chargedTokens,250);
  await assert.rejects(budget.reconcileBuildUsage(id,{...proof,archiveSha256:'b'.repeat(64)}),{code:'factory_budget_receipt_conflict'});
});

test('existing uncertainty and identities are preserved; status has no write side effects',async t=>{
  const {options,budget}=fixture(t);assert.equal(readFactoryBudget(options).maxTokens,10_000_000);
  assert.equal(fs.existsSync(path.join(options.stateRoot,'agents')),false);
  await budget.observe('legacy','preparation',{observedTokens:476526,chargedTokens:476526,activeMs:0,usageKnown:false,source:'legacy-observation'});
  assert.equal(budget.view().observedTokens,476526);assert.equal(budget.view().usageKnown,false);
  assert.throws(()=>readFactoryBudget({...options,chatId:'chat_other'}),{code:'factory_budget_identity'});
});
test('generous stability limits and progress review do not turn useful iterations into a token-economy stop',async t=>{
  const {budget}=fixture(t);assert.ok(FACTORY_STABILITY_BUDGET.buildIterations>=20);
  await budget.checkpoint('p1','preparation',{requests:[row(2_000_000,'measured',2_000_000,650)]});
  assert.equal(budget.view().progressReview,true);assert.ok(budget.check().remainingTokens>0);
  await budget.progress('contract-hash-1');assert.equal(budget.view().progressReview,false);
  await budget.checkpoint('b1','build',{requests:[row(2_000_000,'measured',2_000_000,650)]});
  await budget.progress('contract-hash-1');assert.equal(budget.view().progressReview,true);
  await budget.progress('outcome-hash-2');assert.equal(budget.view().progressReview,false);
});
test('HTTP and API name the same supported process adapter; unsupported surfaces still fail',()=>{
  const data={runtimeFamily:'api',serviceMode:'process',secondaryInterfaces:'CLI',cliEntrypoint:'scripts/counsel.mjs'};
  for(const primaryInterface of ['HTTP','HTTP API','api'])assert.equal(scaffoldCapability({...data,primaryInterface}).supported,true);
  assert.equal(scaffoldCapability({...data,primaryInterface:'custom-device'}).supported,false);
});
test('an approved extension changes both limits once and never clears recorded usage',async t=>{
  const {budget}=fixture(t);await budget.checkpoint('parent','preparation',{requests:[row(450000)]});
  await budget.extend('approved-extension-1',{tokens:2_000_000,activeMs:600000});
  await budget.extend('approved-extension-1',{tokens:2_000_000,activeMs:600000});
  assert.equal(budget.view().maxTokens,12_000_000);assert.equal(budget.view().observedTokens,450000);
  assert.equal(budget.view().maxActiveMs,7_800_000);
  await assert.rejects(budget.extend('approved-extension-1',{tokens:3_000_000}),{code:'factory_budget_receipt_conflict'});
});

test('a resumed delivery resolves its original shared balance without factory worker options',async t=>{
  const {options,budget}=fixture(t);await budget.setTokenLimit({requestId:'set-before-run',expectedMaxTokens:10000000,maxTokens:100});
  await budget.native('native-parent','preparation',100);
  const state={run_id:'build-42',agent_slug:options.slug,source_project:budget.p.target,factory_budget:{chatId:options.chatId,connectorId:options.connectorId}};
  const scope={root:options.root,stateRoot:options.stateRoot,agentParent:options.agentParent};
  assert.throws(()=>new FactoryBudget(factoryBudgetForRun(state,scope)).check(),{code:'factory_token_budget_exhausted'});
  assert.throws(()=>factoryBudgetForRun({...state,factory_budget:{...state.factory_budget,chatId:'chat_foreign'}},scope),{code:'factory_budget_identity'});
  assert.equal(factoryBudgetForRun({...state,factory_budget:undefined},scope),undefined);
});

test('a chat can resume a build whose product name differs from its factory workspace', async t => {
  const {options, budget} = fixture(t);
  const {root, stateRoot, agentParent, slug, chatId, connectorId} = options;
  const scope = {root, stateRoot, agentParent};
  const state = {run_id: 'voice-' + slug + '-af129dec', agent_slug: 'sheet-counter', source_project: budget.p.target};
  const owner = {chatId, connectorId};
  await budget.setTokenLimit({requestId: 'small-initial-limit', expectedMaxTokens: 10_000_000, maxTokens: 100});
  await budget.native('parent', 'preparation', 60);
  await budget.native('first-builder', 'build', 40);
  fs.writeFileSync(path.join(budget.p.directory, 'session.json'), JSON.stringify({
    schema: 'pritha-voice-factory-v1', revision: 1, ...owner, slug, target: state.source_project, stateRoot, runId: state.run_id,
  }));
  for (const delivery of [state, {...state, factory_budget: owner}]) {
    const binding = factoryBudgetForRun(delivery, scope);
    assert.equal(binding?.slug, slug);
    assert.throws(() => new FactoryBudget(binding).check(), {code: 'factory_token_budget_exhausted'});
  }
  await budget.setTokenLimit({requestId: 'operator-raised-limit', expectedMaxTokens: 100, maxTokens: 150});
  const boundRun = {...state, factory_budget: owner};
  const resumed = new FactoryBudget(factoryBudgetForRun(boundRun, scope));
  assert.equal(resumed.check().remainingTokens, 50);
  await resumed.native('second-builder', 'build', 25);
  assert.equal(budget.view().buildTokens, 65);
  assert.equal(budget.view().observedTokens, 125);
  assert.throws(() => factoryBudgetForRun({...boundRun, source_project: path.join(root, slug)}, scope), {code: 'factory_budget_identity'});
});

const stoppedCoordinator={listIntents:()=>[{turnId:'turn_failed',state:'failed',exitConfirmed:true}],claims:()=>[]};
test('a new factory chat recovers a confirmed pre-init failure without resetting usage or limits',async t=>{
  const {options,budget}=fixture(t);await budget.ensure();
  await budget.native('native-parent','preparation',16615,2508);
  await budget.extend('approved-extension',{tokens:1000});
  const next=new FactoryBudget({...options,chatId:'chat_new',connectorId:'codex'});
  await next.ensure({coordinator:stoppedCoordinator});
  await next.native('native-parent','preparation',25,10);
  assert.equal(next.view().observedTokens,16640);
  assert.equal(next.view().maxTokens,10_001_000);
  assert.equal(next.view().activeMs,2518);
  await assert.rejects(budget.ensure({coordinator:stoppedCoordinator}),{code:'factory_attempt_moved'});
  const saved=JSON.parse(fs.readFileSync(next.p.file,'utf8'));
  assert.equal(saved.handoffs[0].from.chatId,options.chatId);
  assert.deepEqual(saved.handoffs[0].turns,['turn_failed']);
});
test('pre-init recovery never adopts active, uncertain, scaffolded or accepted work',async t=>{
  for(const scenario of ['active','claim','unknown','missing','session','target','build'])await t.test(scenario,async t=>{
    const {options,budget}=fixture(t);await budget.ensure();
    let coordinator=stoppedCoordinator;
    if(scenario==='active')coordinator={...coordinator,listIntents:()=>[{state:'running'}]};
    if(scenario==='claim')coordinator={...coordinator,claims:()=>[{detail:{chatId:options.chatId}}]};
    if(scenario==='unknown')coordinator={...coordinator,listIntents:()=>[{state:'failed',exitConfirmed:false}]};
    if(scenario==='missing')coordinator={...coordinator,listIntents:()=>[]};
    if(scenario==='session')fs.writeFileSync(path.join(budget.p.directory,'session.json'),'{}');
    if(scenario==='target')fs.mkdirSync(budget.p.target);
    if(scenario==='build')await budget.native('build','build',10);
    const next=new FactoryBudget({...options,chatId:'chat_new'});
    await assert.rejects(next.ensure({coordinator}),{code:['active','claim'].includes(scenario)?'factory_attempt_active':'factory_attempt_recovery_required'});
    assert.equal(budget.view().observedTokens,scenario==='build'?10:0);
  });
});
