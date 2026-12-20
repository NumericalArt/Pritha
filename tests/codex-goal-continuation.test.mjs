import assert from "node:assert/strict";
import { renameSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { counts, event, goalContinuationFixture as fixture, usage } from "./fixtures/codex-goal-continuation.mjs";

test("lost dispatch and repeated settlement recover the same archived build with read-only requests", async t => {
  const f = fixture(t);
  const lost = { ...f.saved, status: "dispatching", turn_status: "unknown", turn_id: null, usage_status: "unknown",
    usage_source: "not-started", tokens_used: null, thread_cleanup: "pending" };
  const recovered = await f.executor.recover(f.input, lost);
  assert.equal(recovered.summary, "Build complete");
  assert.deepEqual(recovered.changed_files, ["app.js"]);
  assert.equal(recovered.turn_id, f.primary.id);
  assert.equal(recovered.status, "completed");
  assert.equal(recovered.usage_source, "goal");
  assert.equal(recovered.tokens_used, 70);
  assert.equal(recovered.thread_cleanup, "archived");
  assert.deepEqual(await f.executor.recover(f.input, recovered), recovered);
  assert.deepEqual(f.calls, ["initialize", "thread/read", "thread/read"]);
});

test("factory recovery reconstructs gross usage with either one build turn or an empty Goal tail",async t=>{
  for(const tail of [false,true])await t.test(tail?'empty continuation':'single build',async t=>{
    const f=fixture(t);
    if(!tail){f.thread.turns.pop();f.records.splice(f.records.findIndex(row=>row.payload.type==='task_complete')+1);f.persist();}
    const saved={...f.saved,budget_enforcement:'native-thread-total',tokens_used:null,usage_status:'unknown',usage_source:'unavailable'};
    const receipt=await f.executor.recover(f.input,saved);
    assert.equal(receipt.tokens_used,250);assert.equal(receipt.usage_source,'thread-token-usage');
    assert.deepEqual(f.calls,['initialize','thread/read']);
  });
});

test("a previously measured thread counter retains its units on recovery", async t => {
  const f = fixture(t);
  const receipt = await f.executor.recover(f.input, { ...f.saved, usage_source: "thread-token-usage", tokens_used: 250 });
  assert.equal(receipt.usage_source, "thread-token-usage");
  assert.equal(receipt.tokens_used, 250);
  assert.equal(receipt.turn_id, f.primary.id);
});

test("the persisted Goal attribution binds the tail when the reader omits rootTurnId", async t => {
  const f = fixture(t);
  delete f.primary.rootTurnId;
  delete f.tail.rootTurnId;
  assert.equal((await f.executor.recover(f.input, f.saved)).tokens_used, 70);
  assert.deepEqual(f.calls, ["initialize", "thread/read"]);
});

test("a terminal live rollout is archived and confirmed before settlement", async t => {
  const f = fixture(t, { archived: false });
  // Some runtime versions do not emit a turn_context for the empty continuation.
  f.records.splice(-3, 1);
  f.persist();
  const receipt = await f.executor.recover(f.input, { ...f.saved, thread_cleanup: "pending" });
  assert.equal(receipt.thread_cleanup, "archived");
  assert.deepEqual(f.calls, ["initialize", "thread/read", "thread/archive", "thread/read"]);
  assert.equal(f.receipts.length, 1);
});

test("an unconfirmed archive leaves the receipt pending", async t => {
  const f = fixture(t, { archived: false });
  const request = f.executor.connection.request.bind(f.executor.connection);
  f.executor.connection.request = (method, params) => {
    if (method !== "thread/archive") return request(method, params);
    f.calls.push(method);
    return {};
  };
  await assert.rejects(f.executor.recover(f.input, f.saved), { code: "executor_cleanup_pending" });
  assert.deepEqual(f.calls, ["initialize", "thread/read", "thread/archive", "thread/read"]);
  assert.equal(f.receipts.length, 0);
});

test("a lost archive acknowledgement is resolved by reading the same thread", async t => {
  const f = fixture(t, { archived: false });
  const request = f.executor.connection.request.bind(f.executor.connection);
  f.executor.connection.request = async (method, params) => {
    const response = await request(method, params);
    if (method === "thread/archive") throw new Error("Lost acknowledgement");
    return response;
  };
  assert.equal((await f.executor.recover(f.input, f.saved)).thread_cleanup, "archived");
  assert.deepEqual(f.calls, ["initialize", "thread/read", "thread/archive", "thread/read"]);
  assert.equal(f.receipts.length, 1);
});

const mutations = {
  "another turn": f => f.thread.turns.push({ id: "third" }),
  "a different receipt turn": f => { f.saved.turn_id = "unrelated"; },
  "another delivery": f => { f.primary.items[0].content[0].text = f.primary.items[0].content[0].text.replace("build-1", "build-2"); },
  "another iteration": f => { f.primary.items[0].content[0].text = f.primary.items[0].content[0].text.replace('"iteration":1', '"iteration":2'); },
  "another accounting scope": f => { f.saved.usage_scope = "parent-task-chat"; },
  "a waived Goal": f => { f.saved.goal_enforcement = "waived-once"; },
  "a receipt with a known failure": f => { f.saved.error_code = "goal_state_mismatch"; },
  "an unbound payload after a lost acknowledgement": f => { f.saved.turn_id = null; f.primary.items.shift(); },
  "a different worktree": f => { f.thread.cwd = f.base; },
  "a mismatching model": f => { f.thread.model = "other-model"; },
  "a different provider": f => { f.thread.modelProvider = "other-provider"; },
  "an active thread": f => { f.thread.status.type = "active"; },
  "a failed primary": f => { f.primary.status = "failed"; },
  "a still-running tail": f => { f.tail.status = "inProgress"; },
  "overlapping turns": f => { f.tail.startedAt = f.primary.completedAt - 1; },
  "a partial items projection": f => { f.tail.itemsView = "summary"; },
  "missing items": f => { delete f.tail.items; },
  "a visible tool call": f => f.tail.items.push({ type: "commandExecution" }),
  "a manual turn trigger": f => { f.records[7].payload.turn_attribution.turn_trigger = "user"; },
  "an unbound automatic turn": f => { delete f.records[7].payload.turn_attribution; },
  "a different root on the interrupted turn": f => { f.records.at(-1).payload.root_turn_id = "unrelated"; },
  "a foreign parent turn": f => { f.records[7].payload.turn_attribution.parent_turn_id = "unrelated"; },
  "a preexisting charge before this build": f => f.records.splice(1, 0, event("token_count", { info: { total_token_usage: counts(1, 0, 0) } })),
  "an unpaused Goal": f => { f.goal.status = "active"; },
  "a foreign Goal": f => { f.goal.objective = "another build"; },
  "a different authorized budget": f => { f.goal.tokenBudget++; },
  "a missing final pause": f => f.records.splice(8, 1),
  "a missing interruption": f => f.records.pop(),
  "model output hidden from the turn projection": f => { f.records.at(-2).payload.role = "assistant"; },
  "user input hidden from the turn projection": f => { f.records.at(-2).payload.role = "user"; },
  "tool work hidden from the turn projection": f => { f.records.at(-2).payload.type = "function_call"; },
  "a billed response in the continuation": f => f.records.splice(-1, 0, usage("tail-response", counts(1, 0, 0), counts(221, 180, 30))),
  "activity after the interruption": f => f.records.push(event("agent_message", { message: "extra" })),
  "a duplicated response": f => { f.records[4].payload.response_id = "r1"; },
  "a charge bound to the wrong turn": f => { f.records[3].payload.turn_id = f.tail.id; },
  "a missing charge": f => f.records.splice(3, 1),
  "a disagreeing thread counter": f => { f.records[5].payload.info.total_token_usage = counts(221, 180, 30); },
  "a disagreeing Goal meter": f => { f.goal.tokensUsed++; },
  "a conflicting settled amount": f => { f.saved.tokens_used--; },
  "a wrong previously recorded fallback": f => { f.saved.usage_source = "thread-token-usage"; },
};

for (const [description, mutate] of Object.entries(mutations)) {
  test("recovery stays unresolved for " + description, async t => {
    const f = fixture(t);
    mutate(f);
    f.persist();
    await assert.rejects(f.executor.recover(f.input, f.saved), { code: "executor_recovery_mismatch" });
    assert.deepEqual(f.calls, ["initialize", "thread/read"]);
    assert.equal(f.receipts.length, 0);
  });
}

for (const kind of ["symlink", "outside native home", "truncated archive"]) {
  test("recovery rejects " + kind + " without a checkpoint", async t => {
    const f = fixture(t);
    if (kind === "truncated archive") writeFileSync(f.thread.path, '{"type":');
    else {
      const outside = path.join(f.base, path.basename(f.thread.path));
      renameSync(f.thread.path, outside);
      if (kind === "symlink") symlinkSync(outside, f.thread.path);
      else f.thread.path = outside;
    }
    await assert.rejects(f.executor.recover(f.input, f.saved), { code: "executor_recovery_mismatch" });
    assert.deepEqual(f.calls, ["initialize", "thread/read"]);
    assert.equal(f.receipts.length, 0);
  });
}
