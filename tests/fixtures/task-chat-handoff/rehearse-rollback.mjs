import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, closeSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { prithaRootEnvironment, resolvePrithaStatePathFrom } from '../../../scripts/lib/paths.mjs';
import { TaskConversations, conversationWorkspace } from '../../../scripts/lib/task-conversations.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const app = 'interfaces/control-center';
const { chromium, expect } = createRequire(path.join(root, app, 'package.json'))('@playwright/test');
const [fixtureArg, candidateArg, previousArg] = process.argv.slice(2);
if (!fixtureArg || !candidateArg || !previousArg) throw Error('Usage: rehearse-rollback.mjs FIXTURE CANDIDATE_DIST PREVIOUS_DIST');
process.umask(0o077);
const fixture = realpathSync(fixtureArg);
const manifest = JSON.parse(readFileSync(path.join(fixture, 'fixture.json')));
assert.equal(manifest.kind, 'task-chat-handoff-fixture');
const seed = JSON.parse(readFileSync(path.join(fixture, 'rollback-fixture.json')));
const stateRoot = realpathSync(path.join(fixture, 'state'));
const worktree = realpathSync(path.join(fixture, manifest.worktree));
assert.ok(stateRoot.startsWith(fixture + path.sep) && worktree.startsWith(stateRoot + path.sep));
const source = realpathSync(path.join(fixture, seed.sourceLedger));
assert.ok(source.startsWith(stateRoot + path.sep));
const canonical = resolvePrithaStatePathFrom({ root, stateRoot }, 'private', 'task-chat', 'conversations', 'history.sqlite');
const ledgerSuffixes = ['', '-wal', '-shm', '-journal'];
const temp = realpathSync(mkdtempSync(path.join(tmpdir(), 'pritha-rollback-builds-')));
const oldBuild = realpathSync(previousArg), newBuild = realpathSync(candidateArg);
const buildId = dist => readFileSync(path.join(dist, 'BUILD_ID'), 'utf8').trim();
assert.notEqual(buildId(oldBuild), buildId(newBuild), 'Two distinct compiled builds are required');
const hash = value => createHash('sha256').update(value).digest('hex');
const binGit = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });

function treeEvidence(directory) {
  const files = readdirSync(directory).filter(name => name !== '.git').sort();
  const trackedDiff = binGit(directory, 'diff', '--no-ext-diff', '--binary', 'HEAD');
  assert.match(trackedDiff, /codex-wip/);
  const runs = readFileSync(path.join(directory, '.matrix-runs'), 'utf8');
  const steps = runs.trim().split('\n').map(Number);
  assert.ok(steps.length >= 2);
  assert.deepEqual(steps, steps.map((_, index) => index));
  return {
    revision: binGit(directory, 'rev-parse', 'HEAD').trim(),
    diff: hash(trackedDiff),
    runs,
    files: files.map(name => {
      const file = path.join(directory, name);
      const stat = lstatSync(file);
      assert.ok(stat.isFile());
      return [name, stat.mode & 0o777, hash(readFileSync(file))];
    })
  };
}

function ledgerEvidence(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    const tables = ['conversation_sources', 'conversation_sessions', 'conversation_segments', 'conversation_events', 'conversation_messages',
      'conversation_transitions', 'handoff_results', 'handoff_deliveries', 'handoff_selections', 'turns', 'items', 'texts', 'text_parts'];
    const digest = Object.fromEntries(tables.map(table => {
      const rows = db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all();
      return [table, hash(JSON.stringify(rows))];
    }));
    const facts = db.prepare('SELECT turn,fact FROM handoff_results WHERE chat=?').all(seed.chat);
    assert.deepEqual(facts.map(row => JSON.parse(row.fact)), [seed.localReceipt]);
    assert.deepEqual(db.prepare('SELECT state FROM handoff_deliveries WHERE chat=? ORDER BY revision').all(seed.chat).map(r => r.state), ['delivered', 'delivered']);
    assert.equal(facts[0].turn, seed.localDelivery.turnId);
    return digest;
  } finally { db.close(); }
}

