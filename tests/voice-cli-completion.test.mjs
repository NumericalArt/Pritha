import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { ExecutionCoordinator } from '../scripts/lib/execution-coordinator.mjs';

const taskId = 'voice-question';
const cliKey = 'voice-cli:' + taskId + ':1';
const workflowKey = 'voice-workflow:' + taskId;

function store(t) {
  const stateRoot = mkdtempSync(path.join(os.tmpdir(), 'pritha-voice-cli-'));
  const connections = new Set();
  t.after(() => {
    for (const db of connections) db.close();
    rmSync(stateRoot, {recursive:true, force:true});
  });
  return {
    open() { const db = new ExecutionCoordinator({stateRoot}); connections.add(db); return db; },
    close(db) { db.close(); connections.delete(db); },
  };
}

function runningTask(db, pid, legacy = false) {
  db.setAdmission(true, 1);
  db.reserveIntent(workflowKey, 'workflow', {kind:'voice-workflow', taskId, round:1});
  const workflow = db.claim(['voice-scope'], workflowKey, {kind:'voice-workflow', detail:{taskId}});
  db.extend(workflow.owner, workflow.generation, ['workspace:/fixture', 'execution-ambient-effects'], {mode:'read'});
  db.updateIntent(workflowKey, {state:'running', owner:workflow.owner, generation:workflow.generation});

  db.reserveIntent(cliKey, 'question', {kind:'voice-cli', taskId, round:1});
  const turn = db.claim([cliKey], cliKey, {capacity:1, detail:{taskId, intentKey:cliKey}});
  db.updateIntent(cliKey, {state:'dispatching', owner:turn.owner, generation:turn.generation});
  db.updateIntent(cliKey, {state:'running', pid, processGroup:pid, processGeneration:'original-cli', processBirth:'observed',
    ...(legacy ? {} : {workflowGeneration:workflow.generation})});
}

// A common parent reaps both group members, including on hosts without a reaping PID 1.
async function processGroup(t) {
  const script = [
    'import json, os, subprocess, sys',
    'leader = subprocess.Popen([sys.executable, "-c", "input(); print(37 + 46)"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, preexec_fn=os.setpgrp)',
    'member = subprocess.Popen([sys.executable, "-c", "import sys; sys.stdin.read()"], stdin=subprocess.PIPE, preexec_fn=lambda: os.setpgid(0, leader.pid))',
    'try:',
    '    print(leader.pid)',
    '    sys.stdin.readline()',
    '    answer = leader.communicate("\\n")[0].strip()',
    '    print(json.dumps({"code":leader.returncode,"signal":None,"answer":answer}))',
    '    sys.stdin.readline()',
    'finally:',
    '    member.communicate()',
  ].join('\n');
  const host = spawn('python3', ['-u', '-c', script], {stdio:['pipe','pipe','inherit']});
  const finished = once(host, 'exit');
  t.after(async () => { host.stdin.end(); await finished; });
  const lines = createInterface({input:host.stdout})[Symbol.asyncIterator]();
  const pid = Number((await lines.next()).value);
  assert.ok(pid > 1);
  return {
    pid,
    async closeLeader() { host.stdin.write('\n'); return JSON.parse((await lines.next()).value); },
    async closeMember() { host.stdin.end(); assert.deepEqual(await finished, [0, null]); },
  };
}

