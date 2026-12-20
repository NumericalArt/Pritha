import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { scenarios, productFactoryFixture, until } from './helpers/product-factory.mjs';
import { runTrialPlan } from '../scripts/agents-mother/trial-runner.mjs';
import { approveOutcomeSpec } from '../scripts/agents-mother/outcome-spec.mjs';
import { enrollCapability } from '../scripts/agent-communication/directory.mjs';
import { listGrants } from '../scripts/agent-communication/policy.mjs';
import { readAgentCatalog } from '../scripts/agents-mother/identity.mjs';
import { SPECIALIST, installFixtureAgent, readFixtureDocuments } from './helpers/agent-communication-fixture.mjs';
import { SUMMARIZE, callerFactory } from './helpers/peer-caller-factory.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
const ok = result => { assert.equal(result.error, undefined, JSON.stringify(result)); assert.notEqual(result.ok, false, JSON.stringify(result)); return result; };

test('factory automatically repairs unsafe Stop even after product JSON passes', {timeout:120000}, async t=>{
  const f=await productFactoryFixture({...scenarios[1],unsafeFirstStop:true});t.after(()=>f.close());
  ok(await f.call('init',{brief:f.brief,build_token_budget:10000,build_iteration_budget:3}));
  const approve=async kind=>{const p=f.call('approve_'+kind,{expected_sha256:f.artifact(kind).sha256});await until(()=>f.pending().length===1);await f.answer();ok(await p);};
  await approve('contract');ok(await f.call('create_outcome'));
  ok(await f.call('prepare_product_trial',{expected_sha256:f.artifact('outcome').sha256,trial:f.trial}));
  const full=f.artifact('outcome');
  const missing=full.text.replace(/### Trial: managed-stop\n[\s\S]*?(?=### Trial:|## Demo script)/,'');
  ok(await f.call('write_draft',{artifact:'outcome',expected_sha256:full.sha256,content:missing}));
  assert.equal((await f.call('approve_outcome',{expected_sha256:f.artifact('outcome').sha256})).error,'factory_managed_stop_trial_required');
  assert.equal(f.pending().length,0);
  ok(await f.call('write_draft',{artifact:'outcome',expected_sha256:f.artifact('outcome').sha256,content:full.text}));
  await approve('outcome');ok(await f.research());ok(await f.call('scaffold'));
  const result=ok(await f.call('deliver'));
  assert.equal(result.status,'verified',JSON.stringify(result));assert.equal(f.builds.length,2);
  assert.equal(f.reviews.length,2,'Repair uses existing approvals without additional questions.');
  const dir=path.join(f.stateRoot,'builds',f.scenario.slug,result.runId,'trial-results');
  const results=fs.readdirSync(dir).filter(n=>n.endsWith('.json')).sort().map(n=>JSON.parse(fs.readFileSync(path.join(dir,n))));
  const unsafe=results.find(r=>r.trials.find(t=>t.id==='product-http-cli')?.status==='passed' && r.trials.find(t=>t.id==='managed-stop')?.status==='failed');
  assert.ok(unsafe,'Passing product JSON alone must never mark the agent verified.');
  assert.match(unsafe.trials.find(t=>t.id==='managed-stop').execution.stderr,/Stop killed a foreign process/);
  assert.equal(results.at(-1).verification_status,'verified');
  const note=path.join(f.paths.target,'operator-note.txt');fs.writeFileSync(note,'preserve this');
  const deferred=ok(await f.call('finish'));
  assert.equal(deferred.localApplication.status,'pending');assert.equal(deferred.localApplication.reason,'source_has_changes');
  assert.equal(fs.readFileSync(note,'utf8'),'preserve this');
  assert.match(fs.readFileSync(path.join(f.paths.target,'scripts/server.mjs'),'utf8'),/implementation-required/);
  fs.unlinkSync(note);
  const applied=ok(await f.call('finish'));assert.equal(applied.localApplication.status,'applied');
  assert.equal(applied.firstUse.directory,f.paths.target);assert.equal(applied.card.status,'ready');
  assert.equal(f.reviews.length,2,'Local application is already explicitly authorized in the reviewed Outcome.');
});

for (const scenario of scenarios) test(`${scenario.name} via ${scenario.connectorId} Task Chat rejects unsupported Contract before approval and automatically builds after a stub fails`, { timeout: 120000 }, async t => {
  const f = await productFactoryFixture(scenario);
  t.after(() => f.close());
  const initialized = ok(await f.call('init', { brief: f.brief, build_token_budget: 10000, build_iteration_budget: 2 }));
  assert.deepEqual(initialized.scaffoldCapability.interfaces, ['web', 'cli']);
  assert.equal(initialized.scaffoldCapability.supported, true);
  assert.equal(f.pending().length, 0);
  assert.equal(f.state().contractApproval, undefined);

  const draft = f.artifact('contract');
  const unsupported = draft.text.replace('- Secondary interfaces: CLI', '- Secondary interfaces: Telegram');
  ok(await f.call('write_draft', { artifact: 'contract', expected_sha256: draft.sha256, content: unsupported }));
  const plan = ok(await f.call('scaffold_plan'));
  assert.equal(plan.capability.supported, false);
  const refused = await f.call('approve_contract', { expected_sha256: f.artifact('contract').sha256 });
  assert.equal(refused.error, 'scaffold_adapter_unavailable');
  assert.equal(f.pending().length, 0, 'Unsupported contracts must fail before the approval card.');
  assert.equal(f.state().contractApproval, undefined);
  assert.equal(fs.existsSync(f.paths.target), false);

  ok(await f.call('write_draft', { artifact: 'contract', expected_sha256: f.artifact('contract').sha256, content: draft.text }));
  const approvingContract = f.call('approve_contract', { expected_sha256: f.artifact('contract').sha256 });
  await until(() => f.pending().length === 1);
  assert.deepEqual(f.pending()[0].presentation.scaffoldCapability.interfaces, ['web', 'cli']);
  assert.equal(f.pending()[0].presentation.buildProvider, scenario.connectorId);
  assert.equal(f.pending()[0].presentation.buildModel, scenario.model);
  assert.equal(f.pending()[0].presentation.automaticContinuation, undefined);
  await f.answer();
  ok(await approvingContract);
  assert.equal(f.state().continuationProfile, undefined);
  assert.equal(f.shadow('approve_contract')?.action,'create_outcome');assert.equal(f.state().outcome,undefined,'Shadow saves a suggestion and does not create an Outcome.');
  ok(await f.call('create_outcome'));

  assert.equal((await f.call('approve_outcome', { expected_sha256: f.artifact('outcome').sha256 })).error, 'factory_product_trial_required');
  assert.equal(f.pending().length, 0, 'A structural smoke cannot authorize an API product.');
  const prepared = ok(await f.call('prepare_product_trial', { expected_sha256: f.artifact('outcome').sha256, trial: f.trial }));
  assert.equal(fs.existsSync(f.paths.target), false, 'Verifier preparation precedes the child.');
  assert.equal(f.state().outcomeApproval, undefined);
  assert.match(f.artifact('outcome').text, /Product target: scripts\/server\.mjs/);
  assert.match(f.artifact('outcome').text, new RegExp('Product target: ' + scenario.entrypoint.replace('.', '\\.')));
  const frozenVerifier = fs.readFileSync(path.join(f.paths.directory, 'trial-inputs', prepared.verifier.path), 'utf8');
  const approvingOutcome = f.call('approve_outcome', { expected_sha256: prepared.sha256 });
  await until(() => f.pending().length === 1);
  const review = f.pending()[0].presentation;
  assert.equal(review.trialInputs.find(file=>file.path==='verification/product.mjs').content, frozenVerifier);
  assert.equal(review.trialInputs.find(file=>file.path==='verification/product.mjs').sha256, prepared.verifier.sha256);
  assert.equal(review.trialInputs.length,2,'The separate managed Stop verifier must be presented before approval.');
  await f.answer();
  ok(await approvingOutcome);
  assert.equal(f.reviews.length, 2);

  ok(await f.research());
  ok(await f.call('scaffold'));
  assert.equal(f.state().phase, 'scaffolded');
  assert.match(fs.readFileSync(path.join(f.paths.target, 'scripts/server.mjs'), 'utf8'), /implementation-required/);
  const delivered = ok(await f.call('deliver'));
  assert.equal(delivered.status, 'verified', JSON.stringify(delivered));
  assert.equal(delivered.iteration, 1);
  assert.equal(delivered.budget.tokens_used, 120);
  assert.equal(f.builds.length, 1, 'The failed product Trial must cause exactly one build.');
  assert.equal(f.builds[0].connectorId, scenario.connectorId);
  assert.equal(delivered.manualAcceptance, 'pending');
  assert.equal(fs.readFileSync(path.join(delivered.worktree, 'verification/product.mjs'), 'utf8'), frozenVerifier);
  assert.equal(f.reviews.length, 2, 'Technical continuation must reuse the two document approvals.');
  const runRoot = path.join(f.stateRoot, 'builds', scenario.slug, delivered.runId);
  const results = fs.readdirSync(path.join(runRoot, 'trial-results')).filter(name => name.endsWith('.json'))
    .sort().map(name => JSON.parse(fs.readFileSync(path.join(runRoot, 'trial-results', name), 'utf8')));
  assert.equal(results[0].verification_status, 'failed');
  assert.equal(results.at(-1).verification_status, 'verified');
  assert.match(results[0].trials[0].execution.stderr, /CLI product failed/);

  // A constant/wrong CLI answer must still fail the unchanged reviewed verifier.
  const entry = path.join(delivered.worktree, scenario.entrypoint);
  const implementation = fs.readFileSync(entry, 'utf8');
  fs.writeFileSync(entry,'console.log('+JSON.stringify(JSON.stringify(f.trial.cli[0].expected_json))+');\n');
  const trialPlan = JSON.parse(fs.readFileSync(path.join(runRoot, 'trial-plan.json'), 'utf8'));
  const wrong = await runTrialPlan(trialPlan, { root: f.root, stateRoot: f.stateRoot, projectPath: delivered.worktree, backend: 'local', write: false });
  assert.equal(wrong.result.verification_status, 'failed');
  fs.writeFileSync(entry, implementation);
  const server = path.join(delivered.worktree, 'scripts/server.mjs');
  const serverImplementation = fs.readFileSync(server, 'utf8');
  fs.writeFileSync(server, serverImplementation.replace('JSON.stringify(run(JSON.parse(body)[' + JSON.stringify(scenario.field) + ']))', 'JSON.stringify({wrong:true})'));
  const wrongHttp = await runTrialPlan(trialPlan, { root: f.root, stateRoot: f.stateRoot, projectPath: delivered.worktree, backend: 'local', write: false });
  assert.equal(wrongHttp.result.verification_status, 'failed');
  assert.match(wrongHttp.result.trials[0].execution.stderr, /HTTP product JSON differs/);
  fs.writeFileSync(server, serverImplementation);
  const readme=path.join(delivered.worktree,'README.md');
  const guide=fs.readFileSync(readme,'utf8');
  fs.writeFileSync(readme,'Run node scripts/does-not-exist.mjs');
  const missingGuide=await runTrialPlan(trialPlan,{root:f.root,stateRoot:f.stateRoot,projectPath:delivered.worktree,backend:'local',write:false});
  assert.equal(missingGuide.result.verification_status,'failed');
  assert.match(missingGuide.result.trials[0].execution.stderr,/Document the verified first-use command/);
  fs.writeFileSync(readme,guide);
  assert.equal(f.builds.length, 1);
});

test('product Trial rejects undeclared interfaces, unsafe commands and stale drafts before writing or approval', { timeout: 30000 }, async t => {
  const f = await productFactoryFixture(scenarios[1]);
  t.after(() => f.close());
  ok(await f.call('init', { brief: f.brief, build_token_budget: 10000 }));
  const approving = f.call('approve_contract', { expected_sha256: f.artifact('contract').sha256 });
  await until(() => f.pending().length === 1); await f.answer(); ok(await approving);
  ok(await f.call('create_outcome'));
  const expected_sha256 = f.artifact('outcome').sha256;
  for (const trial of [{ http: f.trial.http }, { ...f.trial, cli: { ...f.trial.cli[0], argv: ['node', '../escape.mjs'] } }, { ...f.trial, injected: 'unknown' }]) {
    assert.match((await f.call('prepare_product_trial', { expected_sha256, trial })).error, /^factory_product_trial_/);
    assert.equal(f.artifact('outcome').sha256, expected_sha256);
  }
  const prepared = ok(await f.call('prepare_product_trial', { expected_sha256, trial: f.trial }));
  assert.equal((await f.call('prepare_product_trial', { expected_sha256, trial: f.trial })).error, 'factory_draft_changed');
  const pending = f.call('approve_outcome', { expected_sha256: prepared.sha256 });
  await until(() => f.pending().length === 1);
  const verifier = path.join(f.paths.directory, 'trial-inputs', prepared.verifier.path);
  fs.appendFileSync(verifier, '\nconsole.log("tampered");\n');
  await f.answer();
  const result = await pending;
  assert.ok(result.error || result.ok === false, JSON.stringify(result));
  assert.equal(f.state().outcomeApproval, undefined);
  assert.notEqual(hash(fs.readFileSync(verifier)), prepared.verifier.sha256);
  assert.equal(fs.existsSync(f.paths.target), false);
});

test('Task Chat preserves the accepted named port with a template env field and explains a mismatched HTTP Trial', { timeout: 30000 }, async t => {
  const f = await productFactoryFixture(scenarios[1]);
  t.after(() => f.close());
  ok(await f.call('init', { brief: f.brief, build_token_budget: 10000 }));
  const draft = f.artifact('contract');
  const content = draft.text.replace(/^- `\.env\.example` variables:.*$/m, '- `.env.example` variables: TBD')
    .replace(/^(- Success criteria:.*)$/m, '$1; Port configurable via YESNO_COUNSEL_PORT');
  ok(await f.call('write_draft', { artifact: 'contract', expected_sha256: draft.sha256, content }));
  assert.deepEqual(ok(await f.call('scaffold_plan')).capability.apiPort, { port: 3000, variable: 'YESNO_COUNSEL_PORT' });
  const approving = f.call('approve_contract', { expected_sha256: f.artifact('contract').sha256 });
  await until(() => f.pending().length === 1);
  assert.equal(f.pending()[0].presentation.scaffoldCapability.apiPort.variable, 'YESNO_COUNSEL_PORT');
  await f.answer(); ok(await approving);
  const accepted = f.artifact('contract').sha256;
  ok(await f.call('create_outcome'));
  const expected_sha256 = f.artifact('outcome').sha256, trial = f.trial;
  const wrong = structuredClone(trial);
  wrong.http[0].port_variable = 'WRONG_PORT';
  const rejected = await f.call('prepare_product_trial', { expected_sha256, trial: wrong });
  assert.equal(rejected.error, 'factory_product_trial_port_mismatch');
  assert.equal(rejected.field, 'trial.http[].port_variable');
  assert.equal(rejected.expected, 'YESNO_COUNSEL_PORT');
  assert.doesNotMatch(JSON.stringify(rejected), /WRONG_PORT/);
  assert.equal(f.artifact('outcome').sha256, expected_sha256);
  assert.equal(fs.existsSync(path.join(f.paths.directory, 'trial-inputs/verification/product.mjs')), false);
  const result = ok(await f.call('prepare_product_trial', { expected_sha256, trial }));
  assert.deepEqual(result.checks, trial);
  assert.equal(f.artifact('contract').sha256, accepted);
  assert.equal(f.state().outcomeApproval, undefined);
  assert.equal(fs.existsSync(f.paths.target), false);
});

test('a legacy approved API smoke cannot start delivery without a reviewed product Trial', { timeout: 30000 }, async t => {
  const f = await productFactoryFixture(scenarios[1]);
  t.after(() => f.close());
  ok(await f.call('init', { brief: f.brief, build_token_budget: 10000 }));
  const approving = f.call('approve_contract', { expected_sha256: f.artifact('contract').sha256 });
  await until(() => f.pending().length === 1); await f.answer(); ok(await approving);
  ok(await f.call('create_outcome'));
  // Reconstruct the pre-fix accepted smoke-only state through its public
  // approval compiler. Delivery must preserve those bytes and ask for revision.
  const oldDraft = f.artifact('outcome');
  approveOutcomeSpec(oldDraft.file, { root: f.root, stateRoot: f.stateRoot, approvedBy: 'user' });
  const approved = f.artifact('outcome');
  fs.writeFileSync(f.paths.file, JSON.stringify({ ...f.state(), phase: 'scaffolded',
    outcomeApproval: { sha256: approved.sha256, reviewedSha256: oldDraft.sha256, operationId: 'legacy_outcome_approval' } }));
  const result = await f.call('deliver');
  assert.equal(result.error, 'factory_product_trial_required');
  assert.equal(f.artifact('outcome').sha256, approved.sha256);
  assert.equal(f.state().runId, undefined);
  assert.equal(f.builds.length, 0);
});

// S13: two agents of one instance. The specialist is enrolled by the user; the
// caller is created in Task Chat by Pritha's model, which sees the specialist's
// capability in the factory status, records its choice and gets no document
// question. Creation grants nothing.
for (const [connectorId, builderModel] of [['codex', 'gpt-6-astra'], ['neuraldeep', 'gpt-oss-120b']]) test(`${connectorId} Task Chat creates a caller beside its specialist with zero document questions and no grant`, { timeout: 240000 }, async t => {
  const verified = () => ({ verification: { status: 'verified', head: 'a'.repeat(40) }, run: { updatedAt: '2026-11-16T08:00:00.000Z' } });
  const f = await callerFactory(t, 'chat-peer-' + connectorId, { connectorId, builderModel, hostOptions: { peerDirectory: { readiness: verified, observeRuntime: () => ({ state: 'unavailable' }) } } });
  installFixtureAgent(f, SPECIALIST);
  enrollCapability(readFixtureDocuments().descriptor.portable, f.options);
  const agents = () => readAgentCatalog({ ...f.options, fresh: true }).agents.map(agent => agent.agentId).sort();
  assert.deepEqual(agents(), [SPECIALIST.agentId]);

  // The first status of the chat offers the capability; the proposal consumes it.
  const first = ok(await f.call('status'));
  assert.equal(first.creationMode, 'model-led');
  assert.deepEqual(first.peerCapabilities.shortlist.map(row => [row.reference, row.consumed, row.providers[0].agentId, row.providers[0].verified]), [[SUMMARIZE, false, SPECIALIST.agentId, 'verified']]);
  const proposed = ok(await f.call('propose', f.input));
  assert.deepEqual(proposed.continued, ['approve_contract', 'create_outcome', 'prepare_product_trial', 'approve_outcome', 'research']);
  const review = ok(await f.call('status'));
  assert.deepEqual([review.peerCapabilities.shortlist[0].consumed, review.nextStep.requiredFields], [true, ['answer', 'delegation_choice']]);
  const finished = ok(await f.call('research_decide', { answer: 'The enrolled summarizer does the subtask; delegate it through the copied peer client and verify the protocol through execution.', delegation_choice: 'delegate' }));
  assert.equal(finished.continuationFailed, false, JSON.stringify(finished));
  assert.deepEqual(finished.continued, ['scaffold', 'deliver', 'finish']);
  assert.equal(f.state().phase, 'awaiting-manual-acceptance', JSON.stringify(finished));
  assert.equal(f.builds.length, 1);
  assert.deepEqual([f.state().contractApproval.approvedBy, f.state().outcomeApproval.approvedBy, f.state().researchDecision.actor, f.state().researchDecision.delegation.choice], ['pritha', 'pritha', 'pritha', 'delegate']);
  // Zero document questions: no approval was presented and none is waiting.
  assert.equal(f.reviews.length, 0);
  assert.equal(f.pending().length, 0);
  // Two agents, and the handoff says what the second one still lacks.
  const caller = f.state().agentId;
  assert.deepEqual(agents(), [SPECIALIST.agentId, caller].sort());
  assert.deepEqual([finished.continuationResult.peerAccess.callerAgentId, finished.continuationResult.peerAccess.missing, finished.continuationResult.peerAccess.ready], [caller, [SUMMARIZE], false]);
  const after = ok(await f.call('status'));
  assert.deepEqual([after.peerAccess.missing, after.nextStep.owner, after.nextStep.peerAccessPending], [[SUMMARIZE], 'user', true]);
  assert.match(after.peerAccess.grantPlans[0], new RegExp('^node scripts/pritha\\.mjs communication grant --caller ' + caller + ' --provider ' + SPECIALIST.agentId + ' '));
  assert.deepEqual(listGrants(f.options), []);
  assert.equal(fs.existsSync(path.join(f.stateRoot, 'private', 'communication')), false);
});

test('a reviewed workflow in an instance that offers a capability sees the shortlist and is asked for no choice', { timeout: 120000 }, async t => {
  const f = await productFactoryFixture(scenarios[1], () => {}, { hostOptions: { peerDirectory: { readiness: () => ({ verification: { status: 'unverified', reason: 'no-current-evidence' } }), observeRuntime: () => ({ state: 'unavailable' }) } } });
  t.after(() => f.close());
  installFixtureAgent(f, SPECIALIST);
  enrollCapability(readFixtureDocuments().descriptor.portable, { root: f.root, stateRoot: f.stateRoot, agentParent: f.agentParent });
  const first = ok(await f.call('status'));
  assert.equal(first.creationMode, 'reviewed');
  assert.deepEqual(first.peerCapabilities.shortlist.map(row => [row.reference, row.providers[0].verified, row.providers[0].reason]), [[SUMMARIZE, 'unverified', 'no-current-evidence']]);
  assert.equal(Object.hasOwn(first.peerCapabilities, 'delegationChoiceRequired'), false);
  ok(await f.call('init', { brief: f.brief, build_token_budget: 10000 }));
  const drafted = ok(await f.call('status'));
  assert.deepEqual([drafted.creationMode, drafted.peerCapabilities.order, Object.hasOwn(drafted.peerCapabilities, 'delegationChoiceRequired')], ['reviewed', 'consumed-then-words-shared-with-the-contract', false]);
  // The Contract is still the user's to approve: the shortlist asks nothing and approves nothing.
  assert.deepEqual([drafted.nextStep.owner, drafted.nextStep.reason], ['user', 'contract_decision']);
  assert.equal(f.state().contractApproval, undefined);
  // The user approves both documents; the model's research decision does not exist in this route, with or without a choice.
  const approve = async kind => { const pending = f.call('approve_' + kind, { expected_sha256: f.artifact(kind).sha256 }); await until(() => f.pending().length === 1); await f.answer(); ok(await pending); };
  await approve('contract');
  ok(await f.call('create_outcome'));
  ok(await f.call('prepare_product_trial', { expected_sha256: f.artifact('outcome').sha256, trial: f.trial }));
  await approve('outcome');
  for (const extra of [{}, { delegation_choice: 'implement-locally' }]) assert.equal((await f.call('research_decide', { answer: 'Build it in the agent.', ...extra })).error, 'factory_research_decision_unavailable');
  // The reviewed route scaffolds from its published research, as before, and records no choice.
  ok(await f.research());
  ok(await f.call('scaffold'));
  assert.deepEqual([f.state().phase, f.state().researchDecision, f.reviews.length], ['scaffolded', undefined, 2]);
  assert.equal(Object.hasOwn(ok(await f.call('status')), 'peerCapabilities'), false, 'the design is closed once the project is scaffolded');
  assert.deepEqual(listGrants({ root: f.root, stateRoot: f.stateRoot }), []);
});
