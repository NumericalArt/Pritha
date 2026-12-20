import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { ExecutionCoordinator } from "../scripts/lib/execution-coordinator.mjs";
import { peerError } from "../scripts/agent-communication/contracts.mjs";
import { admitDelegation, hostSwitch, issuePeerToken, listGrants, mintTaskContext, rootKey, setHostSwitch } from "../scripts/agent-communication/policy.mjs";
import { applyRetention, planRetention } from "../scripts/agent-communication/retention.mjs";
import { payloadDirectory } from "../scripts/agent-communication/artifacts.mjs";
import { taskKey, terminalPatch } from "../scripts/agent-communication/task-projection.mjs";
import { createCommunicator } from "../scripts/agent-communication/service.mjs";
import { COMMANDS, runCommunicationCommand } from "../scripts/agent-communication/cli.mjs";
import { CALLER, SPECIALIST, communicationFixture, readFixtureDocuments } from "./helpers/agent-communication-fixture.mjs";

const DAY = 86400000;
const NOW = Date.now();
const at = offsetMs => new Date(NOW + offsetMs).toISOString();
const verified = () => ({ verification: { status: "verified", head: "a".repeat(40) }, run: { updatedAt: "2026-11-16T08:00:00.000Z" } });
const gate = () => { let open; const promise = new Promise(resolve => { open = resolve; }); return { promise, open }; };

function setup(t) {
  const fixture = communicationFixture(t);
  const options = { ...fixture.options, readiness: verified };
  /** Runs one CLI command in process and returns `{exitCode, result}`. */
  const cli = (argv, extra = {}) => runCommunicationCommand(argv, { ...options, print: () => {}, ...extra });
  const declaration = path.join(fixture.parent, "declaration.json");
  fs.writeFileSync(declaration, JSON.stringify(readFixtureDocuments().descriptor.portable));
  /** Enrolls the specialist the way the user would: plan, then apply with the reviewed lock. */
  const enroll = async () => {
    const planned = await cli(["plan-enroll", declaration]);
    return cli(["enroll", declaration, "--plan-lock", planned.result.plan.plan_lock, "--reviewed-by", "user", "--yes"]);
  };
  const grantArgs = (changes = {}) => {
    const values = { caller: CALLER.agentId, provider: SPECIALIST.agentId, capability: "text.summarize-bullets", categories: "user-supplied-text", "max-reserved-tokens": "30000", "valid-days": "60", ...changes };
    return ["grant", ...Object.entries(values).filter(([, value]) => value !== null).flatMap(([name, value]) => [`--${name}`, value])];
  };
  const grant = async (changes = {}, extra = {}) => {
    const planned = await cli(grantArgs(changes), extra);
    return cli([...grantArgs(changes), "--plan-lock", planned.result.plan.plan_lock, "--approved-by", "user", "--yes"], extra);
  };
  return { fixture, options, cli, declaration, enroll, grantArgs, grant };
}

