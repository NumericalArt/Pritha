import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import path from "node:path";
import { CodexAppServerBuildExecutor } from "../../agents-mother/build-executors.mjs";
import { accountDeliveryExecutorResult, createDeliveryLedger, readDeliveryLedger, targetKey } from "../../agents-mother/delivery-ledger.mjs";
import { CodexAppServerConnection } from "../../agents-mother/execution-backends.mjs";
import { FactoryBudget, readFactoryBudget } from "../../agents-mother/factory-budget.mjs";
import { loadPrithaRuntimeEnv } from "../../lib/env.mjs";
import { resolvePrithaRoot, resolvePrithaStatePathFrom } from "../../lib/paths.mjs";
import { grade, snapshot } from "./grading.mjs";
import { gradeHoldout, holdouts } from "./holdout-cases.mjs";

// Replay the closed A/B study with disposable host ledgers and verification copies.
const selected = loadPrithaRuntimeEnv({ root: resolvePrithaRoot(), pathOnly: true });
const experiments = resolvePrithaStatePathFrom(selected, "private", "experiments");
const scratch = mkdtempSync(path.join(experiments, "recovery-check-"));
const studies = ["native-delivery-ab-20261217", "native-delivery-ab-20261217-paired", "native-delivery-ab-20261217-confirmation"];
const codexBin = process.env.PRITHA_CODEX_BIN || process.env.CODEX_APP_RUNTIME_CLI_PATH || "codex";
const read = file => JSON.parse(readFileSync(file, "utf8"));
const calls = new Map(), models = new Map();
let attempts = 0, singles = 0;

async function replay(saved, row, worktree, cell) {
  const expected = row.usage.inputTokens - row.usage.cachedInputTokens + row.usage.outputTokens;
  assert.equal(saved.tokens_used, expected);
  assert.equal(saved.tokens_used, row.goalTokens);
  assert.equal(saved.usage_source, "goal");
  assert.equal(saved.model_observed, row.model);
  assert.equal(saved.thread_cleanup, "archived");
  assert.equal(cell.runId, saved.run_id);
  assert.equal(cell.id, row.id);
  const before = snapshot(worktree);
  const folder = mkdtempSync(path.join(scratch, "attempt-"));
  const runRoot = path.join(folder, "ledger");
  const reference = `executor/iteration-${String(saved.iteration).padStart(3, "0")}.json`;
  const slug = "recovery-replay";
  createDeliveryLedger(runRoot, { runId: saved.run_id, agentSlug: slug, targetKey: targetKey(worktree), targetLabel: slug,
    spec: { id: slug, semanticLock: "replay", documentLock: "replay", contractFingerprint: "replay", approvalId: "archived-experiment" } });
  const factoryBudget = { root: selected.root, stateRoot: path.join(folder, "state"), agentParent: path.join(folder, "children"),
    slug, chatId: "chat_recovery_replay", connectorId: "codex" };
  mkdirSync(factoryBudget.stateRoot);
  mkdirSync(factoryBudget.agentParent);
  await new FactoryBudget(factoryBudget).ensure();
  const connection = new CodexAppServerConnection({ cwd: worktree, codexBin });
  const request = connection.request.bind(connection);
  connection.request = (method, params, timeout) => {
    calls.set(method, (calls.get(method) || 0) + 1);
    assert.ok(method === "initialize" || method === "thread/read", "Only archive reads are permitted");
    if (method === "thread/read") assert.deepEqual(params, { threadId: saved.thread_id, includeTurns: true });
    return request(method, params, timeout);
  };
  const executor = new CodexAppServerBuildExecutor({ connection, factoryBudget });
  const input = { root: selected.root, stateRoot: factoryBudget.stateRoot, worktree, runId: saved.run_id, iteration: saved.iteration,
    onCheckpoint: receipt => accountDeliveryExecutorResult(runRoot, receipt, reference) };
  const lost = { ...saved, turn_id: null, status: "dispatching", turn_status: "unknown", thread_cleanup: "pending",
    tokens_used: null, usage_status: "unknown", usage_source: "not-started", duration_ms: 0 };
  for (const key of ["summary", "changed_files", "remaining_risks", "goal_status"]) delete lost[key];
  try {
    await executor.checkpoint(input, lost);
    assert.equal(readDeliveryLedger(runRoot).budget.unaccounted_attempts.length, 1);
    assert.equal(readFactoryBudget(factoryBudget).reservationTokens, saved.token_budget);
    let recovered, previousActiveMs = 0;
    for (const checkpoint of [lost, saved, lost, null]) {
      if (checkpoint === lost && recovered) {
        // Simulate a crash after the factory recorded the charge but before the delivery receipt was saved.
        accountDeliveryExecutorResult(runRoot, lost, reference);
        assert.equal(readDeliveryLedger(runRoot).budget.unaccounted_attempts.length, 1);
      }
      recovered = await executor.recover(input, checkpoint ?? recovered);
      assert.equal(recovered.turn_id, saved.turn_id);
      assert.equal(recovered.status, "completed");
      assert.equal(recovered.thread_cleanup, "archived");
      assert.equal(recovered.usage_source, "goal");
      assert.equal(recovered.tokens_used, expected);
      // The delivery loop also accounts the returned receipt after its onCheckpoint.
      accountDeliveryExecutorResult(runRoot, recovered, reference);
      const { budget } = readDeliveryLedger(runRoot);
      assert.deepEqual(budget.accounted_turns.map(t => [t.key, t.tokens_used]), [[saved.thread_id + ":" + saved.turn_id, expected]]);
      assert.equal(budget.tokens_used, expected);
      assert.equal(budget.unaccounted_attempts.length, 0);
      const factory = readFactoryBudget(factoryBudget);
      assert.equal(factory.chargedTokens, expected);
      assert.equal(factory.observedTokens, expected);
      assert.equal(factory.buildTokens, expected);
      assert.equal(factory.reservationTokens, 0);
      assert.equal(factory.usageKnown, true);
      assert.equal(factory.activeMs, Math.max(previousActiveMs, recovered.duration_ms));
      previousActiveMs = factory.activeMs;
    }
    const verify = Object.hasOwn(holdouts, row.id) ? gradeHoldout : grade;
    const product = await verify(selected.root, folder, row.id, worktree, cell.initial);
    assert.ok(product.passed && product.protectedIntact && product.scope);
    assert.equal(product.checks, row.verification.checks);
    assert.deepEqual(snapshot(worktree), before);
    const model = models.get(row.model) || { archives: 0, goalTokens: 0, productChecks: 0 };
    model.archives++;
    model.goalTokens += expected;
    model.productChecks += product.checks;
    models.set(row.model, model);
  } finally { executor.close(); }
}

