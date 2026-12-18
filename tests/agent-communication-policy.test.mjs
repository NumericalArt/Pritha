import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { ExecutionCoordinator } from "../scripts/lib/execution-coordinator.mjs";
import { enrollCapability, listCapabilities } from "../scripts/agent-communication/directory.mjs";
import { sha256Hex } from "../scripts/agent-communication/contracts.mjs";
import {
  CONTEXT_HEADER, admitDelegation, createGrant, issuePeerToken, listGrants, mintTaskContext, revokeGrant, revokePeerToken,
  rootCharged, rootKey, settleRootBudget, verifyPeerToken, verifyTaskContext,
} from "../scripts/agent-communication/policy.mjs";
import { CALLER, SPECIALIST, communicationFixture, readFixtureDocuments } from "./helpers/agent-communication-fixture.mjs";

const NOW = Date.now();
const at = offsetMs => new Date(NOW + offsetMs).toISOString();
const HEAD = "a".repeat(40);
const verified = (head = HEAD) => () => ({ verification: { status: "verified", head }, run: { updatedAt: "2026-11-16T08:00:00.000Z" } });
const denied = reason => ({ code: "peer_authorization_denied", reason });
const policyUrl = pathToFileURL(path.resolve("scripts/agent-communication/policy.mjs")).href;
const coordinatorUrl = pathToFileURL(path.resolve("scripts/lib/execution-coordinator.mjs")).href;

async function setup(t, { grant: grantChanges = {} } = {}) {
  const fixture = communicationFixture(t);
  const coordinator = new ExecutionCoordinator({ stateRoot: fixture.stateRoot });
  t.after(() => coordinator.close());
  const options = { ...fixture.options, coordinator, now: at(0), readiness: verified(), observeRuntime: () => ({ state: "running" }) };
  enrollCapability(readFixtureDocuments().descriptor.portable, options);
  const pin = (await listCapabilities(options)).rows[0].descriptor_revision;
  const terms = (changes = {}) => ({
    caller_agent_id: CALLER.agentId, provider_agent_id: SPECIALIST.agentId, capability_id: "text.summarize-bullets", version_major: 1,
    pinned_descriptor_revision: pin, data_categories: ["user-supplied-text"], quota: { max_calls: 10, window_ms: 600000 },
    deadline_ms: 60000, root_budget: { max_subtasks: 3, max_reserved_tokens: 30000 }, valid_for_ms: 30 * 86400000, ...changes,
  });
  const grant = await createGrant(terms(grantChanges), { ...options, actor: "user" });
  const token = issuePeerToken({ agent_id: CALLER.agentId }, options);
  const mint = (extra = {}) => mintTaskContext({ caller_agent_id: CALLER.agentId, ttl_ms: 300000 }, { ...options, ...extra });
  const body = (changes = {}) => ({ ...structuredClone(readFixtureDocuments().delegationRequest), ...changes });
  return { fixture, coordinator, options, pin, terms, grant, token, mint, body };
}
const tasks = coordinator => coordinator.listIntents({ kind: "peer-task" });

