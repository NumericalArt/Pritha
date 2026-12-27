import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { workspaceHost } from '../../helpers/task-chat-workspace.mjs';
import { matrixChat, runMatrix, simulatedExecutors } from '../../helpers/task-chat-matrix.mjs';
import { liveExecutors, liveInstance } from '../../helpers/task-chat-live-matrix.mjs';
import { saveRollbackFixture } from '../../helpers/task-chat-rollback.mjs';

const [flag, parent, mode] = process.argv.slice(2);
if (flag !== '--parent' || !parent || (mode !== undefined && mode !== '--live')) {
  throw Error('Usage: prepare-rollback.mjs --parent PRIVATE_DIRECTORY [--live]');
}
process.umask(0o077);
mkdirSync(parent, { recursive: true, mode: 0o700 });
const cleanup = [];
try {
  const instance = mode === '--live' ? liveInstance() : null;
  const host = await workspaceHost({ after: fn => cleanup.push(fn) }, matrixChat, instance?.presets.codex.modelId, realpathSync(parent));
  const executors = instance ? await liveExecutors(host, ['codex', 'local'], instance) : simulatedExecutors(host);
  const trail = ['codex', 'local', 'codex'];
  await runMatrix(host, executors, trail, { commandResults: true, receiptOnlyOnReturn: true, loseAcceptedResponseAt: 1 });
  let delivered;
  if (instance) {
    const calls = executors.codex.dispatches;
    assert.equal(calls.length, 2);
    assert.equal(calls[0].threadId, calls[1].threadId);
    const facts = calls.flatMap(call => call.entries.filter(entry => entry.kind === 'verified_command_result'));
    assert.equal(facts.length, 1);
    assert.equal(facts[0].source, 'local');
    delivered = facts[0];
  }
  assert.equal(readFileSync(path.join(host.f.worktree, '.matrix-runs'), 'utf8'), '0\n1\n2\n');
  saveRollbackFixture(host, {
    chat: matrixChat, live: Boolean(instance), models: [executors.codex.route.modelId, executors.local.route.modelId],
    localClient: 'matrix_message_1', turnIds: host.store.historyPage(matrixChat, undefined, 10).data.map(turn => turn.turnId), delivered
  });
  console.log(host.f.directory);
} finally {
  for (const fn of cleanup.reverse()) await fn();
}