try {
  for (const study of studies) {
    const dir = path.join(experiments, study);
    const rows = read(path.join(dir, "results.json"));
    assert.equal(read(path.join(dir, "closed.json")).finished, rows.length);
    const byId = new Map(rows.map(row => [row.runId, row]));
    for (const name of readdirSync(path.join(dir, "attempts"))) {
      const base = path.join(dir, "attempts", name);
      const receiptPath = path.join(base, "receipt.json");
      const original = readFileSync(receiptPath, "utf8");
      const saved = JSON.parse(original);
      const row = byId.get(saved.run_id);
      assert.ok(row && byId.delete(saved.run_id));
      attempts++;
      if (row.nativeTurns === 1) {
        assert.equal(row.status, "interrupted");
        singles++;
        continue;
      }
      assert.equal(row.nativeTurns, 2);
      assert.equal(row.status, "completed");
      await replay(saved, row, realpathSync(path.join(base, "work")), read(path.join(base, "cell.json")));
      assert.ok(readFileSync(receiptPath, "utf8") === original, "The original receipt changed during recovery");
    }
    assert.equal(byId.size, 0);
  }
  const archives = attempts - singles;
  assert.ok(archives > 0 && models.size === 2);
  assert.deepEqual(Object.fromEntries(calls), { initialize: archives, "thread/read": 4 * archives });
  console.log(JSON.stringify({ attempts, singleInterrupted: singles, recoveriesPerArchive: 4,
    models: Object.fromEntries(models), requests: Object.fromEntries(calls) }, null, 2));
} finally { rmSync(scratch, { recursive: true, force: true }); }