test("peer tokens and task contexts are host-issued, stored as hashes and bound to one caller", async t => {
  const { fixture, coordinator, options, token, mint } = await setup(t);
  assert.deepEqual(verifyPeerToken(token, options), { caller_agent_id: CALLER.agentId });
  const tokenFile = path.join(fixture.stateRoot, "private", "communication", "tokens", `${CALLER.agentId}.json`);
  assert.equal(fs.statSync(tokenFile).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(tokenFile, "utf8").includes(token), false);
  for (const bad of [undefined, "", "x".repeat(64), "0".repeat(64)]) assert.throws(() => verifyPeerToken(bad, options), denied("token_invalid"));

  const { header, context } = mint();
  assert.equal(CONTEXT_HEADER, "x-pritha-task-context");
  assert.equal(context.caller_agent_id, CALLER.agentId);
  assert.deepEqual(context.root_budget, { max_subtasks: 3, max_reserved_tokens: 30000 });
  const contextFile = path.join(fixture.stateRoot, "private", "communication", "contexts", `${context.context_id}.json`);
  assert.equal(fs.readFileSync(contextFile, "utf8").includes(header.split(".")[1]), false, "only the hash is stored");
  assert.deepEqual(verifyTaskContext(header, CALLER.agentId, options), context);
  const root = coordinator.getIntent(rootKey(context.root_ref));
  assert.deepEqual([root.kind, root.subtasks, root.max_subtasks, root.reserved_tokens], ["peer-root", 0, 3, 0]);
  assert.throws(() => verifyTaskContext(undefined, CALLER.agentId, options), denied("context_missing"));
  assert.throws(() => verifyTaskContext(`${context.context_id}.${"0".repeat(64)}`, CALLER.agentId, options), denied("context_invalid"));
  assert.throws(() => verifyTaskContext("ctx_bad", CALLER.agentId, options), denied("context_invalid"));
  assert.throws(() => verifyTaskContext(header, SPECIALIST.agentId, options), denied("context_other_caller"));
  assert.throws(() => verifyTaskContext(header, CALLER.agentId, { ...options, now: at(300001) }), denied("context_expired"));
  // A caller without an active grant gets no context, so it cannot delegate.
  assert.equal(mintTaskContext({ caller_agent_id: SPECIALIST.agentId, ttl_ms: 300000 }, options), null);
  assert.throws(() => mintTaskContext({ caller_agent_id: CALLER.agentId, ttl_ms: 300001 }, options), denied("context_ttl_invalid"));

  // Revocation and a changed Contract end the token.
  const second = issuePeerToken({ agent_id: CALLER.agentId }, options);
  assert.throws(() => verifyPeerToken(token, options), denied("token_invalid"), "a new token replaces the old one");
  fs.appendFileSync(fixture.agents.caller.contractPath, "- Note: revised.\n");
  assert.throws(() => verifyPeerToken(second, options), denied("contract_changed"));
  assert.ok(revokePeerToken(CALLER.agentId, options));
  assert.throws(() => verifyPeerToken(second, options), denied("token_revoked"));
  assert.throws(() => issuePeerToken({ agent_id: "fixture-missing" }, options), denied("contract_not_accepted"));
});

test("a grant comes only from an explicit user decision within the provider's declared terms", async t => {
  const { fixture, options, terms, grant, token, mint, body } = await setup(t);
  for (const actor of [undefined, "pritha", "factory", "model", "agent"]) await assert.rejects(createGrant(terms(), { ...options, actor }), denied("grant_requires_user"));
  await assert.rejects(createGrant(terms({ pinned_descriptor_revision: `sha256:${"0".repeat(64)}` }), { ...options, actor: "user" }), { code: "peer_evidence_stale", reason: "pin_not_current" });
  await assert.rejects(createGrant(terms(), { ...options, actor: "user", readiness: () => ({ verification: { status: "unverified" } }) }), { code: "peer_evidence_stale", reason: "provider_not_verified" });
  await assert.rejects(createGrant(terms({ data_categories: ["health-data"] }), { ...options, actor: "user" }), denied("data_category"));
  await assert.rejects(createGrant(terms({ deadline_ms: 120000 }), { ...options, actor: "user" }), denied("deadline_above_limit"));
  await assert.rejects(createGrant(terms({ version_major: 2 }), { ...options, actor: "user" }), { code: "peer_version_mismatch" });
  await assert.rejects(createGrant(terms({ provider_agent_id: CALLER.agentId }), { ...options, actor: "user" }), denied("provider_not-enrolled"));
  assert.equal(grant.issued_by, "user");
  assert.deepEqual(listGrants(options), [grant]);

  // Factory authority is not a grant: a stored record not issued by the user is ignored.
  const directory = path.join(fixture.stateRoot, "private", "communication", "grants");
  const planted = { ...grant, grant_id: "grant_planted0000000000001", issued_by: "pritha", capability_id: "text.other" };
  fs.writeFileSync(path.join(directory, `${planted.grant_id}.json`), JSON.stringify(planted));
  assert.deepEqual(listGrants(options), [grant]);
  const { header } = mint();
  await assert.rejects(admitDelegation({ token, contextHeader: header, body: body({ capability_ref: { capability_id: "text.other", version_major: 1 } }) }, options), denied("no_grant"));

  const revoked = revokeGrant(grant.grant_id, options);
  assert.equal(revoked.revoked_at, at(0));
  assert.deepEqual(listGrants(options), [revoked]);
  await assert.rejects(admitDelegation({ token, contextHeader: header, body: body() }, options), denied("grant_revoked"));
  assert.equal(revokeGrant("grant_missing00000000000001", options), null);
});

