import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { fork, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import { prithaRootEnvironment } from '../scripts/lib/paths.mjs';
import { contractData } from '../scripts/agents-mother/contract.mjs';
import { generatedAgentFiles } from '../scripts/agents-mother/scaffold/index.mjs';
import { familyMemoryCli } from '../scripts/family-memory/cli.mjs';
import { familyMemoryDashboard } from '../scripts/family-memory/dashboard.mjs';
import { familySourceSha256, formatFamilyDecision, readFamilyDecision } from '../scripts/family-memory/child-client.mjs';
import { familyMemoryResponse } from '../scripts/family-memory/host.mjs';
import { issueFamilyConnection, revokeFamilyConnection } from '../scripts/family-memory/access.mjs';
import { readFamilySelection } from '../scripts/family-memory/policy.mjs';
import { dictionaryPath, digest, familyStorage } from '../scripts/family-memory/storage.mjs';
import { searchDefinitions } from '../scripts/family-memory/search.mjs';
import { scaffoldCapability } from '../scripts/agents-mother/scaffold/capabilities.mjs';
import { applyAgentRemoval, planAgentRemoval, restoreAgentRemoval } from '../scripts/agents-mother/agent-removal.mjs';

function instance(t) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'family-dictionary-')));
  const context = { root: path.join(tmp, 'root'), stateRoot: path.join(tmp, 'state'), agentParent: path.join(tmp, 'children') };
  for (const dir of Object.values(context)) fs.mkdirSync(dir);
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  return context;
}

function runScript(context, script, args = []) {
  return spawnSync(process.execPath, ['scripts/' + script + '.mjs', ...args], { encoding: 'utf8',
    env: { ...process.env, ...prithaRootEnvironment(context.root), PRITHA_STATE_ROOT: context.stateRoot, PRITHA_AGENT_PARENT: context.agentParent } });
}

function testAgent(context, name, mode, role, dictionary = 'metrics') {
  const project = path.join(context.agentParent, name);
  const brief = { identity: { name, slug: name }, goal: 'Maintain metric definitions', user: 'Test operator',
    successCriteria: ['Exchange a versioned definition'], coreFunctions: ['Read published definitions'],
    technical: { runtimeFamily: 'api', serviceMode: 'process', primaryInterface: 'api', secondaryInterfaces: 'none' },
    design: mode === 'off' ? {} : { familyMemoryMode: mode, familyDictionary: dictionary, familyRole: role } };
  const file = path.join(context.root, name + '.json');
  fs.writeFileSync(file, JSON.stringify(brief));
  const init = runScript(context, 'pritha', ['init', '--brief', file, '--no-input', '--contract-only', '--target-folder', project]);
  assert.equal(init.status, 0, init.stderr);
  const dir = path.join(context.stateRoot, 'agents', 'contracts');
  const contractFile = path.join(dir, fs.readdirSync(dir).find(item => item.includes('-' + name + '-agent-contract')));
  // The operator of the isolated fixture accepts the generated Contract.
  fs.writeFileSync(contractFile, fs.readFileSync(contractFile, 'utf8').replace('\nstatus: draft\n', '\nstatus: accepted\n'));
  const data = contractData(contractFile, { root: context.root });
  for (const file of generatedAgentFiles(data)) {
    const target = path.join(project, file.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, file.content);
  }
  return { id: data.agentId, project, contractFile };
}

function grant(context, agent) {
  const args = { _: ['grant'], agent: agent.id };
  const review = familyMemoryCli(context, args);
  return familyMemoryCli(context, { ...args, yes: true, 'contract-sha256': review.contractHash });
}

