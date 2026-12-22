import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { openAcpClient, readAcpTurn } from '../scripts/lib/acp/client.mjs';
import { Transcript } from '../scripts/lib/acp/protocol.mjs';
import { ExecutionCoordinator } from '../scripts/lib/execution-coordinator.mjs';
import { ProviderApprovalBroker, answerProviderRequest, pendingProviderRequests } from '../scripts/lib/provider-approvals.mjs';
import { listenProviderToolServer } from '../scripts/lib/provider-tool-server.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const peer = fileURLToPath(new URL('./fixtures/task-chat-handoff/acp-agent.mjs', import.meta.url));
const mac = {skip: process.platform !== 'darwin' && 'The provider sandbox requires macOS'};
const request = (turnId, text) => ({turnId, text, phase: 'worktree-test'});

function describeCheck(tool) {
  if (tool.title !== 'Check API response' || tool.kind !== 'execute' ||
      JSON.stringify(tool.rawInput) !== JSON.stringify({command: 'node', args: ['check.mjs']})) return null;
  return {kind: 'command_approval', presentation: {command: 'node', args: ['check.mjs']},
    reason: 'Run the API format check in this worktree.'};
}

function fixture(t, capabilities = {load: true, resume: true}) {
  const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'pritha-acp-test-')));
  const cwd = path.join(parent, 'worktree'), stateRoot = path.join(parent, 'state');
  mkdirSync(cwd);
  const clients = [];
  t.after(async () => {
    try { for (const client of clients) await client.close(); }
    finally { rmSync(parent, {recursive: true, force: true}); }
  });
  const configure = config => writeFileSync(path.join(cwd, 'agent.json'), JSON.stringify(config));
  configure(capabilities);
  writeFileSync(path.join(cwd, 'response.json'), '{"format":"json"}');
  writeFileSync(path.join(cwd, 'check.mjs'), [
    "import { appendFileSync, readFileSync } from 'node:fs';",
    "import { homedir } from 'node:os';",
    "import path from 'node:path';",
    "if (JSON.parse(readFileSync('response.json')).format !== 'json') process.exit(1);",
    "appendFileSync(path.join(homedir(), 'runs.txt'), 'ran\\n');",
    "process.stdout.write('API response verified.');"
  ].join('\n'));
  const profile = {id: 'fixture', revision: '1', accountId: 'account-a',
    command: process.execPath, args: [peer], readOnlyRoots: [peer], describeNativeTool: describeCheck};
  const homes = () => {
    const dir = path.join(stateRoot, 'private', 'task-chat-acp', 'homes');
    return readdirSync(dir).map(entry => path.join(dir, entry));
  };
  return {
    configure, profile, cwd, stateRoot, homes,
    trace: () => homes().flatMap(home => {
      const file = path.join(home, 'trace.ndjson');
      return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
    }),
    runs: () => homes().reduce((n, home) => {
      const file = path.join(home, 'runs.txt');
      return n + (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').length : 0);
    }, 0),
    open: async overrides => {
      const client = await openAcpClient({root, stateRoot, cwd, chatId: 'task-chat-one', segmentId: 'segment-one',
        profile, modelId: 'fixture-exact', ...overrides});
      clients.push(client);
      return client;
    }
  };
}

test('replay cursor is independent of chunk sizes, turn boundaries and split Unicode', () => {
  const text = 'x'.repeat(1023) + '🪷' + 'y'.repeat(2000);
  const first = new Transcript();
  first.append('user', text);
  first.tool('check');
  first.append('assistant', 'done');
  const chunks = new Transcript();
  chunks.append('user', text.slice(0, 1024));
  const resumed = new Transcript(chunks.cursor());
  resumed.append('user', text.slice(1024));
  resumed.tool('check');
  resumed.append('assistant', 'do');
  resumed.append('assistant', 'ne');
  assert.deepEqual(resumed.cursor(), first.cursor());
});