test("every admission refusal happens before the executor and leaves no task", async t => {
  const { fixture, coordinator, options, terms, token, mint, body } = await setup(t);
  const served = await fixture.startAgent("specialist");
  // A second caller with its own grant and context.
  fixture.addAgent("other", { ...CALLER, agentId: "fixture-other-caller", folder: "other-caller" });
  await createGrant(terms({ caller_agent_id: "fixture-other-caller" }), { ...options, actor: "user" });
  const otherContext = mintTaskContext({ caller_agent_id: "fixture-other-caller", ttl_ms: 300000 }, options).header;
  const { header } = mint();
  const admit = (changes = {}, request = {}, extra = {}) => admitDelegation({ token, contextHeader: header, body: body(request), ...changes }, { ...options, ...extra });
  const part = (data, category = "user-supplied-text") => ({ inputs: [{ media_type: "application/json", data_category: category, data }] });
  const cases = [
    [admit({ token: "0".repeat(64) }), denied("token_invalid")],
    [admit({ contextHeader: undefined }), denied("context_missing")],
    [admit({ contextHeader: otherContext }), denied("context_other_caller")],
    [admit({}, { caller_agent_id: CALLER.agentId }), { code: "peer_input_invalid", reason: "host_owned_field:caller_agent_id" }],
    [admit({}, { inputs: [{ ...body().inputs[0], grant_id: "grant_x" }] }), { code: "peer_input_invalid", reason: "host_owned_field:grant_id" }],
    [admit({}, { root_budget: { max_subtasks: 16 } }), { code: "peer_input_invalid", reason: "host_owned_field:root_budget" }],
    [admit({}, { capability_ref: { capability_id: "text.other", version_major: 1 } }), denied("no_grant")],
    [admit({}, { capability_ref: { capability_id: "text.summarize-bullets", version_major: 2 } }), { code: "peer_version_mismatch" }],
    [admit({}, part({ text: "One.", bullets: 1 }, "health-data")), denied("data_category")],
    [admit({}, part({ text: "One." })), { code: "peer_input_invalid", reason: "input_schema" }],
    [admit({}, {}, { readiness: verified("b".repeat(40)) }), { code: "peer_evidence_stale" }],
    [admit({}, {}, { readiness: () => ({ verification: { status: "stale" } }) }), { code: "peer_evidence_stale" }],
  ];
  for (const [index, [promise, expected]] of cases.entries()) await assert.rejects(promise, expected, `case ${index}`);
  assert.deepEqual(tasks(coordinator), []);
  assert.equal(served.observed.requests.length, 0, "the specialist never received input");
  assert.equal(coordinator.claims().length, 0);
});

test("an expired grant is refused while the task context is still valid", async t => {
  const { options, token, mint, body } = await setup(t, { grant: { valid_for_ms: 60000 } });
  const { header } = mint();
  await assert.rejects(admitDelegation({ token, contextHeader: header, body: body() }, { ...options, now: at(120000) }), denied("grant_expired"));
});

