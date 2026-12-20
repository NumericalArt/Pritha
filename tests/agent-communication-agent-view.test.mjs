// What an agent card says about communication between agents (plan step S14).
// Every test runs in a temporary instance with synthetic agents; nothing here
// starts a live agent or calls a model.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ExecutionCoordinator } from "../scripts/lib/execution-coordinator.mjs";
import { contractCommunicationMode, contractCommunicationRoles, enrollCapability, grantState, listCapabilities } from "../scripts/agent-communication/directory.mjs";
import { createGrant, issuePeerToken, listGrants, mintTaskContext, revokeGrant, setHostSwitch } from "../scripts/agent-communication/policy.mjs";
import { createCommunicator } from "../scripts/agent-communication/service.mjs";
import { callerEligibility } from "../scripts/agent-communication/host.mjs";
import { MAX_CARD_GRANTS, MAX_CARD_TASKS, TASK_SCAN_LIMIT, agentCommunicationViews, withAgentCommunication } from "../scripts/agent-communication/agent-view.mjs";
import ts from "../interfaces/control-center/node_modules/typescript/lib/typescript.js";
import { CALLER, SPECIALIST, communicationFixture, communicationLines, readFixtureDocuments } from "./helpers/agent-communication-fixture.mjs";

const SUMMARIZE = "text.summarize-bullets@1";
const PORTABLE = readFixtureDocuments().descriptor.portable;
const DAY = 86400000;
const verified = (head = "a".repeat(40)) => () => ({ verification: { status: "verified", head, reason: "current" }, run: { updatedAt: "2026-11-16T08:00:00.000Z" } });
const unverified = reason => () => ({ verification: { status: "unverified", reason } });
const running = () => ({ state: "running" });
const stopped = () => ({ state: "unavailable" });
/** Every file below a directory with its size and time, so a test can show that a read changed nothing. */
function tree(directory) {
  return fs.readdirSync(directory, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
    .map(entry => { const file = path.join(entry.parentPath, entry.name); return `${path.relative(directory, file)} ${fs.statSync(file).mtimeMs} ${fs.statSync(file).size}`; }).sort();
}

/** A temporary instance with the fixture specialist (a Contract without the
 * A2A section) and caller (role `client`); nothing is enrolled or granted. */
function setup(t) {
  const fixture = communicationFixture(t);
  const options = { ...fixture.options, readiness: verified(), observeRuntime: running };
  const view = async (agentId, extra = {}) => (await agentCommunicationViews({ ...options, ...extra })).get(agentId);
  const enroll = () => enrollCapability(PORTABLE, fixture.options);
  /** Adds another agent with the specialist's product, optionally enrolled for `change`. */
  const provide = (agentId, change = null, contractLines = undefined) => {
    fixture.addAgent(agentId, { ...SPECIALIST, agentId, name: agentId, folder: agentId, contractLines });
    return change && enrollCapability({ ...PORTABLE, agent_id: agentId, ...change }, fixture.options);
  };
  /** A grant as the user issues it, pinned to the provider's descriptor at that moment. */
  const grant = async (changes = {}, extra = {}) => {
    const provider = changes.provider_agent_id || SPECIALIST.agentId;
    const pin = (await listCapabilities({ ...options, ...extra })).rows.find(row => row.agent_id === provider).descriptor_revision;
    return createGrant({
      caller_agent_id: CALLER.agentId, provider_agent_id: provider, capability_id: "text.summarize-bullets", version_major: 1,
      pinned_descriptor_revision: pin, data_categories: ["user-supplied-text"], quota: { max_calls: 100, window_ms: 600000 },
      deadline_ms: 60000, root_budget: { max_subtasks: 3, max_reserved_tokens: 30000 }, valid_for_ms: 30 * DAY, ...changes,
    }, { ...options, ...extra, actor: "user" });
  };
  const enable = () => setHostSwitch(true, { ...fixture.options, actor: "user" });
  return { fixture, options, view, enroll, provide, grant, enable };
}

test("an instance where no agent has a role, an enrollment or a grant has no view, and reading creates nothing", async t => {
  const { fixture, options } = setup(t);
  // Without the caller's Contract only the specialist is left, whose Contract has no A2A section.
  fs.rmSync(fixture.agents.caller.contractPath);
  fs.rmSync(fixture.agents.caller.outcomePath);
  const asked = { readiness: 0, runtime: 0 };
  const before = tree(fixture.parent);
  const views = await agentCommunicationViews({ ...options, readiness: () => { asked.readiness++; return verified()(); }, observeRuntime: () => { asked.runtime++; return running(); } });
  assert.equal(views.size, 0);
  assert.deepEqual(asked, { readiness: 0, runtime: 0 }, "nothing is verified or observed for such an instance");
  assert.deepEqual(tree(fixture.parent), before);
  assert.deepEqual(fs.readdirSync(fixture.stateRoot), ["agents"], "no private state and no execution database appear");

  // The cards of such an instance come back as they were.
  const cards = [{ id: "one", identity: { agentId: SPECIALIST.agentId, status: "identified" }, resultReadiness: verified()() }];
  const result = await withAgentCommunication(cards, options);
  assert.equal(result.issue, null);
  assert.equal(result.cards[0], cards[0]);
  assert.equal(Object.hasOwn(result.cards[0], "communication"), false);
});

test("any one of the three is enough for a view: an enrollment alone, and grants alone", async t => {
  const { fixture, options, enroll, grant } = setup(t);
  enroll();
  const issued = await grant();
  // No agent declares a role: the caller's Contract is gone, the specialist's has no section.
  fs.rmSync(fixture.agents.caller.contractPath);
  fs.rmSync(fixture.agents.caller.outcomePath);
  revokeGrant(issued.grant_id, fixture.options);
  fs.renameSync(path.join(fixture.stateRoot, "private", "communication", "grants", `${issued.grant_id}.json`), path.join(fixture.parent, "grant.json"));
  const enrolledOnly = await agentCommunicationViews(options);
  assert.deepEqual([...enrolledOnly.keys()], [SPECIALIST.agentId]);
  assert.deepEqual([enrolledOnly.get(SPECIALIST.agentId).mode, enrolledOnly.get(SPECIALIST.agentId).provider.declared], [null, true]);

  // Now only the grant is left: both agents it names have a view, although neither is enrolled or has a role.
  fs.renameSync(path.join(fixture.parent, "grant.json"), path.join(fixture.stateRoot, "private", "communication", "grants", `${issued.grant_id}.json`));
  fs.rmSync(path.join(fixture.memoryRoot, "communication", "enrollments", `${SPECIALIST.agentId}.json`));
  const grantedOnly = await agentCommunicationViews(options);
  assert.deepEqual([...grantedOnly.keys()].sort(), [CALLER.agentId, SPECIALIST.agentId].sort());
  const provider = grantedOnly.get(SPECIALIST.agentId);
  assert.deepEqual([provider.mode, provider.caller, provider.provider.declared, provider.provider.capabilityId, provider.provider.capabilityVersion, provider.provider.ready, provider.provider.blockers],
    [null, null, false, null, null, false, [{ code: "not-enrolled" }]]);
  assert.deepEqual(provider.provider.callers.map(item => [item.grantId, item.callerAgentId, item.state, item.pin]), [[issued.grant_id, CALLER.agentId, "revoked", "stale"]]);
  const holder = grantedOnly.get(CALLER.agentId);
  assert.deepEqual([holder.mode, holder.provider, holder.caller.consumes, holder.caller.blockers], [null, null, [], [{ code: "contract-role" }, { code: "delegation-switch-off" }, { code: "grant-missing" }]]);
  assert.deepEqual(holder.caller.grantedCapabilities.map(item => [item.grantId, item.declared, item.verified, item.available, item.pin]), [[issued.grant_id, false, null, null, "stale"]]);
});

test("a declared role alone gives a view: the caller without a grant and the provider without an enrollment say what is missing", async t => {
  const { fixture, view, provide } = setup(t);
  provide("declared-provider", null, communicationLines({ mode: "provider", provides: "notes.extract" }));
  provide("observer", null, communicationLines({ mode: "discovery-only", consumes: [SUMMARIZE] }));
  assert.deepEqual(await view(CALLER.agentId), {
    mode: "client", provider: null,
    caller: {
      delegationSwitch: "never_enabled", consumes: [SUMMARIZE], grantedCapabilities: [], ready: false,
      blockers: [{ code: "delegation-switch-off" }, { code: "grant-missing", reference: SUMMARIZE }],
    },
    recentTasks: [], recentRefusals: [],
  });
  assert.deepEqual(await view("declared-provider"), {
    mode: "provider",
    provider: { capabilityId: "notes.extract", capabilityVersion: null, declared: false, verified: null, available: null, callers: [], ready: false, blockers: [{ code: "not-enrolled" }] },
    caller: null, recentTasks: [], recentRefusals: [],
  });
  // An agent that may only look at the directory neither provides nor delegates.
  assert.deepEqual(await view("observer"), { mode: "discovery-only", provider: null, caller: null, recentTasks: [], recentRefusals: [] });
  // A role in both directions has both sides.
  provide("both-ways", null, communicationLines({ mode: "both", consumes: [SUMMARIZE], provides: "notes.rewrite" }));
  const both = await view("both-ways");
  assert.deepEqual([both.mode, both.provider.capabilityId, both.provider.declared, both.provider.blockers, both.caller.consumes, both.caller.blockers],
    ["both", "notes.rewrite", false, [{ code: "not-enrolled" }], [SUMMARIZE], [{ code: "delegation-switch-off" }, { code: "grant-missing", reference: SUMMARIZE }]]);
  // The specialist's Contract says nothing and it is not enrolled: it has no view.
  assert.equal(await view(SPECIALIST.agentId), undefined);
  assert.deepEqual(fs.readdirSync(fixture.stateRoot), ["agents"]);
});

test("declared, verified and available are three facts, and a running process alone never makes a provider ready", async t => {
  const { fixture, options, view, enroll } = setup(t);
  enroll();
  const facts = async extra => { const { provider, mode } = await view(SPECIALIST.agentId, extra); return [mode, provider.declared, provider.verified, provider.available, provider.ready, provider.blockers]; };
  // A Contract without the section and a user-reviewed enrollment: no role, but a declared capability.
  assert.deepEqual(await facts({}), [null, true, "verified", "running", true, []]);
  assert.deepEqual(await facts({ observeRuntime: stopped }), [null, true, "verified", "unavailable", false, [{ code: "not-running" }]]);
  // Running and not verified: availability is reported and readiness is not derived from it.
  assert.deepEqual(await facts({ readiness: unverified("no-run") }), [null, true, "unverified", "running", false, [{ code: "not-verified", reason: "no-run" }]]);
  assert.deepEqual(await facts({ readiness: () => ({ verification: { status: "stale", reason: "project-changed" } }) }),
    [null, true, "stale", "running", false, [{ code: "verification-stale", reason: "project-changed" }]]);
  assert.deepEqual(await facts({ readiness: unverified("no-run"), observeRuntime: stopped }),
    [null, true, "unverified", "unavailable", false, [{ code: "not-verified", reason: "no-run" }, { code: "not-running" }]]);
  // Without a reader nothing is verified, whatever runs.
  const { readiness: _reader, ...bare } = options;
  assert.deepEqual((await agentCommunicationViews(bare)).get(SPECIALIST.agentId).provider.blockers, [{ code: "not-verified", reason: "readiness-reader-missing" }]);

  const full = (await view(SPECIALIST.agentId)).provider;
  assert.deepEqual([full.capabilityId, full.capabilityVersion, full.callers, Object.hasOwn(full, "verifiedReason"), Object.hasOwn(full, "excluded")], ["text.summarize-bullets", "1.0.0", [], false, false]);
  assert.equal((await view(SPECIALIST.agentId, { readiness: unverified("no-run") })).provider.verifiedReason, "no-run");

  // The default readers: the real service record and /health, and no readiness reader.
  const real = async () => (await agentCommunicationViews(fixture.options)).get(SPECIALIST.agentId).provider;
  assert.deepEqual([(await real()).available, (await real()).ready], ["unavailable", false]);
  await fixture.startAgent("specialist");
  assert.deepEqual([(await real()).verified, (await real()).available, (await real()).ready], ["unverified", "running", false]);

  // The Contract changes after the enrollment and now names another capability: the card keeps what
  // the user enrolled, and the evidence is stale for that reason.
  const contractPath = fixture.agents.specialist.contractPath;
  const original = fs.readFileSync(contractPath, "utf8");
  fs.writeFileSync(contractPath, `${original.trimEnd()}\n${communicationLines({ mode: "provider", provides: "notes.extract" }).join("\n")}\n`);
  const rewritten = await view(SPECIALIST.agentId);
  assert.deepEqual([rewritten.mode, rewritten.provider.capabilityId, rewritten.provider.capabilityVersion, rewritten.provider.verified, rewritten.provider.verifiedReason, rewritten.provider.ready],
    ["provider", "text.summarize-bullets", "1.0.0", "stale", "contract-changed", false]);
  fs.writeFileSync(contractPath, original);
  assert.equal((await view(SPECIALIST.agentId)).provider.ready, true);

  // An enrollment whose agent no longer qualifies stays declared and is excluded with the reason.
  fs.rmSync(fixture.agents.specialist.contractPath);
  fs.rmSync(fixture.agents.specialist.outcomePath);
  const excluded = (await view(SPECIALIST.agentId)).provider;
  assert.deepEqual([excluded.declared, excluded.verified, excluded.available, excluded.excluded, excluded.ready, excluded.blockers],
    [true, null, null, "agent-not-found", false, [{ code: "enrollment-excluded", reason: "agent-not-found" }]]);
});

test("a caller's card lists what the user granted with state and pin, and is ready only with the switch, a current grant and a running provider", async t => {
  const { fixture, options, view, enroll, grant, enable } = setup(t);
  enroll();
  const issued = await grant();
  const caller = async extra => (await view(CALLER.agentId, extra)).caller;
  const row = { grantId: issued.grant_id, providerAgentId: SPECIALIST.agentId, reference: SUMMARIZE, state: "active", pin: "current", issuedAt: issued.issued_at, expiresAt: issued.expires_at, declared: true, verified: "verified", available: "running" };
  assert.deepEqual(await caller(), { delegationSwitch: "never_enabled", consumes: [SUMMARIZE], grantedCapabilities: [row], ready: false, blockers: [{ code: "delegation-switch-off" }] });
  enable();
  assert.deepEqual(await caller(), { delegationSwitch: "enabled", consumes: [SUMMARIZE], grantedCapabilities: [row], ready: true, blockers: [] });
  // The card's "ready" is never wider than the host's own rule for giving the agent its connection.
  assert.equal(callerEligibility(CALLER.agentId, options).eligible, true);

  // The provider stops: the grant stays, the caller cannot use it now.
  const idle = await caller({ observeRuntime: stopped });
  assert.deepEqual([idle.ready, idle.blockers, idle.grantedCapabilities[0].available, idle.grantedCapabilities[0].pin], [false, [{ code: "provider-not-running", reference: SUMMARIZE }], "unavailable", "current"]);
  // The provider changes after the grant: the pin is stale, and a running process does not make up for it.
  const changed = await caller({ readiness: verified("b".repeat(40)) });
  assert.deepEqual([changed.ready, changed.blockers, changed.grantedCapabilities[0].state, changed.grantedCapabilities[0].pin, changed.grantedCapabilities[0].available],
    [false, [{ code: "grant-stale", reference: SUMMARIZE }], "active", "stale", "running"]);
  const unproven = await caller({ readiness: unverified("no-run") });
  assert.deepEqual([unproven.ready, unproven.blockers, unproven.grantedCapabilities[0].verified, unproven.grantedCapabilities[0].pin], [false, [{ code: "grant-stale", reference: SUMMARIZE }], "unverified", "stale"]);
  // Expiry and revocation.
  const afterExpiry = new Date(Date.parse(issued.expires_at) + 1000).toISOString();
  const later = await caller({ now: afterExpiry });
  assert.deepEqual([later.ready, later.blockers, later.grantedCapabilities[0].state], [false, [{ code: "grant-missing", reference: SUMMARIZE }], "expired"]);
  assert.deepEqual((await view(SPECIALIST.agentId, { now: afterExpiry })).provider.callers.map(item => [item.state, item.pin]), [["expired", "current"]]);
  setHostSwitch(false, fixture.options);
  assert.deepEqual([(await caller()).delegationSwitch, (await caller()).blockers], ["disabled", [{ code: "delegation-switch-off" }]]);
  enable();
  revokeGrant(issued.grant_id, fixture.options);
  const revoked = await caller();
  assert.deepEqual([revoked.ready, revoked.blockers, revoked.grantedCapabilities[0].state], [false, [{ code: "grant-missing", reference: SUMMARIZE }], "revoked"]);

  // The same grant from the provider's side: who may call it.
  const provider = (await view(SPECIALIST.agentId)).provider;
  assert.deepEqual(provider.callers, [{ grantId: issued.grant_id, callerAgentId: CALLER.agentId, reference: SUMMARIZE, state: "revoked", pin: "current", issuedAt: issued.issued_at, expiresAt: issued.expires_at }]);
  assert.deepEqual([provider.ready, provider.blockers], [true, []], "a provider is ready to be granted whether or not anyone holds a grant");
  assert.equal((await view(SPECIALIST.agentId)).caller, null);
  assert.equal((await view(CALLER.agentId)).provider, null);
});

test("each consumed capability needs its own grant, a grant for another provider or capability does not count, and lists are bounded", async t => {
  const { fixture, view, enroll, provide, grant, enable } = setup(t);
  enroll();
  enable();
  provide("notes-extractor", { capability_id: "notes.extract", capability_version: "2.4.0" });
  // A caller whose Contract consumes two capabilities.
  const both = [SUMMARIZE, "notes.extract@2"];
  fixture.addAgent("two-caller", { ...CALLER, agentId: "two-caller", name: "two-caller", folder: "two-caller", contractLines: communicationLines({ mode: "client", consumes: both }) });
  const two = async extra => (await view("two-caller", extra)).caller;
  assert.deepEqual([(await two()).consumes, (await two()).blockers], [["notes.extract@2", SUMMARIZE], [{ code: "grant-missing", reference: "notes.extract@2" }, { code: "grant-missing", reference: SUMMARIZE }]]);
  await grant({ caller_agent_id: "two-caller" });
  assert.deepEqual((await two()).blockers, [{ code: "grant-missing", reference: "notes.extract@2" }]);
  const extract = await grant({ caller_agent_id: "two-caller", provider_agent_id: "notes-extractor", capability_id: "notes.extract", version_major: 2 });
  assert.deepEqual([(await two()).ready, (await two()).blockers], [true, []]);
  // The two providers are observed one by one: only the stopped one is named.
  const partly = await two({ observeRuntime: project => (project === fixture.agents["notes-extractor"].project ? stopped() : running()) });
  assert.deepEqual(partly.blockers, [{ code: "provider-not-running", reference: "notes.extract@2" }]);
  assert.deepEqual(partly.grantedCapabilities.map(item => [item.reference, item.available]).sort(), [["notes.extract@2", "unavailable"], [SUMMARIZE, "running"]]);

  // A second provider of the same capability: one usable grant is enough, and one running provider.
  provide("second-summarizer", {});
  const second = await grant({ caller_agent_id: "two-caller", provider_agent_id: "second-summarizer" });
  const spare = await two({ observeRuntime: project => (project === fixture.agents.specialist.project ? stopped() : running()) });
  assert.deepEqual([spare.ready, spare.blockers], [true, []]);

  // The provider is enrolled again for another capability: the old grant is stale for the caller and for the provider.
  revokeGrant(extract.grant_id, fixture.options);
  const replaced = await grant({ caller_agent_id: "two-caller", provider_agent_id: "notes-extractor", capability_id: "notes.extract", version_major: 2 });
  enrollCapability({ ...PORTABLE, agent_id: "notes-extractor", capability_id: "notes.rewrite", capability_version: "1.0.0" }, { ...fixture.options, replace: true });
  const moved = (await two()).grantedCapabilities.find(item => item.grantId === replaced.grant_id);
  assert.deepEqual([moved.state, moved.pin, moved.declared, moved.verified, moved.available], ["active", "stale", false, null, null]);
  assert.deepEqual((await two()).blockers, [{ code: "grant-stale", reference: "notes.extract@2" }]);
  const extractor = (await view("notes-extractor")).provider;
  assert.deepEqual([extractor.capabilityId, extractor.callers.map(item => [item.grantId, item.state, item.pin])], ["notes.rewrite", [[replaced.grant_id, "active", "stale"], [extract.grant_id, "revoked", "stale"]]]);

  // An agent whose Contract gives it no delegating role holds a grant: it is listed, and the role is what is missing.
  const stray = await grant({ caller_agent_id: SPECIALIST.agentId, provider_agent_id: "second-summarizer" });
  const holder = (await view(SPECIALIST.agentId)).caller;
  assert.deepEqual([holder.consumes, holder.ready, holder.blockers, holder.grantedCapabilities.map(item => item.grantId)], [[], false, [{ code: "contract-role" }], [stray.grant_id]]);
  revokeGrant(stray.grant_id, fixture.options);
  assert.deepEqual((await view(SPECIALIST.agentId)).caller.blockers, [{ code: "contract-role" }, { code: "grant-missing" }]);
  // An agent that may only look at the directory: its Contract names what it consumes, and the role is still what is missing.
  provide("observer", null, communicationLines({ mode: "discovery-only", consumes: [SUMMARIZE] }));
  assert.equal((await view("observer")).caller, null);
  const looked = await grant({ caller_agent_id: "observer" });
  const observer = (await view("observer")).caller;
  assert.deepEqual([observer.consumes, observer.ready, observer.blockers, observer.grantedCapabilities.map(item => item.grantId)], [[SUMMARIZE], false, [{ code: "contract-role" }], [looked.grant_id]]);
  revokeGrant(looked.grant_id, fixture.options);
  assert.deepEqual((await view("observer")).caller.blockers, [{ code: "contract-role" }, { code: "grant-missing", reference: SUMMARIZE }]);

  // Lists are bounded: the active grants come first, then the newest, and the rest is counted.
  for (let index = 0; index < MAX_CARD_GRANTS + 2; index++) {
    const old = await grant({ provider_agent_id: "second-summarizer" }, { now: new Date(Date.now() - (index + 2) * DAY).toISOString() });
    revokeGrant(old.grant_id, fixture.options);
  }
  const current = await grant({ provider_agent_id: "second-summarizer" }, { now: new Date(Date.now() - 100 * 1000).toISOString() });
  const many = (await view(CALLER.agentId)).caller;
  assert.deepEqual([many.grantedCapabilities.length, many.grantedCapabilitiesNotShown, many.grantedCapabilities[0].grantId, many.grantedCapabilities[0].state], [MAX_CARD_GRANTS, 3, current.grant_id, "active"]);
  const issuedAt = many.grantedCapabilities.slice(1).map(item => item.issuedAt);
  assert.deepEqual(issuedAt, [...issuedAt].sort().reverse(), "after the active grant, the newest first");
  // What is in force first, then what will be, then what was: expired before revoked.
  const order = (await view(CALLER.agentId, { now: new Date(Date.now() - 50 * 1000).toISOString() })).caller.grantedCapabilities;
  assert.deepEqual([order[0].grantId, order[0].state, order[1].state], [current.grant_id, "active", "revoked"]);
  const soon = await grant({ provider_agent_id: "second-summarizer" }, { now: new Date(Date.now() + 60 * 1000).toISOString() });
  const lapsed = await grant({ provider_agent_id: "second-summarizer" }, { now: new Date(Date.now() - 45 * DAY).toISOString() });
  const states = (await view(CALLER.agentId)).caller.grantedCapabilities.map(item => [item.grantId, item.state]);
  assert.deepEqual(states.slice(0, 4), [[current.grant_id, "active"], [soon.grant_id, "not_yet_valid"], [lapsed.grant_id, "expired"], [states[3][0], "revoked"]]);
  revokeGrant(soon.grant_id, fixture.options);
  revokeGrant(lapsed.grant_id, fixture.options);
  const crowded = (await view("second-summarizer")).provider;
  assert.deepEqual([crowded.callers.length, crowded.callersNotShown, crowded.callers.slice(0, 2).map(item => [item.grantId, item.callerAgentId, item.state])],
    [MAX_CARD_GRANTS, 7, [[second.grant_id, "two-caller", "active"], [current.grant_id, CALLER.agentId, "active"]]]);
  assert.ok(crowded.callers.slice(2).every(item => item.state === "revoked"));
  assert.equal(Object.hasOwn((await view(SPECIALIST.agentId)).provider, "callersNotShown"), false);
});

test("recent tasks and refusals come from the task records, newest first, as identifiers and codes only", async t => {
  const { fixture, options, view, enroll, grant, enable } = setup(t);
  enroll();
  const issued = await grant();
  enable();
  // Before any delegation there is no execution database, and a card does not create one,
  // also where its directory is already there.
  assert.deepEqual([(await view(CALLER.agentId)).recentTasks, fs.existsSync(path.join(fixture.stateRoot, "execution"))], [[], false]);
  fs.mkdirSync(path.join(fixture.stateRoot, "execution"), { mode: 0o700 });
  const untouched = await view(CALLER.agentId);
  assert.deepEqual([untouched.recentTasks, Object.hasOwn(untouched, "tasksUnavailable"), fs.readdirSync(path.join(fixture.stateRoot, "execution"))], [[], false, []]);

  const coordinator = new ExecutionCoordinator({ stateRoot: fixture.stateRoot });
  const scoped = { ...fixture.options, coordinator, readiness: verified() };
  const communicator = createCommunicator(scoped);
  t.after(async () => { await communicator.idle(); coordinator.close(); });
  const token = issuePeerToken({ agent_id: CALLER.agentId }, scoped);
  let counter = 0;
  const mint = () => mintTaskContext({ caller_agent_id: CALLER.agentId, ttl_ms: 300000 }, scoped).header;
  const delegate = async (header = mint()) => {
    const receipt = await communicator.delegate({ token, contextHeader: header, body: { ...structuredClone(readFixtureDocuments().delegationRequest), idempotency_key: `card-key-${++counter}` } });
    await communicator.idle();
    return receipt.task_ref;
  };
  // The specialist is not running: the host refuses the task, and that refusal is on record.
  const refused = await delegate();
  await fixture.startAgent("specialist");
  const done = await delegate();
  // A request refused before a task exists leaves no record: here the grant is revoked.
  const open = mint();
  revokeGrant(issued.grant_id, fixture.options);
  await assert.rejects(delegate(open), { code: "peer_authorization_denied", reason: "grant_revoked" });

  const card = await view(CALLER.agentId);
  assert.deepEqual(card.recentTasks.map(task => [task.taskRef, task.role, task.peerAgentId, task.reference, task.state, task.error, task.reason]), [
    [done, "caller", SPECIALIST.agentId, SUMMARIZE, "completed", undefined, undefined],
    [refused, "caller", SPECIALIST.agentId, SUMMARIZE, "rejected", "peer_unavailable", "not_running"],
  ]);
  assert.deepEqual(card.recentRefusals.map(task => task.taskRef), [refused]);
  assert.deepEqual(Object.keys(card.recentTasks[0]).sort(), ["createdAt", "finishedAt", "peerAgentId", "reference", "role", "state", "taskRef"]);
  assert.ok(Date.parse(card.recentTasks[0].createdAt) <= Date.parse(card.recentTasks[0].finishedAt));
  assert.deepEqual([Object.hasOwn(card, "tasksTruncated"), Object.hasOwn(card, "tasksUnavailable")], [false, false]);
  // The same tasks on the provider's card, seen from the other side.
  const other = await view(SPECIALIST.agentId);
  assert.deepEqual(other.recentTasks.map(task => [task.taskRef, task.role, task.peerAgentId]), [[done, "provider", CALLER.agentId], [refused, "provider", CALLER.agentId]]);
  assert.deepEqual(other.recentRefusals.map(task => task.taskRef), [refused]);
  // Nothing of the request, the result or the connection is on a card.
  const printed = JSON.stringify([card, other]);
  for (const secret of [token, "Summarize the supplied notes", "Alpha beta", "Keep the original wording", "binding:", fixture.parent, "sha256:"]) assert.equal(printed.includes(secret), false, secret);

  // Bounded lists: the newest tasks, and the newest refusals even when later tasks pushed them out of the first list.
  const record = (index, state, caller = CALLER.agentId) => {
    const key = `peer-task:synthetic-${index}`;
    coordinator.reserveIntent(key, `hash-${index}`, { kind: "peer-task", caller_agent_id: caller, provider_agent_id: SPECIALIST.agentId, envelope: { capability_id: "text.summarize-bullets", capability_version: "1.0.0" } });
    return coordinator.updateIntent(key, { state, ...(state === "rejected" ? { error: { code: "peer_busy", reason: "provider_busy" } } : {}), finishedAt: new Date().toISOString() }, 1).id;
  };
  // An open task has no end, and an error without a reason has none on the card.
  const open2 = coordinator.reserveIntent("peer-task:synthetic-open", "hash-open", { kind: "peer-task", caller_agent_id: CALLER.agentId, provider_agent_id: SPECIALIST.agentId, envelope: { capability_id: "notes.extract", capability_version: "2.4.0" } }).intent.id;
  const late = coordinator.reserveIntent("peer-task:synthetic-late", "hash-late", { kind: "peer-task", caller_agent_id: CALLER.agentId, provider_agent_id: SPECIALIST.agentId, envelope: { capability_id: "text.summarize-bullets", capability_version: "1.0.0" } }).intent;
  coordinator.updateIntent("peer-task:synthetic-late", { state: "failed", error: { code: "peer_deadline_exceeded" }, finishedAt: new Date().toISOString() }, late.revision);
  const [timedOut, waiting] = (await view(CALLER.agentId)).recentTasks;
  assert.deepEqual([timedOut.taskRef, timedOut.state, timedOut.error, Object.hasOwn(timedOut, "reason")], [late.id, "failed", "peer_deadline_exceeded", false]);
  assert.deepEqual([waiting.taskRef, waiting.state, waiting.finishedAt, waiting.reference, Object.hasOwn(waiting, "error")], [open2, "reserved", null, "notes.extract@2", false]);
  assert.deepEqual((await view(CALLER.agentId)).recentRefusals.map(task => task.taskRef), [refused], "a failed task is not a refusal");
  const rejected = [], completed = [];
  for (let index = 0; index < MAX_CARD_TASKS + 2; index++) rejected.push(record(`r${index}`, "rejected"));
  for (let index = 0; index < MAX_CARD_TASKS + 2; index++) completed.push(record(`c${index}`, "completed"));
  const busy = await view(CALLER.agentId);
  assert.deepEqual(busy.recentTasks.map(task => task.taskRef), completed.reverse().slice(0, MAX_CARD_TASKS));
  assert.deepEqual(busy.recentRefusals.map(task => [task.taskRef, task.error, task.reason]), rejected.reverse().slice(0, MAX_CARD_TASKS).map(ref => [ref, "peer_busy", "provider_busy"]));
  assert.equal(Object.hasOwn(busy, "tasksTruncated"), false);

  // Only the newest tasks of the instance are looked at, and the card says when that bound was reached.
  const foreign = [];
  for (let index = 0; index < TASK_SCAN_LIMIT; index++) foreign.push(record(`f${index}`, "completed", "another-caller"));
  const pushed = await view(CALLER.agentId);
  assert.deepEqual([pushed.recentTasks, pushed.recentRefusals, pushed.tasksTruncated], [[], [], true]);
  const last = record("last", "completed");
  assert.deepEqual((await view(CALLER.agentId)).recentTasks.map(task => task.taskRef), [last]);
  assert.equal((await view(SPECIALIST.agentId)).recentTasks[1].taskRef, foreign.at(-1), "the provider's card has the newest tasks of every caller");
});

test("task records that cannot be read do not hide the grants", async t => {
  const { fixture, view, enroll, grant } = setup(t);
  enroll();
  const issued = await grant();
  fs.mkdirSync(path.join(fixture.stateRoot, "execution"), { mode: 0o700 });
  fs.writeFileSync(path.join(fixture.stateRoot, "execution", "execution.sqlite"), "this is not a database\n", { mode: 0o600 });
  const card = await view(CALLER.agentId);
  assert.deepEqual([card.recentTasks, card.recentRefusals, card.tasksUnavailable, Object.hasOwn(card, "tasksTruncated")], [[], [], true, false]);
  assert.deepEqual(card.caller.grantedCapabilities.map(item => item.grantId), [issued.grant_id]);
});

test("the status cards: each card's own result readiness judges its capability, and a failure leaves the cards unchanged", async t => {
  const { fixture, options, enroll, grant, enable } = setup(t);
  enroll();
  await grant();
  enable();
  const card = (agentId, status, readiness) => ({ id: `card-${agentId}-${status}`, name: agentId, identity: { agentId, status }, ...(readiness ? { resultReadiness: readiness } : {}) });
  const asked = [];
  const fallback = agent => { asked.push(agent.agentId); return unverified("fallback")(); };
  const cards = [
    card(SPECIALIST.agentId, "identified", verified()()), card(CALLER.agentId, "identified", verified()()),
    card(SPECIALIST.agentId, "conflict", verified()()), card(null, "legacy"), { id: "bare" },
  ];
  const result = await withAgentCommunication(cards, { ...fixture.options, observeRuntime: running, readiness: fallback });
  assert.equal(result.issue, null);
  assert.deepEqual(result.cards.map(item => Object.hasOwn(item, "communication")), [true, true, false, false, false]);
  assert.deepEqual([result.cards[0].communication.provider.verified, result.cards[0].communication.provider.ready, result.cards[1].communication.caller.ready], ["verified", true, true]);
  assert.deepEqual(asked, [], "a card's readiness is used; nothing is read again");
  assert.deepEqual([result.cards[0].id, result.cards[0].name, result.cards[2], result.cards[4]], [cards[0].id, cards[0].name, cards[2], cards[4]], "a card keeps its fields, and a card without a view is the same object");
  assert.equal(Object.hasOwn(cards[0], "communication"), false, "the given cards are not changed");

  // The card's readiness decides even when another reader would say otherwise, and so does only the
  // identified card: a card in conflict that names the same agent lends it nothing.
  const doubted = await withAgentCommunication([card(SPECIALIST.agentId, "identified", unverified("no-run")()), card(SPECIALIST.agentId, "conflict", verified()())], { ...fixture.options, observeRuntime: running, readiness: verified() });
  assert.deepEqual([doubted.cards[0].communication.provider.verified, doubted.cards[0].communication.provider.ready, Object.hasOwn(doubted.cards[1], "communication")], ["unverified", false, false]);
  const lent = await withAgentCommunication([card(SPECIALIST.agentId, "conflict", verified()())], { ...fixture.options, observeRuntime: running, readiness: fallback });
  assert.deepEqual([asked.splice(0), Object.hasOwn(lent.cards[0], "communication")], [[SPECIALIST.agentId], false], "the agent is then read through the given reader");
  // An enrolled agent without a card, or with a card that holds no readiness, is read through the given reader.
  const absent = await withAgentCommunication([card(CALLER.agentId, "identified", verified()()), card(SPECIALIST.agentId, "identified")], { ...fixture.options, observeRuntime: running, readiness: fallback });
  assert.deepEqual([asked, absent.cards[1].communication.provider.verified, absent.cards[1].communication.provider.verifiedReason], [[SPECIALIST.agentId], "unverified", "fallback"]);
  // Without any reader such an agent is not verified.
  const none = await withAgentCommunication([card(CALLER.agentId, "identified", verified()())], { ...fixture.options, observeRuntime: running });
  assert.deepEqual(none.cards[0].communication.caller.grantedCapabilities.map(item => [item.verified, item.pin]), [["unverified", "stale"]]);

  // A store that cannot be read: the cards come back as given, with the issue named.
  const grants = path.join(fixture.stateRoot, "private", "communication", "grants");
  fs.renameSync(grants, `${grants}.aside`);
  fs.writeFileSync(grants, "not a directory\n");
  await assert.rejects(agentCommunicationViews(options), { code: "provider_state_path_invalid" });
  const failed = await withAgentCommunication(cards, options);
  assert.deepEqual([failed.issue, failed.cards], ["communication-unreadable", cards]);
  assert.equal(failed.cards, cards);
});

test("the Contract roles of an instance in one read, and the state of a grant", async t => {
  const { fixture, provide, enroll, grant } = setup(t);
  provide("declared-provider", null, communicationLines({ mode: "provider", provides: "notes.extract" }));
  provide("observer", null, communicationLines({ mode: "discovery-only", consumes: [SUMMARIZE] }));
  provide("both-ways", null, communicationLines({ mode: "both", consumes: [SUMMARIZE], provides: "notes.rewrite" }));
  provide("switched-off", null, communicationLines({ mode: "client", consumes: [SUMMARIZE] }, { "A2A enabled": "false" }));
  provide("invalid-section", null, communicationLines({ mode: "client", consumes: [SUMMARIZE] }, { "A2A task policy": "none" }));
  const roles = contractCommunicationRoles(fixture.options);
  assert.deepEqual([...roles].sort(([a], [b]) => a.localeCompare(b)), [
    ["both-ways", { mode: "both", consumes: [SUMMARIZE], provides: "notes.rewrite" }],
    ["declared-provider", { mode: "provider", consumes: [], provides: "notes.extract" }],
    [CALLER.agentId, { mode: "client", consumes: [SUMMARIZE], provides: null }],
    ["observer", { mode: "discovery-only", consumes: [SUMMARIZE], provides: null }],
  ]);
  // The same answer as the single reading the host uses for eligibility, agent by agent.
  for (const agentId of ["both-ways", "declared-provider", CALLER.agentId, "observer", SPECIALIST.agentId, "switched-off", "invalid-section", "nobody"]) {
    assert.equal(roles.get(agentId)?.mode ?? null, contractCommunicationMode(agentId, fixture.options), agentId);
  }
  // A Contract that is not accepted declares nothing.
  const contract = fixture.agents.caller.contractPath;
  fs.writeFileSync(contract, fs.readFileSync(contract, "utf8").replace("status: accepted", "status: draft"));
  assert.equal(contractCommunicationRoles(fixture.options).has(CALLER.agentId), false);
  fs.writeFileSync(contract, fs.readFileSync(contract, "utf8").replace("status: draft", "status: accepted"));

  enroll();
  const issued = await grant();
  const at = offset => new Date(Date.parse(issued.issued_at) + offset).toISOString();
  assert.deepEqual([grantState(issued, at(0)), grantState(issued, at(-1000)), grantState(issued, at(30 * DAY - 1)), grantState(issued, at(30 * DAY))], ["active", "not_yet_valid", "active", "expired"]);
  const revoked = revokeGrant(issued.grant_id, fixture.options);
  assert.deepEqual([grantState(revoked, at(0)), grantState(revoked, at(-1000)), grantState(revoked, at(31 * DAY))], ["revoked", "revoked", "revoked"]);
  assert.equal(listGrants(fixture.options).length, 1);
});

test("the status read of the Control Center attaches the view to the cards it built and warns when it cannot", async t => {
  const { fixture, enroll, grant, enable } = setup(t);
  enroll();
  const issued = await grant();
  enable();
  await fixture.startAgent("specialist");

  // The status function itself, taken from server.ts and run with the real attachment; only the
  // host diagnostics around it and the building of a card are fixtures.
  const source = fs.readFileSync("interfaces/control-center/src/lib/control-center/server.ts", "utf8");
  const tree = ts.createSourceFile("server.ts", source, ts.ScriptTarget.Latest, true);
  const declarations = ["isChildAgent", "browserAccess", "scheduleIndicators", "voiceIndicators", "attachAgentCommunication", "readControlCenterStatus"].map(name => {
    const declaration = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
    assert.ok(declaration, `Missing status function ${name}`);
    return declaration.getText(tree);
  });
  const code = ts.transpileModule(declarations.join("\n"), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
  const asked = [];
  let records = [
    { id: "card-specialist", name: SPECIALIST.name, agentId: SPECIALIST.agentId, readiness: verified()() },
    { id: "card-caller", name: CALLER.name, agentId: CALLER.agentId, readiness: verified()() },
    { id: "card-pritha", name: "Pritha", agentId: null, readiness: verified()() },
  ];
  const context = {
    resolvePrithaRoot: () => fixture.root, resolvePrithaStateRoot: root => (root === fixture.root ? fixture.stateRoot : null), resolvePrithaAgentParent: root => (root === fixture.root ? fixture.agentParent : null),
    parseRegistry: () => ({ records, registryPath: "registry.md" }), liveRegistryRecords: (_root, rows) => rows,
    accessLinks: async () => ({}), selfTestStatus: async () => ({ warnings: [{ message: "fixture warning" }] }), launchdRootWarnings: async () => [],
    fleetProjectMetadata: async () => ({metadata:new Map(),shared:new Set()}),
    buildAgent: async (_root, record) => ({ id: record.id, name: record.name, identity: { agentId: record.agentId, status: record.agentId ? "identified" : "legacy" }, ...(record.readiness ? { resultReadiness: record.readiness } : {}), ui: { state: "alive", activity: "inactive" } }),
    withAgentCommunication,
    readAgentResultReadinessAsync: async (agentId, options) => { asked.push([agentId, options]); return unverified("read-again")(); },
    getPrithaRealtimeStatus: async () => ({ memory: {}, codex: {} }), capabilities: () => ({}), voiceRealtimeCapability: () => "ready",
    appStatus: () => ({}), latestReports: () => [], readOperatorActionAuditEntries: () => ({ entries: [] }),
  };
  const readStatus = new Function(...Object.keys(context), `${code}\nreturn readControlCenterStatus;`)(...Object.values(context));

  const status = await readStatus();
  const [specialist, caller] = status.childAgents;
  assert.deepEqual(status.childAgents.map(agent => agent.id), ["card-specialist", "card-caller"]);
  assert.deepEqual([specialist.communication.provider.verified, specialist.communication.provider.available, specialist.communication.provider.ready], ["verified", "running", true]);
  assert.deepEqual([caller.communication.mode, caller.communication.caller.ready, caller.communication.caller.grantedCapabilities.map(item => item.grantId)], ["client", true, [issued.grant_id]]);
  assert.deepEqual(status.allRegistryAgents.map(agent => [agent.id, Object.hasOwn(agent, "communication")]), [["card-specialist", true], ["card-caller", true], ["card-pritha", false]]);
  assert.deepEqual([status.counts.registryAgents, status.counts.childAgents, status.warnings], [3, 2, ["Self-test: fixture warning"]]);
  assert.deepEqual(asked, [], "the cards' own readiness is the evidence");

  // An enrolled agent whose card holds no readiness is read through the server's reader, for this instance.
  records = records.map(record => (record.agentId === SPECIALIST.agentId ? { ...record, readiness: null } : record));
  const reread = await readStatus();
  assert.deepEqual(asked, [[SPECIALIST.agentId, { root: fixture.root, stateRoot: fixture.stateRoot, agentParent: fixture.agentParent, codeRoot: fixture.root }]]);
  assert.deepEqual([reread.childAgents[0].communication.provider.verified, reread.childAgents[0].communication.provider.verifiedReason, reread.childAgents[1].communication.caller.ready], ["unverified", "read-again", false]);

  // Grants that cannot be read: the status still answers, the cards carry no block and one line says why.
  const grants = path.join(fixture.stateRoot, "private", "communication", "grants");
  fs.renameSync(grants, `${grants}.aside`);
  fs.writeFileSync(grants, "not a directory\n");
  const failed = await readStatus();
  assert.deepEqual(failed.allRegistryAgents.map(agent => Object.hasOwn(agent, "communication")), [false, false, false]);
  assert.deepEqual(failed.warnings, ["Self-test: fixture warning", "Agent communication: grants and enrollments could not be read; the agent cards show none."]);
  assert.deepEqual([failed.ok, failed.counts.childAgents], [true, 2]);
});

test("the view module only reads, stays out of the factory's verification code, and the server attaches it once per status", () => {
  assert.deepEqual([MAX_CARD_GRANTS, MAX_CARD_TASKS, TASK_SCAN_LIMIT], [20, 10, 200]);
  const source = fs.readFileSync("scripts/agent-communication/agent-view.mjs", "utf8");
  const imported = [...source.matchAll(/^import\s+(?:\{([^}]*)\}|(\w+))\s+from\s+"([^"]+)";$/gm)].map(match => [match[3], (match[1] || match[2]).split(",").map(name => name.trim()).filter(Boolean).sort()]);
  assert.deepEqual(imported, [
    ["node:fs", ["fs"]], ["node:path", ["path"]],
    ["../lib/execution-coordinator.mjs", ["ExecutionCoordinator"]],
    ["../lib/paths.mjs", ["resolvePrithaRoot", "resolvePrithaStateRoot"]],
    ["./directory.mjs", ["contractCommunicationRoles", "grantState", "listCapabilities", "readEnrollments"]],
    ["./policy.mjs", ["TASK_KIND", "hostSwitch", "listGrants"]],
  ]);
  assert.equal(source.match(/^import /gm).length, imported.length, "every import is in the list above");
  for (const write of ["writeFileSync", "mkdirSync", "renameSync", "rmSync", "reserveIntent", "updateIntent", "appendEvent", "import.meta"]) assert.equal(source.includes(write), false, write);

  // Everything the module loads, transitively: none of the factory's verification or command-line code.
  const closure = new Set();
  (function walk(file) {
    if (closure.has(file)) return;
    closure.add(file);
    for (const match of fs.readFileSync(file, "utf8").matchAll(/(?:import|export)[^'"]*?from\s*['"](\.{1,2}\/[^'"]+)['"]|import\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) {
      const target = path.resolve(path.dirname(file), match[1] || match[2]);
      if (fs.existsSync(target)) walk(target);
    }
  })(path.resolve("scripts/agent-communication/agent-view.mjs"));
  const loaded = [...closure].map(file => path.relative(process.cwd(), file));
  for (const forbidden of ["scripts/agents-mother/result-readiness.mjs", "scripts/agents-mother/trial-runner.mjs", "scripts/agents-mother/delivery-loop.mjs", "scripts/agents-mother/index.mjs", "scripts/agent-communication/cli.mjs", "scripts/agent-communication/service.mjs", "scripts/agent-communication/host.mjs"]) assert.equal(loaded.includes(forbidden), false, forbidden);
  assert.equal(loaded.some(file => file.startsWith("scripts/agents-mother/scaffold/")), false);

  const server = fs.readFileSync("interfaces/control-center/src/lib/control-center/server.ts", "utf8");
  const has = fragment => assert.ok(server.includes(fragment), fragment);
  // The status function is executed in the test above; this is what binds it to the module.
  has("import {withAgentCommunication} from '../../../../../scripts/agent-communication/agent-view.mjs';");
  assert.equal(server.match(/withAgentCommunication\(/g).length, 1);
  const types = fs.readFileSync("interfaces/control-center/src/lib/control-center/types.ts", "utf8");
  assert.ok(types.includes("  communication?: AgentCommunicationView;"));
});