test('same Task Chat segment resumes its native session, confirms its model and reuses a completed receipt', mac, async t => {
  const f = fixture(t);
  const priorEnv = process.env.ACP_FIXTURE_SENTINEL;
  process.env.ACP_FIXTURE_SENTINEL = 'fixture-marker';
  t.after(() => {
    if (priorEnv === undefined) delete process.env.ACP_FIXTURE_SENTINEL;
    else process.env.ACP_FIXTURE_SENTINEL = priorEnv;
  });
  const lookup = {root, stateRoot: f.stateRoot, chatId: 'task-chat-one', segmentId: 'segment-one', turnId: 'turn-1'};
  assert.equal(readAcpTurn(lookup), null);
  assert.equal(existsSync(f.stateRoot), false);
  const first = await f.open();
  assert.equal(first.restoration, 'new');
  const result = await first.prompt(request('turn-1', 'API contract'));
  assert.equal(result.text, 'Answer ✓ API contract');
  await assert.rejects(f.open(), {code: 'acp_session_busy'});
  await first.close();
  assert.equal(readAcpTurn(lookup).result.text, 'Answer ✓ API contract');
  const updates = [];
  const second = await f.open({onUpdate: item => updates.push(item)});
  assert.equal(second.restoration, 'resume');
  assert.equal(second.sessionId, first.sessionId);
  assert.deepEqual(updates, []);
  assert.deepEqual(await second.prompt(request('turn-1', 'API contract')), {...result, replayed: true});
  await assert.rejects(second.prompt(request('turn-1', 'changed')), {code: 'idempotency_conflict'});
  await second.prompt(request('turn-2', 'continue'));
  assert.equal(updates.map(item => item.text).join(''), 'Answer ✓ continue');
  assert.deepEqual(f.trace().filter(row => row.method === 'session/prompt').map(row => row.text), ['API contract', 'continue']);
  assert.equal(f.trace().filter(row => row.method === 'session/set_config_option').length, 1);
  assert.ok(f.trace().some(row => row.privateEnvAbsent && Object.keys(row.clientCapabilities).length === 0));
});

test('load compares the full ordered history privately, suppresses replays and refuses replayed permissions', mac, async t => {
  const f = fixture(t, {load: true, askDuringLoad: true});
  const first = await f.open({approve: async () => ({decision: 'accept'})});
  await first.prompt(request('a', 'same'));
  await first.prompt(request('b', 'tool:check'));
  await first.prompt(request('c', 'same'));
  await first.close();
  const updates = [];
  const loaded = await f.open({onUpdate: item => updates.push(item), approve: () => assert.fail('historical approval')});
  assert.equal(loaded.restoration, 'load');
  assert.equal(loaded.sessionId, first.sessionId);
  assert.deepEqual(updates, []);
  assert.equal(f.trace().find(row => row.replayPermission).replayPermission.outcome, 'cancelled');
  assert.equal(f.runs(), 1);
  await loaded.prompt(request('d', 'new'));
  assert.equal(updates.map(item => item.text).join(''), 'Answer ✓ new');
  await loaded.close();
  f.configure({load: true, corrupt: true});
  await assert.rejects(f.open(), {code: 'acp_history_mismatch'});
  f.configure({load: true, changedTool: true});
  await assert.rejects(f.open(), {code: 'acp_history_mismatch'});
  assert.equal(f.trace().filter(row => row.method === 'session/prompt').length, 4);
  assert.equal(f.runs(), 1);
});

test('missing restore capability, a missing session and unexpected resume replay preserve the saved session', mac, async t => {
  const f = fixture(t);
  const saved = await f.open();
  await saved.prompt(request('a', 'original'));
  await saved.close();
  for (const [config, code] of [[{}, 'acp_handoff_required'], [{resume: true, lost: true}, 'acp_handoff_required'],
    [{resume: true, unexpectedReplay: true}, 'acp_unexpected_history']]) {
    f.configure(config);
    await assert.rejects(f.open(), error => {
      assert.equal(error.code, code);
      if (code === 'acp_handoff_required') assert.equal(error.choices.length, 2);
      return true;
    });
  }
  f.configure({resume: true});
  assert.equal((await f.open()).sessionId, saved.sessionId);
  assert.equal(f.trace().filter(row => row.method === 'session/new').length, 1);
  assert.equal(f.trace().filter(row => row.method === 'session/prompt').length, 1);
});