test("admission reserves the task, the root budget and the quota in one step; a replay is free", async t => {
  const { coordinator, options, grant, token, mint, body } = await setup(t);
  const { header, context } = mint();
  const admit = request => admitDelegation({ token, contextHeader: header, body: body(request) }, options);
  const first = await admit();
  assert.equal(first.created, true);
  assert.equal(first.intent.state, "reserved");
  assert.deepEqual([first.envelope.caller_agent_id, first.envelope.receiver_agent_id, first.envelope.grant_ref, first.envelope.depth, first.envelope.deadline_ms, first.envelope.root_ref],
    [CALLER.agentId, SPECIALIST.agentId, grant.grant_id, 1, 30000, context.root_ref]);
  assert.equal(first.envelope.budget_reservation_ref, sha256Hex(rootKey(context.root_ref)));
  assert.equal(first.intent.id, sha256Hex(`peer:${CALLER.agentId}:${context.root_ref}:fixture-key-0001`));
  const root = () => coordinator.getIntent(rootKey(context.root_ref));
  assert.deepEqual([root().subtasks, root().reserved_tokens], [1, 10000]);

  // Replay: same task, no new charge. Same key with another payload: conflict.
  const replay = await admit();
  assert.deepEqual([replay.created, replay.intent.id, root().subtasks], [false, first.intent.id, 1]);
  await assert.rejects(admit({ goal: "Something else." }), { code: "peer_idempotency_conflict" });
  // One active delegation per caller; the refusal charges nothing.
  await assert.rejects(admit({ idempotency_key: "fixture-key-0002" }), { code: "peer_busy", reason: "caller_concurrency" });
  assert.deepEqual([root().subtasks, root().reserved_tokens, tasks(coordinator).length], [1, 10000, 1]);
  // The deadline never exceeds the grant.
  coordinator.updateIntent(`peer:${CALLER.agentId}:${context.root_ref}:fixture-key-0001`, { state: "completed" });
  const long = await admit({ idempotency_key: "fixture-key-0003", deadline_ms: 180000 });
  assert.equal(long.envelope.deadline_ms, 60000);
  coordinator.updateIntent(`peer:${CALLER.agentId}:${context.root_ref}:fixture-key-0003`, { state: "completed" });

  // Settlement: measured releases the rest, unknown keeps the reservation, both idempotent.
  settleRootBudget(first.intent, { outcome: "measured", tokens: 1200 }, options);
  settleRootBudget(first.intent, { outcome: "measured", tokens: 1200 }, options);
  assert.deepEqual([root().reserved_tokens, root().consumed_tokens], [10000, 1200]);
  settleRootBudget(long.intent, { outcome: "unknown" }, options);
  assert.deepEqual([root().reserved_tokens, root().unknown_tokens, rootCharged(root())], [10000, 10000, 11200]);
  // Three subtasks used: the root is exhausted.
  const third = await admit({ idempotency_key: "fixture-key-0004" });
  coordinator.updateIntent(`peer:${CALLER.agentId}:${context.root_ref}:fixture-key-0004`, { state: "rejected" });
  await assert.rejects(admit({ idempotency_key: "fixture-key-0005" }), { code: "peer_budget_exhausted", reason: "root_subtasks" });
  // A task rejected before dispatch returns its subtask and tokens.
  settleRootBudget(third.intent, { outcome: "released" }, options);
  assert.deepEqual([root().subtasks, root().reserved_tokens], [2, 10000]);
  assert.ok(await admit({ idempotency_key: "fixture-key-0005" }));
  assert.throws(() => settleRootBudget(third.intent, { outcome: "measured" }, options), /communication_settlement_invalid/);
});

test("measured overruns and the grant quota exhaust admission", async t => {
  const { coordinator, options, token, mint, body } = await setup(t, { grant: { quota: { max_calls: 3, window_ms: 600000 } } });
  const run = async (header, key) => {
    const admitted = await admitDelegation({ token, contextHeader: header, body: body({ idempotency_key: key }) }, options);
    coordinator.updateIntent(`peer:${CALLER.agentId}:${admitted.envelope.root_ref}:${key}`, { state: "completed" });
    return admitted;
  };
  const first = mint();
  const used = await run(first.header, "fixture-key-0001");
  settleRootBudget(used.intent, { outcome: "measured", tokens: 25000 }, options);
  await assert.rejects(run(first.header, "fixture-key-0002"), { code: "peer_budget_exhausted", reason: "root_tokens" });
  const second = mint();
  await run(second.header, "fixture-key-0003");
  await run(second.header, "fixture-key-0004");
  await assert.rejects(run(second.header, "fixture-key-0005"), { code: "peer_budget_exhausted", reason: "quota" });
  // Outside the window the quota is free again.
  const later = { ...options, now: at(700000) };
  const third = mintTaskContext({ caller_agent_id: CALLER.agentId, ttl_ms: 300000 }, later);
  assert.equal((await admitDelegation({ token, contextHeader: third.header, body: body({ idempotency_key: "fixture-key-0006" }) }, later)).created, true);
});