function copyBuild(from, name) {
  const codeRoot = path.join(temp, name), appRoot = path.join(codeRoot, app);
  mkdirSync(appRoot, { recursive: true });
  const releaseRoot = path.resolve(from, '../../..');
  // Copy public code, never the source instance's settings, queues or databases.
  const paths = execFileSync('git', ['ls-files', '-cz', '--others', '--exclude-standard'], { cwd: releaseRoot, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).split('\0');
  for (const name of paths.filter(f => f.startsWith('scripts/') || ['AGENTS.md', 'VERSION', 'package.json', 'README.md'].includes(f) || f.startsWith('08_templates/'))) {
    const src = path.join(releaseRoot, name);
    if (!existsSync(src) || !lstatSync(src).isFile()) continue;
    const dest = path.join(codeRoot, name);
    mkdirSync(path.dirname(dest), { recursive: true });
    copyFileSync(src, dest);
  }
  for (const name of ['package.json', 'next.config.mjs']) copyFileSync(path.join(releaseRoot, app, name), path.join(appRoot, name));
  const dependencies = realpathSync(path.join(releaseRoot, app, 'node_modules'));
  symlinkSync(dependencies, path.join(appRoot, 'node_modules'), 'dir');
  cpSync(from, path.join(appRoot, '.next'), {
    recursive: true, verbatimSymlinks: true, filter: f => {
      const first = path.relative(from, f).split(path.sep)[0];
      return !['cache', 'trace', 'trace-build', 'diagnostics'].includes(first);
    }
  });
  // The E2E builder does not create the release marker; use the release's own
  // build-marker writer for this private copy before normal admission activation.
  const marker = path.join(appRoot, '.next', 'pritha-execution-protocol.json');
  if (name === 'candidate' && !existsSync(marker))
    execFileSync(process.execPath, [path.join(releaseRoot, app, 'scripts/write-execution-protocol.mjs')], { cwd: appRoot, env: { PRITHA_CONTROL_CENTER_DIST_DIR: '.next' } });
  assert.equal(JSON.parse(readFileSync(marker)).buildId, buildId(from));
  const revision = binGit(releaseRoot, 'rev-parse', 'HEAD').trim().slice(0, 12);
  return { codeRoot, appRoot, dependencies, build: buildId(path.join(appRoot, '.next')), revision };
}

async function start(build, port) {
  const env = Object.fromEntries(['PATH', 'USER', 'LOGNAME', 'LANG', 'TMPDIR', 'SHELL', 'HOME'].filter(key => process.env[key]).map(key => [key, process.env[key]]));
  const config = path.join(temp, 'isolated.env');
  writeFileSync(config, '# Disposable rollback rehearsal\n');
  Object.assign(env, prithaRootEnvironment(build.codeRoot), {
    PRITHA_STATE_ROOT: stateRoot, PRITHA_AGENT_PARENT: path.join(temp, 'children'),
    PRITHA_INSTANCE_ID: 'rollback-candidate', PRITHA_INSTANCE_ROLE: 'developer', PRITHA_CONTROL_CENTER_HOST: '127.0.0.1',
    PRITHA_CONTROL_CENTER_PORT: String(port), PRITHA_CONTROL_CENTER_ENV_FILE: config, PRITHA_CONTROL_CENTER_DIST_DIR: '.next',
    CODEX_HOME: path.join(temp, 'codex-home'), NEXT_TELEMETRY_DISABLED: '1'
  });
  for (const dir of [env.CODEX_HOME, env.PRITHA_AGENT_PARENT]) mkdirSync(dir, { recursive: true });
  const child = spawn(process.execPath, [path.join(build.dependencies, 'next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', String(port)],
    { cwd: build.appRoot, env, stdio: ['ignore', 'ignore', 'pipe'] });
  let errorTail = '';
  child.stderr.on('data', data => { errorTail = (errorTail + data).slice(-1800); });
  const closed = once(child, 'exit');
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    const timer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 6000);
    try { await closed; } finally { clearTimeout(timer); }
  };
  const url = 'http://127.0.0.1:' + port;
  try {
    await expect.poll(async () => {
      if (child.exitCode !== null) throw Error('Isolated server exited ' + errorTail);
      return fetch(url + '/api/health', { signal: AbortSignal.timeout(2000) }).then(r => r.json(), () => null);
    }, { timeout: 25000 }).toMatchObject({ instance: { id: env.PRITHA_INSTANCE_ID, port }, release: { buildId: build.build } });
    return { stop, url, env };
  } catch (error) { await stop(); throw error; }
}

