import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ExecutionCoordinator } from "../scripts/lib/execution-coordinator.mjs";
import { enrollCapability, listCapabilities } from "../scripts/agent-communication/directory.mjs";
import { createGrant, issuePeerToken, mintTaskContext, rootKey, setHostSwitch } from "../scripts/agent-communication/policy.mjs";
import { CALLER, SPECIALIST, communicationFixture, readFixtureDocuments } from "./helpers/agent-communication-fixture.mjs";

// Every process here is started by the test and ended by it. The specialist
// and the hosts are separate operating-system processes, so a lost owner is a
// real process exit, proven to the coordinator the same way as in production.
const HOST = fileURLToPath(new URL("./helpers/agent-communication-host-process.mjs", import.meta.url));
const SPECIALIST_PROCESS = fileURLToPath(new URL("./helpers/agent-communication-specialist-process.mjs", import.meta.url));
const READINESS = { verification: { status: "verified", head: "a".repeat(40) }, run: { updatedAt: "2026-11-16T08:00:00.000Z" } };
const RESERVATION = 10000;

/** Starts a Node process whose stdout is read line by line. */
function start(t, script, args) {
  const child = spawn(process.execPath, [script, ...args], { stdio: ["ignore", "pipe", "inherit"] });
  const queue = [], waiting = [];
  readline.createInterface({ input: child.stdout }).on("line", line => { const next = waiting.shift(); if (next) next(line); else queue.push(line); });
  const exited = new Promise(resolve => child.once("exit", resolve));
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await exited; } });
  const line = () => new Promise((resolve, reject) => {
    if (queue.length) { resolve(queue.shift()); return; }
    const timer = setTimeout(() => reject(new Error(`no output from ${path.basename(script)}`)), 15000);
    waiting.push(value => { clearTimeout(timer); resolve(value); });
  });
  return { child, exited, line, json: async () => JSON.parse(await line()), kill: async () => { child.kill("SIGKILL"); await exited; } };
}