test("status changes nothing and keeps declared, verified and available apart", async t => {
  const { fixture, options, cli, enroll, grant } = setup(t);
  const empty = await cli(["status"]);
  assert.deepEqual([empty.exitCode, empty.result], [0, {
    command: "status", switch: { enabled: false, state: "never_enabled", changed_at: null },
    capabilities: [], issues: [], grants: [], tokens: [], tasks: { total: 0, by_state: {}, open: [] },
  }]);
  assert.deepEqual(fs.readdirSync(fixture.stateRoot), ["agents"], "a status creates no execution database or private state");
  assert.deepEqual((await cli([])).result, empty.result, "status is the default command");

  assert.equal((await enroll()).result.applied, true);
  const declared = (await cli(["status"])).result.capabilities;
  assert.deepEqual(declared.map(row => [row.agent_id, row.declared, row.evidence.status, row.availability]), [[SPECIALIST.agentId, true, "verified", "unavailable"]]);
  // Unverified evidence and a running process are reported independently.
  await fixture.startAgent("specialist");
  const running = (await cli(["status"], { readiness: () => ({ verification: { status: "unverified", reason: "no-run" } }) })).result.capabilities;
  assert.deepEqual(running.map(row => [row.declared, row.evidence.status, row.evidence.reason, row.availability]), [[true, "unverified", "no-run", "running"]]);

  assert.equal((await grant()).result.applied, true);
  const token = issuePeerToken({ agent_id: CALLER.agentId }, options);
  const full = await cli(["status"]);
  assert.deepEqual(full.result.grants.map(item => [item.caller_agent_id, item.provider_agent_id, item.state, item.pin]), [[CALLER.agentId, SPECIALIST.agentId, "active", "current"]]);
  assert.deepEqual(full.result.tokens.map(item => [item.agent_id, item.state]), [[CALLER.agentId, "live"]]);
  // A changed verification makes the pin stale without touching the grant.
  const later = await cli(["status"], { readiness: () => ({ verification: { status: "verified", head: "b".repeat(40) }, run: { updatedAt: "2026-11-17T08:00:00.000Z" } }) });
  assert.equal(later.result.grants[0].pin, "stale");
  // Nothing private is printed: no token, token hash, binding reference or host path.
  const printed = JSON.stringify([full.result, (await cli(["describe", SPECIALIST.agentId])).result]);
  const tokenRecord = fs.readFileSync(path.join(fixture.stateRoot, "private", "communication", "tokens", `${CALLER.agentId}.json`), "utf8");
  for (const secret of [token, JSON.parse(tokenRecord).token_sha256, "binding:", fixture.parent]) assert.equal(printed.includes(secret), false, secret.slice(0, 12));
  assert.deepEqual(COMMANDS, ["operator-session", "status", "describe", "plan-enroll", "enroll", "grant", "revoke", "disable", "enable", "prune"]);
});