test('builtin eligibility precedes a scoped one-time decision, including stripped permission requests', mac, async t => {
  const f = fixture(t);
  const asks = [];
  const client = await f.open({approve: async question => { asks.push(question); return {decision: 'accept'}; }});
  assert.equal((await client.prompt(request('turn', 'tool:duplicate'))).text, 'API response verified.');
  const scope = asks[0].presentation.acp;
  assert.deepEqual(scope, {chatId: 'task-chat-one', segmentId: 'segment-one', profileId: 'fixture',
    accountId: 'account-a', modelId: 'fixture-exact', sessionId: client.sessionId, turnId: 'turn',
    phase: 'worktree-test', toolCallId: scope.toolCallId});
  assert.match(asks[0].operationId, /^[0-9a-f]{64}$/);
  assert.equal(f.trace().find(row => row.second).second.optionId, 'no');
  for (const name of ['changed-input', 'persistent-only', 'wrong-session'])
    assert.equal((await client.prompt(request(name, 'tool:' + name))).text, 'No command executed');
  assert.equal((await client.prompt(request('fs', 'client-fs'))).text, 'client method -32601');
  assert.equal(asks.length, 1);
  assert.equal(f.runs(), 1);
  const unrecognized = await f.open({segmentId: 'another-segment', profile: {...f.profile, describeNativeTool: () => null},
    approve: () => assert.fail('unrecognized builtin')});
  assert.equal((await unrecognized.prompt(request('turn', 'tool:check'))).text, 'No command executed');
  assert.equal(f.runs(), 1);
});

test('disconnection after a successful command fences both the old and a new turn across process restarts', mac, async t => {
  const f = fixture(t);
  let op;
  const client = await f.open({approve: async q => { op = q.operationId; return {decision: 'accept'}; }});
  await assert.rejects(client.prompt(request('turn-command', 'tool:disconnect')), error => {
    assert.equal(error.code, 'acp_reconciliation_required');
    assert.deepEqual(error.operationIds, [op]);
    assert.equal(error.turnId, 'turn-command');
    return true;
  });
  await client.close();
  const evidence = readAcpTurn({root, stateRoot: f.stateRoot, chatId: 'task-chat-one', segmentId: 'segment-one', turnId: 'turn-command'});
  assert.deepEqual(evidence, {state: 'awaiting_receipt', turnId: 'turn-command', sessionId: client.sessionId,
    phase: 'worktree-test', processTreeExited: true, approvalOperationIds: [op]});
  await assert.rejects(f.open(), {code: 'acp_reconciliation_required', turnId: 'turn-command'});
  await assert.rejects(f.open(), {code: 'acp_reconciliation_required', turnId: 'turn-command'});
  await assert.rejects(client.prompt(request('new-turn', 'tool:disconnect')));
  assert.equal(f.runs(), 1);
  assert.equal(f.trace().filter(row => row.method === 'session/prompt').length, 1);
  assert.equal(f.trace().filter(row => row.method === 'initialize').length, 1);
});

test('cancellation answers an outstanding approval even if its handler returns late', mac, async t => {
  const f = fixture(t);
  let started, accept;
  const waiting = new Promise(resolve => { started = resolve; });
  const client = await f.open({approve: () => { started(); return new Promise(resolve => { accept = resolve; }); }});
  const turn = client.prompt(request('cancel-turn', 'tool:check'));
  await waiting;
  assert.equal(client.cancel(), true);
  assert.equal((await turn).stopReason, 'cancelled');
  accept({decision: 'accept'});
  assert.equal(f.trace().find(row => row.permission).permission.outcome, 'cancelled');
  assert.equal(f.runs(), 0);
  assert.equal((await client.prompt(request('cancel-turn', 'tool:check'))).replayed, true);
});

test('turn deadlines request cancellation, and an unconfirmed cancel remains fenced', mac, async t => {
  const f = fixture(t);
  const client = await f.open({turnTimeoutMs: 120, cancelGraceMs: 300});
  assert.equal((await client.prompt(request('deadline', 'wait'))).stopReason, 'cancelled');
  const signal = AbortSignal.abort();
  await assert.rejects(client.prompt({...request('pre', 'unsubmitted'), signal}), {code: 'acp_cancelled_before_send'});
  await assert.rejects(client.prompt(request('ignored', 'wait-ignore')),
    {code: 'acp_reconciliation_required', reason: 'acp_cancel_unconfirmed'});
  await client.close();
  await assert.rejects(f.open(), {code: 'acp_reconciliation_required', turnId: 'ignored'});
  assert.deepEqual(f.trace().filter(row => row.method === 'session/prompt').map(row => row.text), ['wait', 'wait-ignore']);
});