async function setup(t) {
  const fixture = communicationFixture(t);
  const coordinator = new ExecutionCoordinator({ stateRoot: fixture.stateRoot });
  t.after(() => coordinator.close());
  const options = { ...fixture.options, coordinator, readiness: () => READINESS };
  enrollCapability(readFixtureDocuments().descriptor.portable, options);
  const pin = (await listCapabilities(options)).rows[0].descriptor_revision;
  await createGrant({
    caller_agent_id: CALLER.agentId, provider_agent_id: SPECIALIST.agentId, capability_id: "text.summarize-bullets", version_major: 1,
    pinned_descriptor_revision: pin, data_categories: ["user-supplied-text"], quota: { max_calls: 100, window_ms: 600000 },
    deadline_ms: 60000, root_budget: { max_subtasks: 3, max_reserved_tokens: 30000 }, valid_for_ms: 30 * 86400000,
  }, { ...options, actor: "user" });
  const token = issuePeerToken({ agent_id: CALLER.agentId }, options);
  setHostSwitch(true, { ...options, actor: "user" });
  const log = path.join(fixture.parent, "specialist-requests.log");
  fs.writeFileSync(log, "");
  const specialist = start(t, SPECIALIST_PROCESS, [fixture.agents.specialist.project, SPECIALIST.route, log]);
  assert.equal(await specialist.line(), "ready");
  let counter = 0;
  const body = (text, key = `recovery-key-${++counter}`) => ({
    ...structuredClone(readFixtureDocuments().delegationRequest), idempotency_key: key,
    inputs: [{ media_type: "application/json", data_category: "user-supplied-text", data: { text, bullets: 2 } }],
  });
  /** Starts a host process for one operation. */
  const host = (operation, config = {}) => {
    const file = path.join(fixture.parent, `host-${++counter}.json`);
    fs.writeFileSync(file, JSON.stringify({ ...fixture.options, readiness: READINESS, token, operation, ...config }), { mode: 0o600 });
    return start(t, HOST, [file]);
  };
  const mint = () => mintTaskContext({ caller_agent_id: CALLER.agentId, ttl_ms: 300000 }, options);
  const requests = () => fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line));
  const budget = context => { const root = coordinator.getIntent(rootKey(context.root_ref)); return [root.subtasks, root.reserved_tokens, root.consumed_tokens, root.unknown_tokens]; };
  const until = async (condition, label) => {
    const deadline = Date.now() + 10000;
    while (!condition()) { if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`); await new Promise(resolve => setTimeout(resolve, 20)); }
  };
  return { fixture, coordinator, token, host, body, mint, requests, budget, until };
}

test("scenario 9: a host lost with a request in flight leaves an unknown outcome that the next host records and never resends", async t => {
  const { coordinator, host, body, mint, requests, budget, until } = await setup(t);
  const { header, context } = mint();
  const request = body("HOLD. Second sentence.");

  const owner = host("delegate", { contextHeader: header, body: request });
  const { receipt } = await owner.json();
  assert.deepEqual([receipt.state, receipt.created], ["admitted", true]);
  await until(() => requests().length === 1, "the specialist to receive the request");

  // Another host process starts while the owner is alive: its startup
  // reconciliation must leave the live owner and its task alone.
  const observer = host("get", { task_ref: receipt.task_ref });
  assert.equal((await observer.json()).result.state, "dispatching");
  await observer.exited;
  assert.equal(coordinator.claims().filter(claim => claim.detail.executionKind === "peer-http").length, 1);

  await owner.kill();
  // The first communicator call of the next host process reconciles.
  const restarted = host("get", { task_ref: receipt.task_ref });
  const { result } = await restarted.json();
  assert.deepEqual([result.state, result.error.code, result.error.retryable, Object.hasOwn(result, "result")], ["outcome_unknown", "peer_outcome_unknown", false, false]);
  assert.deepEqual(result.usage, { specialist_tokens: null, usage_known: false, reserved_charged: RESERVATION });
  assert.ok(result.timing.dispatched_at && result.timing.finished_at);
  await restarted.exited;
  assert.deepEqual(coordinator.claims(), [], "the dead owner's claim is released");
  assert.deepEqual(budget(context), [1, RESERVATION, 0, RESERVATION], "the reservation stays charged");

  // The caller repeats its request: the recorded task comes back, nothing is sent.
  const repeated = host("delegate-wait", { contextHeader: header, body: request });
  const replay = (await repeated.json()).receipt;
  assert.deepEqual([replay.task_ref, replay.created, replay.state, replay.error.code], [receipt.task_ref, false, "outcome_unknown", "peer_outcome_unknown"]);
  assert.equal((await repeated.json()).result.state, "outcome_unknown");
  await repeated.exited;
  assert.equal(requests().length, 1);

  // The caller and the specialist are free again for a new attempt under a new key.
  const fresh = mint();
  const next = host("delegate-wait", { contextHeader: fresh.header, body: body("Alpha beta. Gamma delta. Epsilon zeta.") });
  assert.equal((await next.json()).receipt.state, "admitted");
  const done = (await next.json()).result;
  assert.deepEqual([done.state, done.result], ["completed", { bullets: ["Alpha beta.", "Gamma delta."] }]);
  assert.equal(requests().length, 2);
});

test("a host lost after admission but before dispatch: the task fails, was never sent and its budget returns", async t => {
  const { coordinator, host, body, mint, requests, budget } = await setup(t);
  const { header, context } = mint();
  const owner = host("delegate", { contextHeader: header, body: body("Alpha beta. Gamma delta."), holdBeforeDispatch: true });
  const { receipt } = await owner.json();
  assert.equal(receipt.state, "admitted");
  assert.deepEqual(budget(context), [1, RESERVATION, 0, 0]);
  await owner.kill();

  const restarted = host("get", { task_ref: receipt.task_ref });
  const { result } = await restarted.json();
  assert.deepEqual([result.state, result.error.code, result.error.reason, result.error.retryable], ["failed", "peer_unavailable", "host_restarted", true]);
  assert.deepEqual([result.timing.dispatched_at, result.usage.reserved_charged], [null, 0]);
  assert.ok(result.timing.admitted_at);
  await restarted.exited;
  assert.deepEqual([requests().length, coordinator.claims().length], [0, 0]);
  assert.deepEqual(budget(context), [0, 0, 0, 0]);
});

test("scenario 10 across processes: two hosts racing on one key dispatch exactly once", async t => {
  const { coordinator, host, body, mint, requests } = await setup(t);
  const { header } = mint();
  const request = body("Alpha beta. Gamma delta. Epsilon zeta.");
  const hosts = [1, 2, 3].map(() => host("delegate-wait", { contextHeader: header, body: request }));
  const answers = await Promise.all(hosts.map(item => item.json()));
  await Promise.all(hosts.map(item => item.exited));
  const receipts = answers.filter(answer => answer.receipt).map(answer => answer.receipt);
  assert.equal(receipts.filter(receipt => receipt.created).length, 1, "exactly one process created the task");
  assert.equal(new Set(receipts.map(receipt => receipt.task_ref)).size, 1);
  for (const answer of answers) if (answer.error) assert.deepEqual(answer.error, { code: "peer_busy", reason: "admission_in_progress" });
  assert.equal(requests().length, 1);
  const [task] = coordinator.listIntents({ kind: "peer-task" });
  assert.deepEqual([coordinator.listIntents({ kind: "peer-task" }).length, task.state, coordinator.claims().length], [1, "completed", 0]);
});