test("an enrollment is written only for the plan the user reviewed", async t => {
  const { fixture, cli, declaration } = setup(t);
  const store = path.join(fixture.memoryRoot, "communication", "enrollments");
  const planned = await cli(["plan-enroll", declaration]);
  assert.deepEqual([planned.exitCode, planned.result.applied, planned.result.plan.agent_id, planned.result.plan.route, planned.result.plan.replaces_existing], [0, false, SPECIALIST.agentId, SPECIALIST.route, false]);
  const lock = planned.result.plan.plan_lock;
  assert.match(lock, /^sha256:[a-f0-9]{64}$/);
  assert.equal((await cli(["plan-enroll", declaration], { now: at(5 * DAY) })).result.plan.plan_lock, lock, "the lock does not depend on when the plan is made");

  const refused = async (argv, error, reason) => {
    const answer = await cli(argv);
    assert.deepEqual([answer.exitCode, answer.result.error, answer.result.reason], [1, error, reason], argv.join(" "));
    assert.equal(fs.existsSync(store), false, "nothing was written");
  };
  assert.equal((await cli(["enroll", declaration, "--plan-lock", lock, "--reviewed-by", "user"])).result.applied, false, "without --yes it stays a plan");
  // `plan-enroll` never writes, whatever flags it is given.
  assert.equal((await cli(["plan-enroll", declaration, "--plan-lock", lock, "--reviewed-by", "user", "--yes"])).result.applied, false);
  assert.equal(fs.existsSync(store), false);
  await refused(["enroll", declaration, "--plan-lock", lock, "--yes"], "communication_user_review_required", undefined);
  await refused(["enroll", declaration, "--plan-lock", lock, "--reviewed-by", "pritha", "--yes"], "communication_user_review_required", undefined);
  await refused(["enroll", declaration, "--reviewed-by", "user", "--yes"], "communication_plan_lock_required", undefined);
  await refused(["enroll", declaration, "--plan-lock", `sha256:${"0".repeat(64)}`, "--reviewed-by", "user", "--yes"], "communication_plan_changed", undefined);
  // The declaration changed after the review: the reviewed lock no longer applies.
  const portable = readFixtureDocuments().descriptor.portable;
  fs.writeFileSync(declaration, JSON.stringify({ ...portable, summary: "Changed after the review." }));
  await refused(["enroll", declaration, "--plan-lock", lock, "--reviewed-by", "user", "--yes"], "communication_plan_changed", undefined);
  fs.writeFileSync(declaration, JSON.stringify({ ...portable, agent_id: "fixture-missing" }));
  await refused(["plan-enroll", declaration], "communication_enrollment_refused", "agent-not-found");
  fs.writeFileSync(declaration, "{not json");
  await refused(["plan-enroll", declaration], "communication_declaration_unreadable", undefined);
  await refused(["plan-enroll"], "communication_option_required", "declaration");

  fs.writeFileSync(declaration, JSON.stringify(portable));
  const applied = await cli(["enroll", declaration, "--plan-lock", lock, "--reviewed-by", "user", "--yes"]);
  assert.deepEqual([applied.exitCode, applied.result.applied], [0, true]);
  assert.deepEqual(fs.readdirSync(store), [`${SPECIALIST.agentId}.json`]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(store, `${SPECIALIST.agentId}.json`), "utf8")).reviewed_by, "user");

  // Replacing needs its own flag, and the plan says so.
  const again = await cli(["plan-enroll", declaration]);
  assert.deepEqual([again.result.plan.replaces_existing, again.result.plan.plan_lock], [true, lock]);
  const exists = await cli(["enroll", declaration, "--plan-lock", lock, "--reviewed-by", "user", "--yes"]);
  assert.deepEqual([exists.exitCode, exists.result.error, exists.result.reason], [1, "communication_enrollment_refused", "enrollment-exists"]);
  assert.equal((await cli(["enroll", declaration, "--plan-lock", lock, "--reviewed-by", "user", "--replace", "--yes"])).result.applied, true);

  const described = await cli(["describe", SPECIALIST.agentId]);
  assert.deepEqual(described.result.capabilities.map(item => [item.capability_id, item.declared, item.evidence.status, item.availability, Object.hasOwn(item.descriptor, "binding_ref")]), [["text.summarize-bullets", true, "verified", "unavailable", false]]);
  assert.deepEqual([(await cli(["describe", CALLER.agentId])).result.error, (await cli(["describe"])).result.error], ["communication_not_enrolled", "communication_option_required"]);
});

