import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

export function saveRollbackFixture(host, { chat, live, models, localClient, turnIds, delivered }) {
  const results = host.store.open().statement('SELECT fact FROM handoff_results WHERE chat=?').all(chat);
  assert.equal(results.length, 1);
  const localReceipt = JSON.parse(results[0].fact);
  assert.equal(localReceipt.exitCode, 0);
  assert.match(localReceipt.output.trim(), /^proof_[a-f0-9]{16}$/);
  if (delivered) {
    assert.equal(delivered.operationId, localReceipt.operationId);
    assert.equal(delivered.exitCode, localReceipt.exitCode);
    assert.equal(delivered.output.trim(), localReceipt.output.trim());
  }
  const localDelivery = host.store.messageReceipt(chat, localClient);
  assert.equal(localDelivery?.status, 'completed');
  assert.equal(localDelivery.connectorId, 'local');
  const snapshot = { chat, live, models, sourceLedger: path.relative(host.f.directory, host.store.file), turnIds, localReceipt, localDelivery };
  writeFileSync(path.join(host.f.directory, 'rollback-fixture.json'), JSON.stringify(snapshot), { mode: 0o600, flag: 'wx' });
  return localReceipt;
}
