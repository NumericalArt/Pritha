import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { communicationFixture, communicationLines, SPECIALIST } from './helpers/agent-communication-fixture.mjs';
import { readEnrollments } from '../scripts/agent-communication/directory.mjs';
import { hostSwitch, listGrants } from '../scripts/agent-communication/policy.mjs';
import { confirmRecommendation, ownerRecommendations } from '../scripts/agent-communication/owner-recommendations.mjs';
import { factoryConnectionDesign } from '../scripts/agent-communication/registration-suggestions.mjs';

const provides = 'text.summarize-bullets';
const statement = communicationLines({ mode: 'provider', provides }).join('\n');
const verified = () => ({ verification: { status: 'verified', head: 'a'.repeat(40) }, run: { updatedAt: '2026-11-16T08:00:00Z' } });
const select = ({ kind, agent, caller, reviewLock }) => ({ kind, agent, caller, lock: reviewLock });

test('the owner reviews a protected function and both directions of a compatible connection, each gated by the current plan', async t => {
  const f = communicationFixture(t);
  const scope = { ...f.options, readiness: verified, observeRuntime: () => ({ state: 'unavailable' }) };
  const provider = f.agents.specialist, caller = f.agents.caller;
  fs.appendFileSync(provider.contractPath, '\n' + statement + '\n');
  const [registration] = await ownerRecommendations(scope, caller.agentId);
  assert.equal(registration.kind, 'register');
  assert.equal(registration.agent, provider.agentId);
  assert.deepEqual(registration.callers, [{ agent: caller.agentId, name: caller.name }]);
  assert.equal(registration.declaration.input_schema.properties.bullets.type, 'integer');
  assert.deepEqual(registration.declaration.example.input, SPECIALIST.checks[0].input_json);
  assert.equal(registration.reviewLock, (await ownerRecommendations(scope, provider.agentId))[0].reviewLock);
  assert.equal(readEnrollments(scope).records.length, 0);
  assert.deepEqual(await ownerRecommendations(scope, 'unrelated-agent'), []);

  fs.appendFileSync(provider.contractPath, '\nReviewed product notes changed.\n');
  await assert.rejects(confirmRecommendation(scope, select(registration)), { code: 'recommendation_changed' });
  assert.equal(readEnrollments(scope).records.length, 0);
  const [updated] = await ownerRecommendations(scope);
  const applications = await Promise.allSettled([1, 2].map(() => confirmRecommendation(scope, select(updated))));
  assert.equal(applications.filter(r => r.status === 'fulfilled' && r.value.applied).length, 1);
  assert.equal(readEnrollments(scope).records[0].reviewed_by, 'user');
  assert.deepEqual(listGrants(scope), []);

  const [match] = await ownerRecommendations(scope, caller.agentId);
  assert.deepEqual(await ownerRecommendations(scope, provider.agentId), [match]);
  assert.deepEqual([match.kind, match.caller, match.agent, match.reference], ['connect', caller.agentId, provider.agentId, provides + '@1']);
  assert.deepEqual(match.terms.data_categories, ['explicit-task-inputs']);
  assert.equal(match.terms.valid_for_ms, 86400000);
  fs.appendFileSync(caller.contractPath, '\nCaller contract revised.\n');
  await assert.rejects(confirmRecommendation(scope, select(match)), { code: 'recommendation_changed' });
  assert.deepEqual(listGrants(scope), []);
  const [fresh] = await ownerRecommendations(scope);
  const applied = await Promise.allSettled([1, 2].map(() => confirmRecommendation(scope, select(fresh))));
  assert.equal(applied.filter(r => r.status === 'fulfilled' && r.value.applied).length, 1);
  assert.deepEqual(listGrants(scope).map(g => g.issued_by), ['user']);
  assert.deepEqual(await ownerRecommendations(scope), []);
  assert.equal(hostSwitch(scope).state, 'never_enabled');
});

test('factory recommendations expose only verified, confirmable functions and omit example data', async t => {
  const f = communicationFixture(t);
  fs.appendFileSync(f.agents.specialist.contractPath, '\n' + statement + '\n');
  const make = (name, override) => f.addAgent(name, { ...SPECIALIST, agentId: name, name, folder: name, ...override });
  make('unverified', {});
  make('multi-route', { checks: [...SPECIALIST.checks, { ...SPECIALIST.checks[0], path: '/another' }] });
  make('private-example', { checks: [{ ...SPECIALIST.checks[0], input_json: { password: 'synthetic-example' } }] });
  const reader = agent => agent.agentId === 'unverified' ? { verification: { status: 'stale' } } : verified();
  const view = await factoryConnectionDesign({ root: f.root, stateRoot: f.stateRoot, parent: f.agentParent },
    { primaryMission: 'Summarize text', coreFunctions: [] }, null, { readiness: reader });
  assert.deepEqual(view.registrationCandidates.map(c => [c.agent, c.reference]), [[SPECIALIST.agentId, provides + '@1']]);
  assert.deepEqual(view.requestedBy, [{ agent: f.agents.caller.agentId, reference: provides + '@1' }]);
  assert.doesNotMatch(JSON.stringify(view), /Alpha beta|synthetic-example|input_schema/);
  assert.deepEqual((await ownerRecommendations({ ...f.options, readiness: reader })).map(o => o.agent), [SPECIALIST.agentId]);
});

test('a second provider can only join a reference with the enrolled interface and its protected example', async t => {
  const f = communicationFixture(t);
  const scope = { ...f.options, readiness: verified };
  fs.appendFileSync(f.agents.specialist.contractPath, '\n' + statement + '\n');
  const [first] = await ownerRecommendations(scope);
  await confirmRecommendation(scope, select(first));
  const add = (name, checks) => f.addAgent(name, { ...SPECIALIST, name, agentId: name, folder: name, checks,
    contractLines: communicationLines({ mode: 'provider', provides }) });
  add('matching-specialist', SPECIALIST.checks);
  add('different-product', [{ path: SPECIALIST.route, input_json: {bytes: 4}, expected_json: {size: 4} }]);
  const next = (await ownerRecommendations(scope)).filter(offer => offer.kind === 'register');
  assert.deepEqual(next.map(offer => offer.agent), ['matching-specialist']);
  assert.deepEqual(next[0].declaration, { ...first.declaration, agent_id: 'matching-specialist' });
});

test('simultaneous registrations with different interfaces cannot make one reference ambiguous', async t => {
  const f = communicationFixture(t);
  const scope = { ...f.options, readiness: verified };
  fs.appendFileSync(f.agents.specialist.contractPath, '\n' + statement + '\n');
  f.addAgent('another-specialist', { ...SPECIALIST, agentId: 'another-specialist', name: 'Another Specialist',
    folder: 'another-specialist', checks: [{ path: SPECIALIST.route, input_json: {bytes: 4}, expected_json: {size: 4} }],
    contractLines: communicationLines({ mode: 'provider', provides }) });
  const offers = await ownerRecommendations(scope);
  assert.equal(offers.length, 2);
  const results = await Promise.allSettled(offers.map(offer => confirmRecommendation(scope, select(offer))));
  assert.equal(results.filter(result => result.status === 'fulfilled' && result.value.applied).length, 1);
  assert.equal(readEnrollments(scope).records.length, 1);
});