test("a grant is issued only with the user's approval of the exact plan, and revoked with a plan first", async t => {
  const { fixture, options, cli, enroll, grantArgs, grant } = setup(t);
  await enroll();
  const grants = () => listGrants(options);
  const planned = await cli(grantArgs());
  assert.deepEqual([planned.exitCode, planned.result.applied, grants().length], [0, false, 0]);
  const { plan } = planned.result;
  assert.deepEqual([plan.terms.version_major, plan.terms.quota, plan.terms.deadline_ms, plan.terms.root_budget, plan.terms.valid_for_ms, plan.tokens_reserved_per_subtask, plan.provider.evidence, plan.existing_active_grants],
    [1, { max_calls: 10, window_ms: 600000 }, 60000, { max_subtasks: 3, max_reserved_tokens: 30000 }, 60 * DAY, 10000, "verified", []]);
  const lock = plan.plan_lock;

  const refused = async (argv, error, reason, extra) => {
    const answer = await cli(argv, extra);
    assert.deepEqual([answer.exitCode, answer.result.error, answer.result.reason], [1, error, reason], argv.join(" "));
    assert.equal(grants().length, 0, "no grant was written");
  };
  const approve = ["--plan-lock", lock, "--approved-by", "user", "--yes"];
  await refused([...grantArgs(), "--plan-lock", lock, "--yes"], "communication_user_approval_required", undefined);
  for (const actor of ["pritha", "factory", "model", "agent"]) await refused([...grantArgs(), "--plan-lock", lock, "--approved-by", actor, "--yes"], "communication_user_approval_required", undefined);
  await refused([...grantArgs(), "--approved-by", "user", "--yes"], "communication_plan_lock_required", undefined);
  // Any change of terms after the review needs a new review.
  await refused([...grantArgs({ "max-calls": "500" }), ...approve], "communication_plan_changed", undefined);
  await refused([...grantArgs({ "max-reserved-tokens": "9000000" }), ...approve], "communication_plan_changed", undefined);
  // So does a change of the provider's evidence between the plan and the approval.
  await refused([...grantArgs(), ...approve], "communication_plan_changed", undefined, { readiness: () => ({ verification: { status: "verified", head: "c".repeat(40) }, run: { updatedAt: "2026-11-18T08:00:00.000Z" } }) });
  // Required and bounded terms.
  for (const name of ["caller", "provider", "capability", "categories", "max-reserved-tokens", "valid-days"]) await refused(grantArgs({ [name]: null }), "communication_option_required", name);
  for (const [name, value] of [["max-calls", "0"], ["max-calls", "ten"], ["valid-days", "400"], ["categories", "A B"], ["window-ms", "999"], ["max-subtasks", "17"], ["deadline-ms", "999999"], ["caller", "../x"]]) await refused(grantArgs({ [name]: value }), "communication_option_invalid", name);
  await refused(grantArgs({ caller: "fixture-missing" }), "communication_caller_unavailable", undefined);
  await refused(grantArgs({ provider: CALLER.agentId }), "communication_provider_unavailable", "not-enrolled");
  // A provider that is not verified can be planned, so the user sees why, but never granted.
  const unverified = { readiness: () => ({ verification: { status: "unverified", reason: "no-run" } }) };
  const weak = await cli(grantArgs(), unverified);
  assert.deepEqual([weak.result.plan.provider.evidence, weak.result.plan.provider.reason], ["unverified", "no-run"]);
  await refused([...grantArgs(), "--plan-lock", weak.result.plan.plan_lock, "--approved-by", "user", "--yes"], "peer_evidence_stale", "provider_not_verified", unverified);
  const wide = await cli(grantArgs({ categories: "user-supplied-text,health-data" }));
  await refused([...grantArgs({ categories: "user-supplied-text,health-data" }), "--plan-lock", wide.result.plan.plan_lock, "--approved-by", "user", "--yes"], "peer_authorization_denied", "data_category");

  const issued = await cli([...grantArgs(), ...approve]);
  assert.deepEqual([issued.exitCode, issued.result.applied, grants().length, grants()[0].issued_by, grants()[0].grant_id], [0, true, 1, "user", issued.result.grant.grant_id]);
  assert.equal(Date.parse(issued.result.grant.expires_at) - Date.parse(issued.result.grant.issued_at), 60 * DAY);
  assert.deepEqual((await cli(grantArgs())).result.plan.existing_active_grants, [issued.result.grant.grant_id]);
  const duplicate = await cli([...grantArgs(), ...approve]);
  assert.deepEqual([duplicate.exitCode, duplicate.result.error, grants().length], [1, "communication_grant_exists", 1]);

  // Revocation: a plan first, then `--yes`; afterwards a new grant can be issued.
  const grantId = issued.result.grant.grant_id;
  assert.deepEqual([(await cli(["revoke", "grant_missing00000000000001"])).result.error, (await cli(["revoke"])).result.error], ["communication_grant_not_found", "communication_grant_not_found"]);
  const revokePlan = await cli(["revoke", grantId]);
  assert.deepEqual([revokePlan.result.applied, revokePlan.result.plan.already_revoked, grants()[0].revoked_at], [false, false, null]);
  const revoked = await cli(["revoke", grantId, "--yes"]);
  assert.deepEqual([revoked.result.applied, typeof revoked.result.grant.revoked_at], [true, "string"]);
  assert.deepEqual((await cli(["status"])).result.grants.map(item => item.state), ["revoked"]);
  assert.equal(mintTaskContext({ caller_agent_id: CALLER.agentId, ttl_ms: 300000 }, { ...options, coordinator: null }), null, "a caller without an active grant gets no context");
  assert.equal((await grant()).result.applied, true);
  assert.deepEqual((await cli(["status"])).result.grants.map(item => item.state).sort(), ["active", "revoked"]);
  assert.ok(fixture);
});

