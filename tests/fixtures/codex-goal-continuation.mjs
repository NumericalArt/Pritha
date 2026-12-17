import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { BUILD_EXECUTOR_RESULT_SCHEMA, CodexAppServerBuildExecutor } from "../../scripts/agents-mother/build-executors.mjs";

export const event = (type, fields) => ({ type: "event_msg", payload: { type, ...fields } });
const raw = (type, payload) => ({ type, payload });
export const counts = (input, cached, output) => ({
  input_tokens: input, cached_input_tokens: cached, output_tokens: output, total_tokens: input + output,
});
export const usage = (id, value, total) => raw("token_usage_record", {
  thread_id: "thread-1", turn_id: "primary", response_id: id, usage: value, thread_token_usage: total,
});

export function goalContinuationFixture(t, { archived = true, worktree, runId = "build-1" } = {}) {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), "pritha-goal-tail-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const cwd = worktree ? realpathSync(worktree) : path.join(base, "worktree"), home = path.join(base, "codex");
  for (const dir of [cwd, path.join(home, "sessions"), path.join(home, "archived_sessions")]) mkdirSync(dir, { recursive: true });
  const filename = "rollout-fixture-thread-1.jsonl";
  const source = path.join(home, archived ? "archived_sessions" : "sessions", filename);
  const text = "Approved work\nDelivery payload:\n" + JSON.stringify({ run_id: runId, iteration: 1 });
  const primary = { id: "primary", rootTurnId: "primary", status: "completed", completedAt: 100, itemsView: "full",
    items: [{ type: "userMessage", content: [{ type: "text", text }] },
      { type: "agentMessage", text: JSON.stringify({ summary: "Build complete", changed_files: ["app.js"], remaining_risks: [] }) }] };
  const tail = { id: "tail", rootTurnId: "tail", status: "interrupted", startedAt: 101, completedAt: 102, itemsView: "full", items: [] };
  const thread = { id: "thread-1", cwd, ephemeral: false, model: "fixture-model", modelProvider: "fixture-provider",
    path: source, status: { type: "notLoaded" }, turns: [primary, tail] };
  const goal = { threadId: thread.id, objective: "Build the approved outcome", tokenBudget: 1000, status: "paused", tokensUsed: 70 };
  const first = counts(100, 80, 10), total = counts(220, 180, 30);
  const records = [
    raw("session_meta", { id: thread.id, cwd, model_provider: thread.modelProvider }),
    event("task_started", { turn_id: primary.id, root_turn_id: primary.id }),
    raw("turn_context", { cwd, model: thread.model, turn_id: primary.id }),
    usage("r1", first, first), usage("r2", counts(120, 100, 20), total),
    event("token_count", { info: { total_token_usage: total } }), event("task_complete", { turn_id: primary.id }),
    event("task_started", { turn_id: tail.id, root_turn_id: tail.id,
      turn_attribution: { turn_trigger: "goal", turn_id: tail.id, root_turn_id: tail.id } }),
    event("thread_goal_updated", { threadId: thread.id, goal }),
    raw("turn_context", { cwd, model: thread.model, turn_id: tail.id }),
    raw("response_item", { type: "message", role: "developer", content: [{ type: "input_text", text: "Runtime context" }] }),
    event("turn_aborted", { turn_id: tail.id, reason: "interrupted" }),
  ];
  const saved = { schema: BUILD_EXECUTOR_RESULT_SCHEMA, executor: "codex-app-server-build", run_id: runId, iteration: 1,
    worktree_identity: "sha256:" + createHash("sha256").update(cwd).digest("hex"),
    model_observed: thread.model, provider_observed: thread.modelProvider, goal_enforcement: "required",
    goal_objective: goal.objective, token_budget: goal.tokenBudget, tokens_used: goal.tokensUsed, usage_source: "goal",
    usage_status: "measured", status: "completed", turn_status: "completed", turn_id: primary.id, thread_id: thread.id, thread_cleanup: "archived" };
  const calls = [], receipts = [];
  const connection = { async start() {}, async request(method, params) {
    calls.push(method);
    if (method === "initialize") return { codexHome: home };
    if (method === "thread/read") {
      assert.deepEqual(params, { threadId: thread.id, includeTurns: true });
      return { thread: structuredClone(thread) };
    }
    if (!archived && method === "thread/archive") {
      assert.equal(params.threadId, thread.id);
      thread.path = path.join(home, "archived_sessions", filename);
      renameSync(source, thread.path);
      return {};
    }
    assert.fail("Unexpected recovery request " + method);
  } };
  const executor = new CodexAppServerBuildExecutor({ connection });
  const input = { runId: saved.run_id, iteration: saved.iteration, worktree: cwd, onCheckpoint: receipt => receipts.push(receipt) };
  const persist = () => writeFileSync(thread.path, records.map(r => JSON.stringify(r)).join("\n") + "\n");
  persist();
  return { base, thread, saved, primary, tail, goal, records, persist, executor, input, calls, receipts };
}