async function host(t, context) {
  const server = http.createServer(async (req, res) => {
    const request = new Request('http://' + req.headers.host + req.url, {
      method: 'POST', headers: req.headers, body: Readable.toWeb(req), duplex: 'half',
    });
    const response = await familyMemoryResponse(request, context);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(await response.text());
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  return server.address().port;
}

async function startAgent(t, context, agent, port, sourceFiles = {}) {
  const connection = issueFamilyConnection(context, agent.id, agent.project, port);
  const entry = path.join(agent.project, 'fixture-agent.mjs');
  fs.writeFileSync(entry, `import { readFile } from 'node:fs/promises';
import { familyMemory, findFamilyDecisions, readFamilyDecision } from './scripts/family-memory.mjs';
const sources = new Map(Object.entries(${JSON.stringify(sourceFiles)}));
async function readSource(id) {
  return sources.has(id) ? { id, bytes: await readFile(sources.get(id)) } : null;
}
process.on('message', async request => {
  try {
    if (request.fixture === 'readDecision') process.send(await readFamilyDecision(request.key, readSource));
    else if (request.fixture === 'findDecisions') process.send(await findFamilyDecisions(request.question, request.options));
    else process.send(await familyMemory(request));
  }
  catch (error) { process.send({ error: error.code, currentRevision: error.currentRevision }); }
});
process.send('ready');`);
  const child = fork(entry, [], { cwd: agent.project, env: connection, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  const exit = once(child, 'exit');
  async function stop() {
    if (child.connected) child.disconnect();
    await exit;
  }
  t.after(stop);
  await once(child, 'message');
  return { connection, stop, async call(input) {
    const reply = once(child, 'message');
    child.send(input);
    return (await reply)[0];
  } };
}

const key = 'metrics.active-client';
const propose = (baseRevision, definition, requestId) => ({ action: 'propose', key, baseRevision, definition, source: 'metrics-council.v1', requestId });
const publish = (proposal, requestId) => ({ action: 'publish', proposalId: proposal.proposalId, requestId });
const search = query => ({ action: 'search', query });

test('owner dashboard reads one dictionary and distinguishes proposals, withdrawals and effective access', async t => {
  const ctx = instance(t), port = await host(t, ctx);
  assert.deepEqual(familyMemoryDashboard(ctx), { dictionaries: [], dictionary: null, entries: [], proposals: [], access: [] });
  const curator = testAgent(ctx, 'editor', 'create', 'curator');
  const contributor = testAgent(ctx, 'writer', 'reuse', 'contributor');
  const reader = testAgent(ctx, 'reader', 'reuse', 'reader');
  const other = testAgent(ctx, 'other-editor', 'create', 'curator', 'finance');
  for (const agent of [curator, contributor, other]) grant(ctx, agent);
  const c = await startAgent(t, ctx, curator, port), w = await startAgent(t, ctx, contributor, port);
  const first = await w.call(propose(0, 'Published definition.', 'one'));
  await c.call(publish(first, 'two'));
  await w.call(propose(1, 'Proposed revision.', 'three'));
  const view = familyMemoryDashboard(ctx, 'metrics');
  assert.deepEqual(view.dictionaries, ['finance', 'metrics']);
  assert.deepEqual(view.entries.map(v => [v.key, v.status, v.revision, v.definition, v.source, v.author, v.recordedBy]),
    [[key, 'published', 1, 'Published definition.', 'metrics-council.v1', contributor.id, curator.id]]);
  assert.deepEqual(view.proposals.map(v => [v.key, v.definition, v.author, v.baseRevision]), [[key, 'Proposed revision.', contributor.id, 1]]);
  const rights = rows => Object.fromEntries(rows.map(row => [row.agent, [row.role, row.state]]));
  assert.deepEqual(rights(view.access), { [curator.id]: ['curator','active'], [contributor.id]: ['contributor','active'], [reader.id]: ['reader','awaiting grant'] });
  assert.deepEqual(familyMemoryDashboard(ctx, 'finance').entries, []);
  assert.doesNotMatch(JSON.stringify(view), /sk-pritha|tokenHashes|contractHash|projectPath|requestId/);
  assert.throws(() => familyMemoryDashboard(ctx, '../private'), { code: 'family_dictionary_missing' });
  await c.call({ action:'withdraw', key, baseRevision:1, requestId:'withdraw' });
  fs.appendFileSync(curator.contractFile, '\nChanged contract.\n');
  revokeFamilyConnection(ctx, contributor.id, true);
  const after = familyMemoryDashboard(ctx, 'metrics');
  assert.equal(after.entries[0].status, 'withdrawn');
  assert.equal(after.entries[0].definition, undefined);
  assert.deepEqual(rights(after.access)[curator.id], ['curator', 'stale']);
  assert.deepEqual(rights(after.access)[contributor.id], ['contributor', 'revoked']);
  const foreign = path.join(dictionaryPath(familyStorage(ctx), 'finance'), 'owner.json');
  const marker = JSON.parse(fs.readFileSync(foreign, 'utf8'));
  fs.writeFileSync(foreign, JSON.stringify({ ...marker, instanceKey: 'foreign' }));
  assert.deepEqual(familyMemoryDashboard(ctx).dictionaries, ['metrics']);
});

test('two generated agents create and reuse a metric dictionary, independently publish, find, revise and cite it', { timeout: 60000 }, async t => {
  const ctx = instance(t), port = await host(t, ctx);
  const analyst = testAgent(ctx, 'metric-analyst', 'create', 'curator');
  const reporter = testAgent(ctx, 'metric-reporter', 'reuse', 'curator');
  assert.deepEqual(familyMemoryCli(ctx, { _: ['list'] }).dictionaries, []);
  assert.throws(() => grant(ctx, reporter), { code: 'family_dictionary_missing' });
  assert.throws(() => issueFamilyConnection(ctx, analyst.id, analyst.project, port), { code: 'family_grant_required' });
  const command = ['family-memory', 'grant', '--agent', analyst.id];
  const review = runScript(ctx, 'pritha', command);
  assert.equal(review.status, 0, review.stderr);
  const approval = runScript(ctx, 'pritha', [...command, '--contract-sha256', JSON.parse(review.stdout).contractHash, '--yes']);
  assert.equal(approval.status, 0, approval.stderr);
  assert.deepEqual(JSON.parse(approval.stdout), { ...JSON.parse(review.stdout), granted: true });
  assert.equal(grant(ctx, reporter).mode, 'reuse');
  assert.deepEqual(familyMemoryCli(ctx, { _: ['list'] }).dictionaries, ['metrics']);
  const a = await startAgent(t, ctx, analyst, port), b = await startAgent(t, ctx, reporter, port);
  const first = propose(0, 'Активный клиент совершил покупку за последние 90 дней.', 'analyst-definition');
  const proposal = await a.call(first);
  assert.equal(proposal.status, 'proposed');
  assert.deepEqual(await b.call(search('активный клиент')), { matches: [] });
  assert.deepEqual(await a.call(first), proposal);
  assert.equal((await a.call({ ...first, definition: 'Different content' })).error, 'family_request_conflict');
  const v1 = await a.call(publish(proposal, 'publish-first'));
  assert.deepEqual(v1, { key, revision: 1, status: 'published' });
  assert.deepEqual(await a.call(publish(proposal, 'publish-first')), v1);
  await a.stop();
  const match = (await b.call(search('активный клиент'))).matches[0];
  assert.equal(match.author, analyst.id);
  assert.equal(match.definition, first.definition);
  assert.equal(match.revision, 1);
  assert.equal(match.dictionary, 'metrics');
  assert.equal(match.source, first.source);
  const update = await b.call(propose(1, 'Активный клиент совершил покупку за последние 60 дней.', 'reporter-definition'));
  assert.equal((await b.call(publish(update, 'publish-second'))).revision, 2);
  assert.equal((await b.call({ action: 'get', key, revision: 1 })).status, 'superseded');
  const restarted = await startAgent(t, ctx, analyst, port);
  const current = await restarted.call({ action: 'get', key });
  assert.equal(current.author, reporter.id);
  assert.equal(current.dictionary, 'metrics');
  assert.match(current.definition, /60/);
  t.diagnostic('v1: 90 days from analyst; reporter found the cited definition with analyst offline; v2: 60 days from reporter, read by restarted analyst.');

  const [left, right] = await Promise.all([
    restarted.call(propose(2, 'Покупка за 45 дней.', 'left')), b.call(propose(2, 'Покупка за 30 дней.', 'right')),
  ]);
  const race = await Promise.all([restarted.call(publish(left, 'publish-left')), b.call(publish(right, 'publish-right'))]);
  assert.equal(race.filter(row => row.revision === 3).length, 1);
  assert.equal(race.find(row => row.error === 'family_revision_conflict')?.currentRevision, 3);
  const pending = (await b.call({ action: 'proposals' })).proposals;
  assert.equal(pending.length, 1);
  assert.equal(pending[0].baseRevision, 2);
  assert.equal(pending[0].currentRevision, 3);
  const index = path.join(ctx.stateRoot, 'private', 'family-memory', 'dictionaries', 'metrics', 'index.sqlite');
  fs.rmSync(index);
  assert.equal((await b.call(search('покупка'))).matches[0].revision, 3);
  assert.deepEqual(familyMemoryCli(ctx, { _: ['rebuild'], dictionary: 'metrics' }), { indexed: 1 });
  assert.equal((await b.call({ action: 'withdraw', key, baseRevision: 3, requestId: 'withdraw-definition' })).revision, 4);
  assert.deepEqual(await restarted.call(search('покупка')), { matches: [] });
  assert.equal((await restarted.call({ action: 'get', key, revision: 1 })).status, 'withdrawn');
  revokeFamilyConnection(ctx, analyst.id, true);
  assert.equal((await restarted.call({ action: 'get', key })).error, 'family_access_denied');
  fs.appendFileSync(reporter.contractFile, '\nChanged Contract revision.\n');
  assert.equal((await b.call(search('покупка'))).error, 'family_access_denied');
});

test('a fresh reader discovers a decision and checks the published revision against its own source', { timeout: 60000 }, async t => {
  const ctx = instance(t), port = await host(t, ctx);
  const steward = testAgent(ctx, 'rule-steward', 'create', 'curator');
  const author = testAgent(ctx, 'rule-author', 'reuse', 'contributor');
  const reader = testAgent(ctx, 'rule-reader', 'reuse', 'reader');
  for (const agent of [steward, author, reader]) grant(ctx, agent);
  const c = await startAgent(t, ctx, steward, port);
  const w = await startAgent(t, ctx, author, port);
  const key = 'rules.ember', source = 'workshop-circulation';
  const file = path.join(ctx.root, 'workshop-policy.txt');
  const rule = days => `Возвратный ящик передают на склад не позднее ${days} дней после разгрузки.`;
  const reason = 'Мастерская возвращает тару к следующему обжигу керамики.';
  function proposal(baseRevision, days) {
    return { action: 'propose', key, baseRevision, source, definition: rule(days), reason,
      sourceSha256: familySourceSha256(fs.readFileSync(file)), requestId: 'draft-' + baseRevision };
  }
  fs.writeFileSync(file, rule(14));
  const first = proposal(0, 14);
  assert.equal((await w.call({ ...first, reason: 'See ' + author.project + '/memory' })).error, 'family_content_refused');
  assert.equal((await w.call({ ...first, sourceSha256: 'unknown' })).error, 'family_input_invalid');
  const draft = await w.call(first);
  assert.equal((await c.call({ action: 'proposals' })).proposals[0].reason, reason);
  const sibling = await w.call({ action: 'propose', key: 'rules.fern', baseRevision: 0,
    definition: 'Возвратный ящик фотографируют при отправке.', source: 'dispatch', requestId: 'dispatch' });
  await c.call(publish(sibling, 'dispatch-ok'));
  await c.call(publish(draft, 'first-ok'));

  const r = await startAgent(t, ctx, reader, port, { [source]: file });
  const query = 'Когда мастерская должна отдать тару для очередного обжига?';
  assert.deepEqual(await r.call(search(query)), { matches: [] });
  const candidates = (await r.call({ action: 'search', query, match: 'any' })).matches;
  assert.deepEqual(candidates.map(x => x.key), [key]);
  assert.equal((await r.call({ action: 'search', query: 'возвратный ящик', match: 'any' })).matches.length, 2);
  const locate = (question, clue) => r.call({ fixture: 'findDecisions', question, options: { query: 'возвратный ящик', clue } });
  assert.deepEqual((await locate(query, 'МАСТЕРСК')).matches.map(record => record.key), [key]);
  assert.equal((await locate('Как поступить с ящиком?', 'ящик')).matches.length, 2);
  assert.equal((await locate('Как поступить с ящиком?', 'мастерск')).matches.length, 2);
  const read = { fixture: 'readDecision', key: candidates[0].key };
  const v1 = await r.call(read);
  assert.equal(v1.definition, rule(14));
  assert.equal(v1.author, author.id);
  assert.equal(v1.recordedBy, steward.id);
  assert.ok(Number.isFinite(Date.parse(v1.recordedAt)));
  assert.equal(v1.reason, reason);
  assert.equal(v1.source, source);
  assert.equal(v1.previousRevision, null);
  assert.equal(v1.sourceCheck, 'matches');
  const card = formatFamilyDecision(v1);
  assert.ok(card.includes('metrics/' + key + '@1'));
  assert.ok(card.includes('Proposed by ' + author.id));
  assert.ok(card.includes('Published by ' + steward.id + ' at ' + v1.recordedAt));
  assert.ok(card.includes('same source bytes'));
  assert.equal((await r.call({ action: 'get', key })).sourceCheck, 'unchecked');
  assert.equal((await r.call({ fixture: 'readDecision', key: 'rules.fern' })).sourceCheck, 'unversioned');
  assert.equal((await r.call({ action: 'get', key, observedSource: source })).error, 'family_input_invalid');
  assert.equal((await r.call({ action: 'get', key, observedSource: 'dispatch', observedSha256: first.sourceSha256 })).sourceCheck, 'different-source');

  fs.unlinkSync(file);
  const unavailable = await r.call(read);
  assert.equal(unavailable.sourceCheck, 'unchecked');
  assert.ok(formatFamilyDecision(unavailable).includes('has not checked the source'));
  fs.writeFileSync(file, rule(14) + '\n');
  assert.equal((await r.call(read)).sourceCheck, 'changed');
  fs.writeFileSync(file, rule(7));
  const pending = await w.call(proposal(1, 7));
  const between = await r.call(read);
  assert.equal(between.definition, rule(14));
  assert.equal(between.status, 'published');
  assert.equal(between.sourceCheck, 'changed');
  assert.ok(formatFamilyDecision(between).includes('source bytes have changed'));
  await w.stop();
  const duringPublication = await readFamilyDecision(key, async id => {
    const bytes = fs.readFileSync(file);
    await c.call(publish(pending, 'second-ok'));
    return { id, bytes };
  }, r.connection);
  assert.equal(duringPublication.revision, 1);
  assert.equal(duringPublication.currentRevision, 2);
  assert.equal(duringPublication.status, 'superseded');
  assert.equal(formatFamilyDecision(duringPublication), 'metrics/' + key + '@1\nsuperseded\nCurrent revision 2');
  const v2 = await r.call(read);
  assert.equal(v2.definition, rule(7));
  assert.equal(v2.revision, 2);
  assert.equal(v2.previousRevision, 1);
  assert.equal(v2.sourceCheck, 'matches');

  await c.call({ action: 'withdraw', key, baseRevision: 2, requestId: 'withdraw' });
  assert.deepEqual(await r.call({ action: 'get', key, revision: 1, observedSource: source, observedSha256: first.sourceSha256 }),
    { dictionary: 'metrics', key, revision: 1, currentRevision: 3, status: 'withdrawn' });
  assert.deepEqual(await r.call({ action: 'search', query, match: 'any' }), { matches: [] });
});

test('a dictionary with a previous-release index upgrades even when its publications are unchanged', t => {
  const store = familyStorage(instance(t));
  const directory = dictionaryPath(store, 'metrics'), index = path.join(directory, 'index.sqlite');
  fs.mkdirSync(directory, { recursive: true });
  const record = { key: 'rules.legacy', revision: 1, definition: 'Hold the crate for collection.' };
  const oldFingerprint = digest(JSON.stringify([[record.key, record.revision, record.definition]]));
  const legacy = spawnSync('sqlite3', ['-batch', '-bail', '-init', os.devNull, index], { encoding: 'utf8',
    input: `CREATE VIRTUAL TABLE facts USING fts5(key, definition);
      INSERT INTO facts VALUES ('rules.legacy', 'Hold the crate for collection.');
      CREATE TABLE meta (fingerprint TEXT NOT NULL);
      INSERT INTO meta VALUES ('${oldFingerprint}');` });
  assert.equal(legacy.status, 0, legacy.stderr);
  assert.deepEqual(searchDefinitions(store, directory, [record], 'crate'), [record]);
  const schema = spawnSync('sqlite3', ['-readonly', '-init', os.devNull, index, "SELECT name FROM pragma_table_info('facts') WHERE name = 'reason';"], { encoding: 'utf8' });
  assert.equal(schema.status, 0, schema.stderr);
  assert.equal(schema.stdout.trim(), 'reason');
});

test('legacy scaffolds stay independent and malformed selections are refused', t => {
  const ctx = instance(t), agent = testAgent(ctx, 'independent', 'off');
  assert.equal(fs.existsSync(path.join(agent.project, 'scripts', 'family-memory.mjs')), false);
  assert.equal(fs.existsSync(path.join(ctx.stateRoot, 'private', 'family-memory')), false);
  assert.throws(() => grant(ctx, agent), { code: 'family_contract_required' });
  assert.throws(() => readFamilySelection('## Shared family memory\n- Dictionary decision: reuse\n'), { code: 'family_selection_invalid' });
  assert.equal(readFamilySelection('## Shared family memory\n\n- Dictionary decision: off\n'), null);
  assert.equal(scaffoldCapability({ familyMemory: { role: 'reader' }, serviceMode: 'none' }).reason, 'family-memory-managed-start-required');
  assert.equal(scaffoldCapability({ familyMemory: { role: 'reader' }, serviceMode: 'process', cliEntrypoint: 'scripts/family-memory.mjs' }).reason, 'api-cli-entrypoint-invalid');
  assert.equal(familyStorage({ root: ctx.root, stateRoot: ctx.root }).directory, path.join(ctx.root, '.private', 'family-memory'));
});

test('removing and restoring a child preserves its published definition and revokes its old connection', async t => {
  const ctx = instance(t), port = await host(t, ctx);
  const author = testAgent(ctx, 'metric-owner', 'create', 'curator');
  const reader = testAgent(ctx, 'metric-reader', 'reuse', 'reader');
  fs.mkdirSync(path.join(author.project, 'delivery'), { recursive: true });
  fs.writeFileSync(path.join(author.project, 'delivery', 'outcome-lineage.json'), JSON.stringify({ schema: 'pritha-child-outcome-lineage-v1' }));
  const beforeGrant = planAgentRemoval(author.id, ctx);
  grant(ctx, author); grant(ctx, reader);
  assert.throws(() => applyAgentRemoval(author.id, { planHash: beforeGrant.planHash, confirmation: beforeGrant.confirmationPhrase }, ctx), { code: 'plan_changed' });
  const a = await startAgent(t, ctx, author, port), r = await startAgent(t, ctx, reader, port);
  await a.call(publish(await a.call(propose(0, 'A retained customer.', 'new')), 'accept'));
  await a.stop();
  const plan = planAgentRemoval(author.id, ctx);
  assert.equal(plan.familyGrantToRevoke, author.id);
  const removed = applyAgentRemoval(author.id, { planHash: plan.planHash, confirmation: plan.confirmationPhrase }, ctx);
  assert.equal((await r.call(search('retained'))).matches[0].author, author.id);
  restoreAgentRemoval(removed.archive, ctx);
  assert.throws(() => issueFamilyConnection(ctx, author.id, author.project, port), { code: 'family_grant_required' });
  grant(ctx, author);
  const stale = await fetch(a.connection.PRITHA_FAMILY_MEMORY_URL, { method: 'POST',
    headers: { authorization: 'Bearer ' + a.connection.PRITHA_FAMILY_MEMORY_TOKEN }, body: JSON.stringify(search('retained')) });
  assert.equal(stale.status, 403);
  assert.equal((await (await startAgent(t, ctx, author, port)).call({ action: 'get', key })).revision, 1);
});

test('grants isolate roles, dictionaries, personal memory and instances, including direct IDs', { timeout: 60000 }, async t => {
  const ctx = instance(t), foreign = instance(t), port = await host(t, ctx);
  const curator = testAgent(ctx, 'steward', 'create', 'curator');
  const contributor = testAgent(ctx, 'contributor', 'reuse', 'contributor');
  const reader = testAgent(ctx, 'reader', 'reuse', 'reader');
  const outsider = testAgent(ctx, 'other-team', 'create', 'curator', 'finance');
  const collision = testAgent(ctx, 'new-owner', 'create', 'curator');
  for (const agent of [curator, contributor, reader, outsider]) grant(ctx, agent);
  assert.throws(() => grant(ctx, collision), { code: 'family_dictionary_exists' });
  assert.throws(() => familyMemoryCli(ctx, { _: ['grant'], agent: reader.id, yes: true, 'contract-sha256': '0'.repeat(64) }), { code: 'family_contract_changed' });
  const c = await startAgent(t, ctx, curator, port), writer = await startAgent(t, ctx, contributor, port);
  const r = await startAgent(t, ctx, reader, port), other = await startAgent(t, ctx, outsider, port);
  const duplicate = issueFamilyConnection(ctx, reader.id, reader.project, port);
  revokeFamilyConnection(ctx, reader.id, false, duplicate.PRITHA_FAMILY_MEMORY_TOKEN);
  assert.deepEqual(await r.call(search('retained')), { matches: [] }, 'A failed duplicate Start preserves the running process connection');
  for (const [location, marker] of [[path.join(reader.project, 'memory'), 'personalwork'],
    [path.join(ctx.root, '04_standards'), 'platformknowledge'], [path.join(ctx.stateRoot, 'agents', 'reports'), 'factoryreport']]) {
    fs.mkdirSync(location, { recursive: true }); fs.writeFileSync(path.join(location, 'private-test.md'), marker);
    assert.deepEqual(await r.call(search(marker)), { matches: [] });
  }
  const input = propose(0, 'Monthly retained customers (familyonlymetric).', 'definition');
  const candidate = await writer.call(input);
  assert.equal((await writer.call(publish(candidate, 'no-publish'))).error, 'family_access_denied');
  assert.equal((await r.call(input)).error, 'family_access_denied');
  assert.equal((await r.call({ action: 'proposals' })).error, 'family_access_denied');
  const otherProposal = await c.call({ ...input, requestId: 'steward-draft' });
  assert.deepEqual((await writer.call({ action: 'proposals' })).proposals.map(p => p.proposalId), [candidate.proposalId]);
  assert.equal((await c.call({ action: 'proposals' })).proposals.length, 2);
  assert.equal((await other.call(publish(otherProposal, 'wrong-dictionary'))).error, 'family_proposal_missing');
  assert.equal((await c.call(publish(candidate, 'accept'))).status, 'published');
  assert.equal((await r.call(search('retained'))).matches.length, 1);
  fs.mkdirSync(path.join(ctx.root, '.memory'), { recursive: true });
  fs.copyFileSync(new URL('../.memory/schema.sql', import.meta.url), path.join(ctx.root, '.memory', 'schema.sql'));
  const rebuilt = runScript(ctx, 'rebuild-memory');
  assert.equal(rebuilt.status, 0, rebuilt.stderr);
  for (const [marker, indexed] of [['platformknowledge', true], ['factoryreport', true], ['familyonlymetric', false], ['personalwork', false]]) {
    const result = runScript(ctx, 'query-memory', ['search', marker]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.includes(marker), indexed, 'Platform FTS membership for ' + marker);
  }
  assert.deepEqual(await other.call(search('retained')), { matches: [] });
  assert.equal((await other.call({ action: 'get', key, revision: 1 })).error, 'family_not_found');
  assert.equal((await other.call({ action: 'get', key, dictionary: 'metrics' })).error, 'family_input_invalid');
  assert.equal((await c.call({ action: ['get'], key })).error, 'family_input_invalid');
  assert.equal((await c.call(propose(1, 'Token ' + r.connection.PRITHA_FAMILY_MEMORY_TOKEN, 'unsafe'))).error, 'family_content_refused');
  assert.equal((await c.call(propose(1, 'See ' + reader.project + '/memory', 'private-path'))).error, 'family_content_refused');
  const expired = await c.call({ ...propose(1, 'Inactive definition.', 'expiring'), reviewBy: '2000-01-01' });
  await c.call(publish(expired, 'expire'));
  assert.equal((await r.call({ action: 'get', key })).status, 'expired');
  assert.deepEqual(await r.call(search('definition')), { matches: [] });
  const headers = { host: '127.0.0.1:' + port, authorization: 'Bearer ' + r.connection.PRITHA_FAMILY_MEMORY_TOKEN };
  const request = extra => new Request(r.connection.PRITHA_FAMILY_MEMORY_URL, {
    method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(search('retained')),
  });
  assert.equal((await familyMemoryResponse(request({}), foreign)).status, 403);
  assert.equal(fs.existsSync(path.join(foreign.stateRoot, 'private')), false);
  assert.equal((await familyMemoryResponse(request({ 'x-forwarded-host': 'proxy.example' }), ctx)).status, 403);
  assert.equal((await familyMemoryResponse(request({ authorization: '' }), ctx)).status, 403);
  const ownerFile = path.join(familyStorage(ctx).directory, 'dictionaries', 'metrics', 'owner.json');
  const owner = JSON.parse(fs.readFileSync(ownerFile));
  fs.writeFileSync(ownerFile, JSON.stringify({ ...owner, id: '00000000-0000-4000-8000-000000000000' }));
  assert.equal((await r.call(search('retained'))).error, 'family_access_denied', 'A replacement with the same dictionary name requires a new grant');
  assert.throws(() => issueFamilyConnection(ctx, reader.id, reader.project, port), { code: 'family_grant_required' });
});