test("rollback: disable refuses new delegations, keeps every record readable, and enable restores them", async t => {
  const { fixture, options, cli, enroll, grant } = setup(t);
  await enroll();
  await grant();
  const coordinator = new ExecutionCoordinator({ stateRoot: fixture.stateRoot });
  const scoped = { ...options, coordinator };
  const communicator = createCommunicator(scoped);
  t.after(async () => { await communicator.idle(); coordinator.close(); });
  const served = await fixture.startAgent("specialist");
  const token = issuePeerToken({ agent_id: CALLER.agentId }, scoped);
  let counter = 0;
  const delegate = () => {
    const { header } = mintTaskContext({ caller_agent_id: CALLER.agentId, ttl_ms: 300000 }, scoped);
    return communicator.delegate({ token, contextHeader: header, body: { ...structuredClone(readFixtureDocuments().delegationRequest), idempotency_key: `rollback-key-${++counter}` } });
  };
  const disabled = { code: "peer_unavailable", reason: "disabled", retryable: true };
  const tasks = () => coordinator.listIntents({ kind: "peer-task" }).length;

  // Delegation is off until the user turns it on.
  await assert.rejects(delegate(), disabled);
  assert.equal(tasks(), 0);
  const plan = await cli(["enable"]);
  assert.deepEqual([plan.result.applied, plan.result.plan.from, plan.result.plan.to, hostSwitch(options).enabled], [false, "never_enabled", "enabled", false]);
  for (const argv of [["enable", "--yes"], ["enable", "--approved-by", "pritha", "--yes"]]) {
    const answer = await cli(argv);
    assert.deepEqual([answer.exitCode, answer.result.error, hostSwitch(options).enabled], [1, "communication_user_approval_required", false]);
  }
  assert.equal((await cli(["enable", "--approved-by", "user"])).result.applied, false, "without --yes it stays a plan");
  const enabled = await cli(["enable", "--approved-by", "user", "--yes"]);
  assert.deepEqual([enabled.result.applied, enabled.result.switch.state], [true, "enabled"]);

  const first = await delegate();
  await communicator.idle();
  assert.equal((await communicator.get({ token, task_ref: first.task_ref })).state, "completed");
  const before = (await cli(["status"], { coordinator })).result;

  // Rollback.
  assert.deepEqual([(await cli(["disable"])).result.applied, hostSwitch(options).enabled], [false, true]);
  const off = await cli(["disable", "--yes"]);
  assert.deepEqual([off.result.applied, off.result.switch.state], [true, "disabled"]);
  await assert.rejects(delegate(), disabled);
  assert.deepEqual([tasks(), served.observed.requests.length], [1, 1], "no task was created and nothing was sent");
  // Existing tasks, discovery and every record stay as they were.
  const kept = await communicator.get({ token, task_ref: first.task_ref });
  assert.deepEqual([kept.state, kept.result], ["completed", { bullets: ["Alpha beta.", "Gamma delta."] }]);
  assert.equal((await communicator.discover({ token, query: { capability_id: "text.summarize-bullets", version_major: 1 } })).candidates.length, 1);
  const after = (await cli(["status"], { coordinator })).result;
  assert.deepEqual([after.capabilities, after.grants, after.tokens, after.tasks], [before.capabilities, before.grants, before.tokens, before.tasks]);
  assert.deepEqual([after.switch.state, after.tasks.total, after.tasks.by_state], ["disabled", 1, { completed: 1 }]);

  // Enable restores delegation.
  await cli(["enable", "--approved-by", "user", "--yes"]);
  const second = await delegate();
  assert.equal(second.state, "admitted");
  await communicator.idle();
  // Below the command line the same rule holds: only the user turns it on, anything may turn it off.
  for (const actor of [undefined, "pritha", "agent"]) assert.throws(() => setHostSwitch(true, { ...options, actor }), { code: "peer_authorization_denied", reason: "enable_requires_user" });
  assert.equal(setHostSwitch(false, options).state, "disabled");
  assert.equal(setHostSwitch(true, { ...options, actor: "user" }).state, "enabled");
  // An unreadable switch is off.
  fs.writeFileSync(path.join(fixture.stateRoot, "private", "communication", "switch.json"), "{broken");
  assert.deepEqual(hostSwitch(options), { enabled: false, state: "unreadable", changed_at: null });
  await assert.rejects(delegate(), disabled);
});