test("concurrent admissions from separate processes reserve one task and charge the root once", async t => {
  const { fixture, coordinator, token, mint, options } = await setup(t);
  const { header, context } = mint();
  const request = readFixtureDocuments().delegationRequest;
  const script = index => `import {ExecutionCoordinator} from ${JSON.stringify(coordinatorUrl)};import {admitDelegation} from ${JSON.stringify(policyUrl)};
    const coordinator=new ExecutionCoordinator({stateRoot:${JSON.stringify(fixture.stateRoot)}});
    try{const r=await admitDelegation({token:${JSON.stringify(token)},contextHeader:${JSON.stringify(header)},body:${JSON.stringify({ ...request, idempotency_key: `fixture-race-000${index}` })}},
      {root:${JSON.stringify(options.root)},stateRoot:${JSON.stringify(options.stateRoot)},agentParent:${JSON.stringify(options.agentParent)},coordinator,now:${JSON.stringify(options.now)},
       readiness:()=>({verification:{status:"verified",head:"${HEAD}"},run:{updatedAt:"2026-11-16T08:00:00.000Z"}}),observeRuntime:()=>({state:"running"})});
      console.log(r.created?"admitted":"replayed");}catch(e){console.log(e.code+":"+(e.reason||""));}finally{coordinator.close();}`;
  const run = index => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script(index)], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", chunk => { out += chunk; });
    child.stderr.on("data", chunk => { err += chunk; });
    child.on("error", reject);
    child.on("exit", code => (code === 0 ? resolve(out.trim()) : reject(new Error(err))));
  });
  const results = await Promise.all([1, 2, 3, 4, 5].map(run));
  assert.equal(results.filter(row => row === "admitted").length, 1, results.join(","));
  assert.equal(results.filter(row => row === "peer_busy:caller_concurrency").length, 4, results.join(","));
  const root = coordinator.getIntent(rootKey(context.root_ref));
  assert.deepEqual([root.subtasks, root.reserved_tokens, root.revision], [1, 10000, 2]);
  assert.equal(tasks(coordinator).length, 1);
});

test("each admission layer holds on its own: grant major, grant categories and verified evidence", async t => {
  const { fixture, coordinator, options, grant, token, mint, body } = await setup(t);
  const { header } = mint();
  const directory = path.join(fixture.stateRoot, "private", "communication", "grants");
  const plant = (changes) => {
    const forged = { ...grant, grant_id: `grant_forged${String(Math.random()).slice(2, 18).padEnd(16, "0")}`, ...changes };
    fs.writeFileSync(path.join(directory, `${forged.grant_id}.json`), JSON.stringify(forged));
    return forged;
  };
  const admit = (request = {}, extra = {}) => admitDelegation({ token, contextHeader: header, body: body(request) }, { ...options, ...extra });
  revokeGrant(grant.grant_id, options);

  // A grant pinned to an unverified revision never admits.
  const unverified = { ...options, readiness: () => ({ verification: { status: "unverified" } }) };
  const unverifiedPin = (await listCapabilities(unverified)).rows[0].descriptor_revision;
  const pinnedUnverified = plant({ pinned_descriptor_revision: unverifiedPin });
  await assert.rejects(admit({}, unverified), { code: "peer_evidence_stale" });
  revokeGrant(pinnedUnverified.grant_id, options);

  // The provider declares two categories; the grant allows one.
  const portable = { ...readFixtureDocuments().descriptor.portable, data_categories: ["user-supplied-text", "public-text"] };
  enrollCapability(portable, { ...options, replace: true });
  const pin = (await listCapabilities(options)).rows[0].descriptor_revision;
  const narrow = plant({ pinned_descriptor_revision: pin, data_categories: ["user-supplied-text"] });
  const publicPart = { inputs: [{ media_type: "application/json", data_category: "public-text", data: { text: "One. Two.", bullets: 1 } }] };
  await assert.rejects(admit(publicPart), denied("data_category"));
  revokeGrant(narrow.grant_id, options);

  // A major-1 grant does not admit a major-2 request, even if the provider moved to 2.
  enrollCapability({ ...portable, capability_version: "2.0.0" }, { ...options, replace: true });
  const pin2 = (await listCapabilities(options)).rows[0].descriptor_revision;
  plant({ pinned_descriptor_revision: pin2, version_major: 1 });
  await assert.rejects(admit({ capability_ref: { capability_id: "text.summarize-bullets", version_major: 2 } }), { code: "peer_version_mismatch" });
  assert.deepEqual(tasks(coordinator), []);
});