test('unknown, malformed and oversized updates or model drift stop an in-flight turn without repetition', mac, async t => {
  const f = fixture(t);
  for (const [input, reason] of [['unknown', 'acp_unknown_update'], ['malformed', 'acp_invalid_frame'],
    ['oversized', 'acp_frame_too_large'], ['model-drift', 'acp_model_changed']]) {
    const client = await f.open({segmentId: input});
    await assert.rejects(client.prompt(request('one', input)), {code: 'acp_reconciliation_required', reason});
    await client.close();
    await assert.rejects(f.open({segmentId: input}), {code: 'acp_reconciliation_required'});
  }
});

test('an existing segment pins profile, account, model and worktree; other segments remain independent', mac, async t => {
  const f = fixture(t);
  const first = await f.open();
  const other = await f.open({profile: {...f.profile, id: 'second-profile', accountId: 'account-b'}, segmentId: 'other'});
  assert.notEqual(first.sessionId, other.sessionId);
  await first.close();
  for (const override of [{profile: {...f.profile, id: 'second-profile'}}, {profile: {...f.profile, accountId: 'account-b'}},
    {modelId: 'fixture-default'}, {profile: {...f.profile, revision: '2'}}])
    await assert.rejects(f.open(override), {code: 'acp_segment_identity_changed'});
  assert.equal((await other.prompt(request('x', 'still available'))).stopReason, 'end_turn');
  const mapped = {segmentId: 'mapped', modelId: 'canonical-model', profile: {...f.profile, acpModelValue: 'fixture-exact'}};
  const pinned = await f.open(mapped);
  assert.equal((await pinned.prompt(request('mapped', 'exact option'))).stopReason, 'end_turn');
  await pinned.close();
  await assert.rejects(f.open({...mapped, profile: {...mapped.profile, acpModelValue: 'fixture-default'}}),
    {code: 'acp_segment_identity_changed'});
});

test('setup rejects unavailable models, unsupported protocols and unadvertised HTTP MCP before any prompt', mac, async t => {
  const f = fixture(t);
  await assert.rejects(f.open({modelId: 'unlisted'}), {code: 'acp_model_unavailable'});
  f.configure({ignoreModel: true});
  await assert.rejects(f.open({segmentId: 'ignored'}), {code: 'acp_model_unconfirmed'});
  f.configure({version: 2});
  await assert.rejects(f.open({segmentId: 'version'}), {code: 'acp_version_unsupported'});
  f.configure({});
  await assert.rejects(f.open({segmentId: 'mcp', mcpServers: [{name: 'host-tools', type: 'http', url: 'http://127.0.0.1:32123/tools'}]}),
    {code: 'acp_http_mcp_unavailable'});
  await assert.rejects(f.open({segmentId: 'remote', mcpServers: [{name: 'host-tools', type: 'http', url: 'https://example.com/tools'}]}),
    {code: 'acp_mcp_invalid'});
  f.configure({handshake: 'silent'});
  await assert.rejects(f.open({segmentId: 'silent', setupTimeoutMs: 700}), {code: 'acp_timeout'});
  assert.equal(f.trace().filter(row => row.method === 'session/prompt').length, 0);
});

test('a Task Chat approval card can decline one exact native operation', mac, async t => {
  const f = fixture(t);
  const chatId = 'task-chat-one', turnId = 'turn-broker';
  const db = new ExecutionCoordinator({stateRoot: f.stateRoot});
  const lease = db.claim(['fixture-broker-turn'], 'fixture-broker-owner', {kind: 'turn'});
  let broker, shown;
  const card = new Promise(resolve => { shown = resolve; });
  try {
    const client = await f.open({approve: (question, signal) => {
      broker = new ProviderApprovalBroker({coordinator: db, chatId, turnId, lease, signal, emit() {
        const [pending] = pendingProviderRequests(db, chatId);
        if (pending) shown(pending);
      }});
      return broker.ask(question);
    }});
    const result = client.prompt(request(turnId, 'tool:check'));
    const row = await card;
    assert.equal(row.presentation.acp.profileId, 'fixture');
    assert.equal(row.presentation.acp.phase, 'worktree-test');
    const input = {requestId: row.requestId, revision: row.presentation.revision, clientMessageId: 'answer-approval-1', decision: 'decline'};
    assert.equal((await answerProviderRequest(db, chatId, input)).submitted, true);
    assert.equal((await result).text, 'No command executed');
    assert.equal((await answerProviderRequest(db, chatId, input)).replayed, true);
    assert.equal(f.runs(), 0);
  } finally { broker?.close(); lease.release(); db.close(); }
});