test("prune follows the retention rules, deletes only with --yes and never touches an open task or an unknown outcome", async t => {
  const { fixture, options, cli, enroll, grant } = setup(t);
  assert.deepEqual((await cli(["prune"])).result, { command: "prune", applied: false, plan: null, reason: "no_execution_store" });
  await enroll();
  await grant(); // valid for 60 days
  await cli(["enable", "--approved-by", "user", "--yes"]);
  const coordinator = new ExecutionCoordinator({ stateRoot: fixture.stateRoot });
  const scoped = { ...options, coordinator };
  const communicator = createCommunicator(scoped);
  t.after(async () => { await communicator.idle(); coordinator.close(); });
  let hold = null;
  const served = await fixture.startAgent("specialist", { respond: async data => { if (hold) await hold.promise; return SPECIALIST.respond(data); } });
  const token = issuePeerToken({ agent_id: CALLER.agentId }, scoped);
  let counter = 0;
  const mint = () => mintTaskContext({ caller_agent_id: CALLER.agentId, ttl_ms: 300000 }, scoped);
  const request = text => ({ ...structuredClone(readFixtureDocuments().delegationRequest), idempotency_key: `prune-key-${++counter}`, inputs: [{ media_type: "application/json", data_category: "user-supplied-text", data: { text, bullets: 1 } }] });
  const delegate = async text => {
    const { header, context } = mint();
    return { receipt: await communicator.delegate({ token, contextHeader: header, body: request(text) }), context };
  };
  // A completed task, one whose owner was lost in flight, a root task that
  // never delegated, and a reservation that is still open.
  const done = await delegate("Finished. Second.");
  await communicator.idle();
  hold = gate();
  const lost = await delegate("Lost. Second.");
  while (served.observed.requests.length < 2) await new Promise(resolve => setTimeout(resolve, 10));
  const task = coordinator.getIntentById(lost.receipt.task_ref);
  const [claim] = coordinator.claims();
  coordinator.updateIntent(taskKey(task), terminalPatch("outcome_unknown", { at: new Date().toISOString(), error: peerError("peer_outcome_unknown"), settlement: "unknown" }), task.revision);
  coordinator.reconcileRelease(claim.owner, claim.generation);
  hold.open();
  await communicator.idle();
  mint();
  const open = await admitDelegation({ token, contextHeader: mint().header, body: request("Open. Second.") }, scoped);
  assert.equal(open.intent.state, "reserved");

  const contextDirectory = path.join(fixture.stateRoot, "private", "communication", "contexts");
  const inputs = () => fs.readdirSync(payloadDirectory("input", options)).filter(name => name.endsWith(".json")).length;
  const results = () => (fs.existsSync(payloadDirectory("result", options)) ? fs.readdirSync(payloadDirectory("result", options)).filter(name => name.endsWith(".json")).length : 0);
  const records = () => [coordinator.listIntents({ kind: "peer-task" }).length, coordinator.listIntents({ kind: "peer-root" }).length, inputs(), results(), fs.readdirSync(contextDirectory).length];
  assert.deepEqual(records(), [3, 4, 2, 1, 4]);
  const run = (argv, offset) => cli(argv, { coordinator, now: at(offset) });
  const counts = plan => [plan.payloads.delete, plan.contexts.delete, plan.tasks.delete, plan.roots.delete];

  // While the contexts are alive and inside every retention period, nothing is planned.
  const live = (await run(["prune"], 60000)).result.plan;
  assert.deepEqual([counts(live), live.tasks.keep, live.roots.keep, live.contexts.keep], [[0, 0, 0, 0], { within_retention: 1, outcome_unknown: 1, open: 1 }, { has_tasks: 3, context_active: 1 }, 4]);
  // An expired context is kept for another 24 hours.
  const hour = (await run(["prune"], 3600000)).result.plan;
  assert.deepEqual([counts(hour), hour.roots.keep, hour.contexts.keep], [[0, 0, 0, 0], { has_tasks: 3, within_retention: 1 }, 4]);

  // After 40 days payloads, contexts and the root without tasks are due; the
  // finished task record waits for its still active grant.
  const mid = (await run(["prune"], 40 * DAY)).result;
  assert.deepEqual([mid.applied, counts(mid.plan), mid.plan.tasks.keep, mid.plan.roots.keep], [false, [2, 4, 0, 1], { grant_active: 1, outcome_unknown: 1, open: 1 }, { has_tasks: 3 }]);
  assert.deepEqual(records(), [3, 4, 2, 1, 4], "a plan deletes nothing");
  const applied = (await run(["prune", "--yes"], 40 * DAY)).result;
  assert.deepEqual([applied.applied, applied.deleted], [true, { payloads: 2, tasks: 0, roots: 1, contexts: 4 }]);
  assert.deepEqual(records(), [3, 3, 1, 0, 0]);

  // The grant has expired after 70 days, but a task whose context is still live is kept.
  fs.writeFileSync(path.join(contextDirectory, `${done.context.context_id}.json`), JSON.stringify({ ...done.context, issued_at: at(70 * DAY - 60000), expires_at: at(70 * DAY + 120000) }), { mode: 0o600 });
  const guarded = (await run(["prune"], 70 * DAY)).result.plan;
  assert.deepEqual([counts(guarded), guarded.tasks.keep, guarded.roots.keep], [[0, 0, 0, 0], { context_active: 1, outcome_unknown: 1, open: 1 }, { has_tasks: 3 }]);
  // Once that context has expired the finished task and its root go.
  const late = (await run(["prune", "--yes"], 71 * DAY)).result;
  assert.deepEqual([late.deleted, late.plan.tasks.keep, late.plan.roots.keep], [{ payloads: 0, tasks: 1, roots: 1, contexts: 0 }, { outcome_unknown: 1, open: 1 }, { has_tasks: 2 }]);
  assert.deepEqual(records(), [2, 2, 1, 0, 1]);
  assert.equal(coordinator.getIntentById(done.receipt.task_ref), null);
  assert.equal(coordinator.getIntent(rootKey(done.context.root_ref)), null);

  // Years later the unknown outcome and the open reservation still stand, with
  // their roots and the unknown task's input; the audit trail names the deleted task.
  const years = (await run(["prune", "--yes"], 1000 * DAY)).result;
  assert.deepEqual([years.deleted, records()], [{ payloads: 0, tasks: 0, roots: 0, contexts: 1 }, [2, 2, 1, 0, 0]]);
  assert.deepEqual([coordinator.getIntentById(lost.receipt.task_ref).state, coordinator.getIntentById(open.intent.id).state], ["outcome_unknown", "reserved"]);
  assert.ok(coordinator.getIntent(rootKey(lost.context.root_ref)));
  assert.ok(coordinator.events(0).some(event => event.executionId === done.receipt.task_ref));
  assert.ok(years.plan.not_pruned.includes("coordinator events"));

  // Applying needs an explicit yes, also below the command line.
  assert.throws(() => applyRetention({ ...scoped, now: at(1000 * DAY) }), { message: "communication_confirmation_required" });
  // A task listing at its bound could hide an owner: payloads and roots are then left alone.
  const old = { kind: "peer-task", state: "completed", grant_id: "grant_gone", context_id: "ctx_gone", root_ref: "root_gone", finishedAt: at(0), updatedAt: at(0) };
  const crowded = { listIntents: ({ kind }) => (kind === "peer-task" ? Array.from({ length: 1000 }, (_, index) => ({ ...old, id: index.toString(16).padStart(64, "0") })) : [{ kind: "peer-root", id: "e".repeat(64), root_ref: "root_other", updatedAt: at(0) }]) };
  const bounded = planRetention({ ...options, coordinator: crowded, now: at(1000 * DAY) });
  assert.deepEqual([bounded.payloads, bounded.tasks.delete.length, bounded.tasks.truncated, bounded.roots], [{ refused: "too_many_tasks" }, 1000, true, { delete: [], keep: {}, refused: "too_many_tasks" }]);
});