async function checkBrowser(browser, url, expected) {
  // A new browser context has neither a transcript cache nor a previous service worker.
  const context = await browser.newContext({ baseURL: url });
  const page = await context.newPage(), requests = [];
  const base = '/api/codex-chat/v1/threads/' + seed.chat;
  try {
    page.on('request', r => { if (r.method() === 'POST' && new URL(r.url()).pathname.includes('/threads/')) requests.push(r.url()); });
    const response = await page.goto(url + '/codex?chat=' + seed.chat);
    assert.equal(response.request().redirectedFrom()?.url(), url + '/codex?chat=' + seed.chat);
    await expect(page).toHaveURL(url + '/task-chat?chat=' + seed.chat);
    const transcript = page.getByRole('log', { name: 'Task Chat messages' });
    const turns = transcript.locator('.codex-turn');
    const loadHistory = async () => {
      await expect(turns).toHaveCount(Math.min(20, expected.length), { timeout: 15000 });
      const older = transcript.getByRole('button', { name: 'Load earlier messages', exact: true });
      for (let visible = 20; visible < expected.length; visible += 20) {
        await older.click();
        await expect(turns).toHaveCount(Math.min(visible + 20, expected.length));
      }
      await expect(older).toHaveCount(0);
    };
    async function checkRenderedMessages() {
      for (const [index, message] of expected.entries()) {
        const turn = turns.nth(index);
        const user = turn.locator('.codex-user-message').first();
        const lines = message.user.split('\n').filter(Boolean);
        await expect.poll(async () => {
          const text = await user.innerText();
          if (lines.every(line => text.includes(line))) return true;
          // A message longer than its preview loads the rest on scroll.
          const markers = user.locator('.codex-history-text [aria-hidden=true]');
          await markers.evaluateAll(nodes => nodes[0]?.scrollIntoView({ block: 'center' }));
          return false;
        }, { message: 'Complete user message at turn ' + (index + 1) }).toBe(true);
        await expect(turn.locator('.codex-assistant-message').last()).toContainText(message.answer);
      }
    }
    await loadHistory();
    await checkRenderedMessages();
    const api = async p => { const r = await context.request.get(p); assert.equal(r.status(), 200, p); return (await r.json()).data; };
    const detail = await api(base);
    assert.equal(detail.thread.chatId, seed.chat);
    assert.equal(detail.conversation.revision, 3);
    const ordered = [], seen = new Set();
    let cursor;
    do {
      const history = await api(base + '/history?limit=1' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
      ordered.unshift(...history.data); cursor = history.olderCursor;
      if (cursor) { assert.ok(!seen.has(cursor), 'History repeated a page'); seen.add(cursor); }
    } while (cursor);
    assert.deepEqual(ordered.map(t => t.turnId), seed.turnIds);
    for (const [index, turn] of ordered.entries()) {
      assert.equal(turn.userMessage.markdown, expected[index].user);
      const items = turn.history?.itemsRef
        ? (await api(base + '/history/turns/' + encodeURIComponent(turn.turnId) + '/items?cursor=' + encodeURIComponent(turn.history.itemsRef))).data : turn.items;
      const answer = items.findLast(i => i.kind === 'assistant_message' && i.message.phase !== 'commentary');
      assert.equal(answer?.message.markdown, expected[index].answer);
      if (turn.turnId === seed.localDelivery.turnId) {
        const verified = items.filter(i => i.kind === 'command' && i.commandPreview === 'Verified command result');
        assert.equal(verified.length, 1);
        assert.equal(verified[0].exitCode, 0);
        const command = verified[0];
        let body = '', ref = command.contentRef;
        do {
          const part = await api(base + '/history/items/' + encodeURIComponent(command.id) + '/content?cursor=' + encodeURIComponent(ref));
          body += part.text; ref = part.nextCursor;
        } while (ref);
        assert.ok(body.split('\n').includes('Operation ' + seed.localReceipt.operationId));
        assert.ok(body.split('\n').includes('Exit code 0'));
        assert.equal(body.trimEnd().split('\n').at(-1), seed.localReceipt.output.trim());
        const activity = turns.nth(index).locator('.codex-history-activity');
        await activity.scrollIntoViewIfNeeded();
        const entry = activity.locator('[data-activity-id="' + command.id + '"]');
        await expect(entry.locator('summary')).toBeVisible();
        await entry.locator('summary').click();
        // The text reader fetches the next page when its end marker enters the
        // transcript viewport. Long activity above this turn can still settle.
        await expect.poll(async () => {
          await entry.locator('.codex-history-text [aria-hidden=true]').evaluateAll(markers => markers[0]?.scrollIntoView({ block: 'center' }));
          return entry.textContent();
        }, { timeout: 15000 }).toContain('Operation ' + seed.localReceipt.operationId);
        await expect(entry).toContainText('Exit code 0');
        await expect(entry).toContainText(seed.localReceipt.output.trim());
      }
    }
    await page.reload();
    await loadHistory();
    await checkRenderedMessages();
    assert.equal(requests.length, 0);
    return ordered.length;
  } finally { await context.close(); }
}

function command(script, args, env) {
  const toolRoot = script === 'execution-control.mjs' ? env.PRITHA_ROOT : root;
  return JSON.parse(execFileSync(process.execPath, [path.join(toolRoot, 'scripts', script), ...args],
    { cwd: env.PRITHA_ROOT, env, encoding: 'utf8', timeout: 120000, maxBuffer: 12 * 1024 * 1024 }));
}
function health(server, operational = true) {
  const result = command('control-center-health.mjs', ['--base-url', server.url, '--strict', ...(operational ? ['--operational'] : []), '--json'], server.env);
  assert.equal(result.status, 'pass');
  assert.ok(result.pages.some(p => p.path === '/codex'));
  assert.ok(result.chunks.length > 0);
  if (operational) for (const id of ['task-admission', 'task-runtime', 'chat-history']) assert.equal(result.checks.find(c => c.id === id)?.status, 'pass', id);
  return { pages: result.pages.length, chunks: result.chunks.length };
}

const scratchTree = mkdtempSync(path.join(path.dirname(worktree), '.rollback-tree-'));
const control = path.join(scratchTree, 'original'), copied = path.join(scratchTree, 'copy');
const lockFile = path.join(fixture, '.rollback-rehearsal.lock');
let usingCopy = false, browser, server, ledgerCopied = false, lock;
try {
  lock = openSync(lockFile, 'wx', 0o600);
  assert.ok(ledgerSuffixes.every(ext => !existsSync(canonical + ext)), 'The destination already has a ledger or journal. Keep the existing copy.');
  const candidate = copyBuild(newBuild, 'candidate'), previous = copyBuild(oldBuild, 'previous');
  const original = ledgerEvidence(source), beforeTree = treeEvidence(worktree);
  const ledger = new TaskConversations({ stateRoot, file: source });
  let expected;
  try {
    assert.equal(ledger.active(seed.chat).session.workspace, conversationWorkspace(path.join(fixture, manifest.source), worktree).workspace);
    expected = seed.turnIds.map(id => {
      const turn = ledger.open().turn(seed.chat, id, { itemLimit: 200 });
      const answer = turn.items.findLast(i => i.kind === 'assistant_message' && i.message.phase !== 'commentary');
      return { id, user: turn.userMessage.markdown, answer: answer.message.markdown };
    });
  } finally { ledger.close(); }
  mkdirSync(path.dirname(canonical), { recursive: true, mode: 0o700 });
  const sourceDb = new DatabaseSync(source, { readOnly: true });
  try {
    sourceDb.prepare('VACUUM INTO ?').run(canonical);
    ledgerCopied = true;
    chmodSync(canonical, 0o600);
  } finally {
    sourceDb.close();
  }
  assert.deepEqual(ledgerEvidence(canonical), original);
  cpSync(worktree, copied, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
  for (const name of readdirSync(worktree)) chmodSync(path.join(copied, name), lstatSync(path.join(worktree, name)).mode & 0o777);
  renameSync(worktree, control);
  try {
    renameSync(copied, worktree);
    usingCopy = true;
  } catch (error) {
    renameSync(control, worktree);
    throw error;
  }
  assert.deepEqual(treeEvidence(worktree), beforeTree);
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  browser = await chromium.launch();
  server = await start(candidate, port);
  const before = await checkBrowser(browser, server.url, expected);
  const candidateHealth = health(server);
  const fence = command('task-chat-switches.mjs', ['pause', '--yes'], server.env);
  assert.deepEqual(fence, { enabled: false, pendingSwitches: 0, pendingDeliveries: 0, pendingSummaries: 0 });
  const endpoint = server.url + '/api/task-chat/v2/threads/' + seed.chat;
  const post = async (path, body, headers = {}) => fetch(endpoint + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const blocked = await post('/transitions/preview', {
    id: 'rollback_new_review', revision: 3,
    route: { connectorId: 'local', transport: 'chat-completions-tools', modelId: seed.models[1] },
    context: { messages: 'visible', commandResults: true, workspaceObservations: false }
  });
  const blockedBody = await blocked.json();
  assert.equal(blockedBody.error?.code, 'conversation_switches_paused', JSON.stringify(blockedBody.error));
  assert.equal(blocked.status, 409);
  const sql = new DatabaseSync(canonical, { readOnly: true });
  const review = sql.prepare(`SELECT r.id,r.version FROM handoff_reviews r JOIN conversation_transitions t USING(chat,id)
    WHERE r.chat=? AND t.expected=2 AND t.state='committed'`).get(seed.chat);
  const localClient = sql.prepare("SELECT json_extract(meta,'$.clientMessageId') AS client FROM turns WHERE chat=? AND id=?").get(seed.chat, seed.localDelivery.turnId).client;
  assert.ok(localClient);
  sql.close();
  const replay = await post('/transitions/commit', { ...review, confirm: true }, { 'Idempotency-Key': review.id });
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).data.revision, 3);
  const accepted = await (await fetch(endpoint + '/messages/' + encodeURIComponent(localClient))).json();
  assert.deepEqual(accepted.data.receipt, seed.localDelivery);
  const drain = command('execution-control.mjs', ['drain', '--yes'], server.env);
  assert.equal(drain.enabled, false);
  assert.equal(drain.active, 0);
  assert.deepEqual(command('task-chat-switches.mjs', ['status'], server.env), fence);
  await server.stop();
  server = null;
  server = await start(previous, port);
  health(server, false);
  const after = await checkBrowser(browser, server.url, expected);
  assert.deepEqual(command('task-chat-switches.mjs', ['status'], server.env), fence);
  assert.deepEqual(ledgerEvidence(canonical), original);
  assert.deepEqual(treeEvidence(worktree), beforeTree);
  const activation = command('execution-control.mjs', ['activate', '--yes', '--expected-build', previous.build], server.env);
  assert.equal(activation.enabled, true);
  const previousHealth = health(server);
  assert.deepEqual(command('task-chat-switches.mjs', ['status'], server.env), fence);
  assert.deepEqual(ledgerEvidence(source), original);
  assert.deepEqual(ledgerEvidence(canonical), original);
  assert.deepEqual(treeEvidence(worktree), beforeTree);
  for (const [name, , digest] of beforeTree.files) assert.equal(hash(readFileSync(path.join(control, name))), digest);
  console.log(JSON.stringify({
    candidate: { revision: candidate.revision, build: candidate.build, health: candidateHealth },
    rollback: { revision: previous.revision, build: previous.build, health: previousHealth }, live: seed.live, models: seed.models,
    turnsBefore: before, turnsAfter: after, messages: expected.length * 2, receiptCount: 1, localExitCode: 0,
    sameCommandOutput: true, stdoutSha256: hash(seed.localReceipt.output.trim()), commandDetailsOpenedInBothBuilds: true,
    localTestExecutions: 1, additionalExecutions: 0, fileCount: beforeTree.files.length,
    worktreeDiffSha256: beforeTree.diff, unchangedLedgerTables: Object.keys(original).length, admission: fence,
    existingSwitchReplayRevision: 3, previousTaskAdmission: activation.enabled
  }, null, 2));
} finally {
  try { if (browser) await browser.close(); }
  finally {
    try { if (server) await server.stop(); }
    finally {
      if (usingCopy) {
        renameSync(worktree, copied);
        renameSync(control, worktree);
      }
      rmSync(scratchTree, { recursive: true, force: true });
      if (ledgerCopied) for (const ext of ledgerSuffixes) rmSync(canonical + ext, { force: true });
      rmSync(temp, { recursive: true, force: true });
      if (lock !== undefined) {
        closeSync(lock);
        rmSync(lockFile);
      }
    }
  }
}