test('the sandboxed ACP agent uses the authenticated host MCP endpoint and reconnects with a fresh token', mac, async t => {
  const f = fixture(t, {resume: true, http: true});
  let calls = 0;
  let previous;
  for (const turn of ['first', 'second']) {
    const server = await listenProviderToolServer({hostTools: {
      definitions: [{name: 'read_status', inputSchema: {type: 'object'}}],
      async call(name) { assert.equal(name, 'read_status'); calls++; return {content: [{type: 'text', text: 'Host result ' + calls}]}; }
    }});
    try {
      const client = await f.open({mcpServers: [{name: 'pritha-tools', type: 'http', url: server.url, token: server.token}]});
      if (previous) assert.equal(client.sessionId, previous);
      previous = client.sessionId;
      assert.equal((await client.prompt(request(turn, 'host-tool'))).text, 'Host result ' + calls);
      await client.close();
      const journal = path.join(f.stateRoot, 'private', 'task-chat-acp', 'journal');
      for (const file of readdirSync(journal)) assert.equal(readFileSync(path.join(journal, file)).includes(server.token), false);
    } finally { await server.close(); }
  }
  assert.equal(calls, 2);
});

function fallbackCheckout(f) {
  const checkout = path.join(path.dirname(f.cwd), 'checkout');
  mkdirSync(checkout);
  for (const child of ['scripts', 'interfaces']) symlinkSync(path.join(root, child), path.join(checkout, child));
  mkdirSync(path.join(checkout, '.private'));
  writeFileSync(path.join(checkout, '.private', 'fixture-note'), 'workspace-private');
  writeFileSync(path.join(checkout, 'agent.json'), '{"resume":true}');
  return checkout;
}

test('the selected checkout fallback keeps ACP state private and reopens its session', mac, async t => {
  const f = fixture(t);
  const checkout = fallbackCheckout(f);
  const options = {root: checkout, stateRoot: checkout, cwd: checkout};
  const first = await f.open(options);
  const result = await first.prompt(request('fallback', 'verify-workspace'));
  assert.deepEqual(JSON.parse(result.text), {workspace: true, protected: false});
  await first.close();
  assert.ok(existsSync(path.join(checkout, '.private', 'task-chat-acp', 'journal', 'execution.sqlite')));
  const again = await f.open(options);
  assert.equal(again.sessionId, first.sessionId);
  assert.equal(again.restoration, 'resume');
});

test('after the host exits, a new owner verifies the process tree and restores only the same checkout home', mac, async t => {
  const f = fixture(t);
  const checkout = fallbackCheckout(f);
  const options = {root: checkout, stateRoot: checkout, cwd: checkout, chatId: 'task-chat-one', segmentId: 'segment-one',
    profile: f.profile, modelId: 'fixture-exact'};
  const moduleUrl = new URL('../scripts/lib/acp/client.mjs', import.meta.url).href;
  const source = [
    "const {openAcpClient} = await import(process.argv[1]);",
    "const client = await openAcpClient(JSON.parse(process.argv[2]));",
    "const result = await client.prompt({turnId:'committed', phase:'worktree-test', text:'persist'});",
    "process.stdout.write(result.sessionId, () => process.exit(0));"
  ].join('\n');
  const {stdout: nativeId} = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', source, moduleUrl, JSON.stringify(options)],
    {timeout: 15000, encoding: 'utf8'});
  const until = Date.now() + 10000;
  let recovered;
  while (!recovered) {
    try { recovered = await f.open(options); }
    catch (error) {
      if (error.code !== 'acp_session_busy' || Date.now() >= until) throw error;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  assert.equal(recovered.sessionId, nativeId);
  assert.equal(recovered.restoration, 'resume');
  assert.equal((await recovered.prompt(request('committed', 'persist'))).replayed, true);
  assert.equal((await recovered.prompt(request('next', 'verify-workspace'))).text, '{"workspace":true,"protected":false}');
  await recovered.close();
  const directory = path.join(checkout, '.private', 'task-chat-acp');
  assert.deepEqual(readdirSync(path.join(directory, 'sandbox-plans')), []);
  const [home] = readdirSync(path.join(directory, 'homes'));
  const trace = readFileSync(path.join(directory, 'homes', home, 'trace.ndjson'), 'utf8');
  assert.equal(trace.split('"method":"session/prompt"').length - 1, 2);
});