test("the command is reachable through pritha.mjs and refuses unknown subcommands", t => {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pritha-communication-cli-")));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  for (const name of ["root", "state", "children"]) fs.mkdirSync(path.join(parent, name));
  const env = { ...process.env, PRITHA_ROOT: path.join(parent, "root"), TECHSCOPE_ROOT: path.join(parent, "root"), PRITHA_STATE_ROOT: path.join(parent, "state"), PRITHA_AGENT_PARENT: path.join(parent, "children") };
  const run = (...args) => spawnSync(process.execPath, ["scripts/pritha.mjs", ...args], { cwd: path.resolve("."), encoding: "utf8", env, timeout: 30000 });
  const status = run("communication", "status");
  assert.equal(status.status, 0, status.stderr);
  assert.deepEqual([JSON.parse(status.stdout).command, JSON.parse(status.stdout).switch.state], ["status", "never_enabled"]);
  const unknown = run("communication", "grant-everything");
  assert.deepEqual([unknown.status, JSON.parse(unknown.stdout).error], [1, "communication_command_unknown"]);
  // A mutation without --yes is a plan and exits successfully; nothing is stored.
  const disable = run("communication", "disable");
  assert.deepEqual([disable.status, JSON.parse(disable.stdout).applied], [0, false]);
  assert.deepEqual(fs.readdirSync(path.join(parent, "state")), []);
  assert.match(run("help").stdout, /communication grant --caller <agent-id> --provider <agent-id>/);
});

test("local owner sessions expire and a new session revokes its predecessor", async t=>{
  const {fixture,cli}=setup(t);
  const {hasOperatorSession}=await import("../scripts/lib/operator-session.mjs");
  const one=await cli(["operator-session"]),two=await cli(["operator-session"]);
  const root=fixture.options.stateRoot;
  assert.equal(hasOperatorSession(root,"Operator "+one.result.credential),false);
  assert.equal(hasOperatorSession(root,"Bearer "+two.result.credential),false);
  assert.equal(hasOperatorSession(root,"Operator "+two.result.credential),true);
  const file=path.join(root,"private","operator","browser-session.json"),stored=JSON.parse(fs.readFileSync(file));
  assert.ok(!JSON.stringify(stored).includes(two.result.credential));
  fs.writeFileSync(file,JSON.stringify({...stored,expiresAt:Date.now()-1}));assert.equal(hasOperatorSession(root,"Operator "+two.result.credential),false);
});