for (const legacy of [false, true]) {
  const name = legacy ? 'restart with a pre-fix exit receipt' : 'delayed group exit';
  test(name + ' settles one CLI attempt and returns its slot automatically', {timeout:15000}, async t => {
    const pool = store(t), group = await processGroup(t);
    let db = pool.open();
    runningTask(db, group.pid, legacy);
    const {answer, code, signal} = await group.closeLeader();
    assert.equal(answer, '83');
    assert.equal(code, 0);
    const receipt = {processGeneration:'original-cli', code, signal};
    if (legacy) {
      db.updateIntent(cliKey, {state:'unknown', code, signal});
      db.updateIntent(workflowKey, {state:'unknown'});
      pool.close(db);
      db = pool.open();
      pool.open().watchVoiceCliExits(); // Two server workers can see the same receipt.
    } else {
      assert.equal(db.reconcileVoiceCliExit(taskId, 1, receipt), 'pending');
    }
    db.watchVoiceCliExits();
    const pendingRevision = db.getIntent(cliKey).revision;
    await delay(350);
    assert.equal(db.getIntent(cliKey).revision, pendingRevision);
    assert.equal(db.getIntent(workflowKey).state, 'unknown');
    assert.equal(db.claims().length, 4);
    assert.equal(db.claim(['other-turn'], 'other', {capacity:1}), null);

    await group.closeMember();
    const deadline = Date.now() + 5000;
    while (db.getIntent(cliKey).state !== 'completed' && Date.now() < deadline) await delay(20);
    assert.equal(db.getIntent(cliKey).state, 'completed');
    assert.equal(db.getIntent(workflowKey).state, 'completed');
    assert.deepEqual(db.claims(), []);
    const next = db.claim(['other-turn'], 'other', {capacity:1});
    assert.ok(next);
    assert.equal(db.reconcileVoiceCliExit(taskId, 1, receipt), 'completed');
    next.assertOwned();
    const cli = db.getIntent(cliKey), workflow = db.getIntent(workflowKey);
    for (const [intent, state] of [[cli,'dispatching'], [cli,'completed'], [workflow,'completed']]) {
      assert.equal(db.events().filter(e => e.executionId === intent.id && e.state === state).length, 1);
    }
    assert.equal(db.listIntents({kind:'voice-cli'}).length, 1);
    next.release();
  });
}

test('ambiguous delivery, stale ownership and a failed group probe preserve the claims', t => {
  const db = store(t).open();
  runningTask(db, 23456);
  const receipt = {processGeneration:'original-cli', code:0, signal:null};
  assert.equal(db.reconcileVoiceCliExit(taskId, 1, {...receipt, processGeneration:'another-cli'}), 'unconfirmed');
  db.updateIntent(cliKey, {state:'unknown'});
  const attempt = db.getIntent(cliKey);
  const probe = t.mock.method(process, 'kill', () => { throw new Error('unexpected process probe'); });
  assert.equal(db.reconcileVoiceCliExit(taskId, 1), 'unconfirmed');
  db.updateIntent(cliKey, {code:0, signal:null});
  for (const [field, value] of Object.entries({pid:1, processGroup:42, processBirth:'', processGeneration:'',
    workflowGeneration:'new-workflow', generation:'another-slot', round:2, code:-1})) {
    db.updateIntent(cliKey, {[field]:value});
    assert.equal(db.reconcileVoiceCliExit(taskId, 1), 'unconfirmed', field);
    db.updateIntent(cliKey, {[field]:field === 'code' ? 0 : attempt[field]});
  }
  db.updateIntent(workflowKey, {round:2});
  assert.equal(db.reconcileVoiceCliExit(taskId, 1), 'unconfirmed');
  assert.equal(probe.mock.callCount(), 0);
  db.updateIntent(workflowKey, {round:1});
  probe.mock.mockImplementation((pid, signal) => {
    assert.equal(pid, -23456); assert.equal(signal, 0);
    throw Object.assign(new Error(), {code:'EPERM'});
  });
  assert.equal(db.reconcileVoiceCliExit(taskId, 1), 'pending');
  assert.equal(db.claims().length, 4);
  assert.equal(db.getIntent(workflowKey).state, 'unknown');

  // Losing any claim delete must roll back both terminal receipts as well.
  probe.mock.mockImplementation(() => { throw Object.assign(new Error(), {code:'ESRCH'}); });
  db.db.exec("CREATE TRIGGER fail_release BEFORE DELETE ON execution_claims WHEN OLD.kind='voice-workflow' BEGIN SELECT RAISE(ABORT,'test rollback'); END");
  assert.throws(() => db.reconcileVoiceCliExit(taskId, 1), /test rollback/);
  assert.equal(db.getIntent(cliKey).state, 'unknown');
  assert.equal(db.getIntent(workflowKey).state, 'unknown');
  assert.equal(db.claims().length, 4);
  db.db.exec('DROP TRIGGER fail_release');
  assert.equal(db.reconcileVoiceCliExit(taskId, 1), 'completed');
  assert.deepEqual(db.claims(), []);
});
