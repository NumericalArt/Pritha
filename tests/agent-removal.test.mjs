import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readAgentCatalog } from "../scripts/agents-mother/identity.mjs";
import { applyAgentRemoval, planAgentRemoval, restoreAgentRemoval } from "../scripts/agents-mother/agent-removal.mjs";
import { enrollCapability, listCapabilities, readEnrollments } from "../scripts/agent-communication/directory.mjs";
import { createGrant, issuePeerToken, listGrants, listPeerTokens, revokeGrant, revokePeerToken, setHostSwitch, verifyPeerToken } from "../scripts/agent-communication/policy.mjs";
import { callerEligibility } from "../scripts/agent-communication/host.mjs";
import { agentCommunicationViews } from "../scripts/agent-communication/agent-view.mjs";
import { CALLER, SPECIALIST, communicationFixture, readFixtureDocuments } from "./helpers/agent-communication-fixture.mjs";

const root = realpathSync(new URL("../", import.meta.url).pathname);

function fixture(t) {
  const parent = realpathSync(mkdtempSync(path.join(os.tmpdir(), "pritha-removal-")));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const stateRoot = path.join(parent, "state"), agentParent = path.join(parent, "children"), memoryRoot = path.join(stateRoot, "agents");
  for (const dir of [agentParent, ...["contracts", "profiles", "reports", "research"].map((name) => path.join(memoryRoot, name))]) mkdirSync(dir, { recursive: true });
  const options = { root, stateRoot, memoryRoot, agentParent, env: { PRITHA_STATE_ROOT: stateRoot, PRITHA_AGENT_PARENT: agentParent } };
  const doc = (name, type, id, body) => { const file = path.join(memoryRoot, name); writeFileSync(file, `---\nid: ${path.basename(name, ".md")}\ntype: ${type}\nupdated: 2026-11-15\nagent_id: ${id}\nsubject:\n  kind: child-agent\n  id: ${id}\n---\n\n${body}\n`); return file; };
  const agent = (slug, id, { lineage = true } = {}) => {
    const project = path.join(agentParent, slug);
    mkdirSync(path.join(project, "delivery"), { recursive: true });
    writeFileSync(path.join(project, "AGENTS.md"), "# Agent\n");
    if (lineage) writeFileSync(path.join(project, "delivery", "outcome-lineage.json"), JSON.stringify({ schema: "pritha-child-outcome-lineage-v1" }));
    const contract = doc(`contracts/2026-11-15-${slug}-agent-contract.md`, "agent-contract", id, `- Agent name: ${slug}\n- Primary mission: Mission of ${slug}\n- Target folder: ${project}`);
    const research = doc(`research/2026-11-15-${slug}-agent-research.md`, "research-note", id, "Research.");
    const factory = path.join(stateRoot, "agents", "voice-factory", slug);
    mkdirSync(factory, { recursive: true });
    const runId = `voice-${slug}-0001`, run = path.join(stateRoot, "builds", slug, runId);
    writeFileSync(path.join(factory, "session.json"), JSON.stringify({ slug, target: project, agentId: id, contract, research, runId, running: null }));
    mkdirSync(run, { recursive: true });
    writeFileSync(path.join(run, "build-state.json"), JSON.stringify({ run_id: runId, source_project: project, status: "verified" }));
    mkdirSync(path.join(stateRoot, "builds", ".targets"), { recursive: true });
    const claim = path.join(stateRoot, "builds", ".targets", `${slug}.json`);
    writeFileSync(claim, JSON.stringify({ run_id: runId, run_root: run }));
    return { project, contract, research, factory, run, claim };
  };
  return { stateRoot, agentParent, memoryRoot, options, agent, catalog: () => readAgentCatalog({ ...options, fresh: true }) };
}

test("a factory child moves whole into the archive, leaves the catalog and comes back on restore", t => {
  const f = fixture(t), id = "agent-" + "a".repeat(24), files = f.agent("mood-test", id);
  const plan = planAgentRemoval(id, f.options);
  assert.equal(plan.removable, true, JSON.stringify(plan.blockers));
  assert.deepEqual(new Set(plan.moves.map((move) => move.from)), new Set([files.project, files.contract, files.research, files.factory, files.run, files.claim]));
  assert.equal(plan.confirmationPhrase, "REMOVE mood-test");
  assert.throws(() => applyAgentRemoval(id, { planHash: plan.planHash, confirmation: "remove" }, f.options), { code: "confirmation_required" });
  assert.ok(existsSync(files.project), "a refused confirmation moves nothing");
  const result = applyAgentRemoval(id, { planHash: plan.planHash, confirmation: plan.confirmationPhrase }, f.options);
  assert.equal(result.moved, 6);
  assert.equal(result.registryRebuilt, true);
  for (const file of Object.values(files)) assert.equal(existsSync(file), false, file);
  assert.equal(existsSync(path.dirname(files.run)), false, "an emptied build folder goes too");
  assert.equal(f.catalog().agents.some((agent) => agent.agentId === id), false);
  const manifest = JSON.parse(readFileSync(path.join(result.archive, "manifest.json"), "utf8"));
  assert.equal(manifest.status, "removed");
  assert.ok(manifest.moves.every((move) => existsSync(move.to)));
  assert.ok(existsSync(path.join(f.memoryRoot, "registry.md")), "the registry is rebuilt");
  assert.doesNotMatch(readFileSync(path.join(f.memoryRoot, "registry.md"), "utf8"), /mood-test/);
  restoreAgentRemoval(result.archive, f.options);
  for (const file of Object.values(files)) assert.equal(existsSync(file), true, file);
  assert.equal(f.catalog().agents.some((agent) => agent.agentId === id), true);
});

test("the user's own project, a running service and a changed plan are refused without moving anything", t => {
  const f = fixture(t), own = "agent-" + "b".repeat(24), child = "agent-" + "c".repeat(24);
  const user = f.agent("own-project", own, { lineage: false });
  const plan = planAgentRemoval(own, f.options);
  assert.equal(plan.removable, false);
  assert.deepEqual(plan.blockers.map((blocker) => blocker.code), ["not_factory_child"]);
  assert.throws(() => applyAgentRemoval(own, { planHash: plan.planHash, confirmation: plan.confirmationPhrase }, f.options), { code: "removal_blocked" });
  assert.ok(existsSync(user.project) && existsSync(user.contract));

  const files = f.agent("running-child", child);
  mkdirSync(path.join(files.project, ".state"));
  writeFileSync(path.join(files.project, ".state", "service.pid.json"), JSON.stringify({ pid: process.pid }));
  assert.deepEqual(planAgentRemoval(child, f.options).blockers.map((blocker) => blocker.code), ["service_running"]);
  rmSync(path.join(files.project, ".state"), { recursive: true });

  const before = planAgentRemoval(child, f.options);
  assert.equal(before.removable, true);
  writeFileSync(path.join(files.factory, "session.json"), JSON.stringify({ ...JSON.parse(readFileSync(path.join(files.factory, "session.json"), "utf8")), running: { step: "deliver" } }));
  assert.deepEqual(planAgentRemoval(child, f.options).blockers.map((blocker) => blocker.code), ["factory_step_running"]);
  writeFileSync(path.join(files.factory, "session.json"), JSON.stringify({ ...JSON.parse(readFileSync(path.join(files.factory, "session.json"), "utf8")), running: null }));
  const extra = path.join(f.memoryRoot, "research", "2026-11-15-running-child-agent-pattern-pack.md");
  writeFileSync(extra, `---\nid: pack\ntype: research-note\nagent_id: ${child}\nsubject:\n  kind: child-agent\n  id: ${child}\n---\n\nPack.\n`);
  writeFileSync(path.join(files.factory, "session.json"), JSON.stringify({ ...JSON.parse(readFileSync(path.join(files.factory, "session.json"), "utf8")), pattern: extra }));
  assert.throws(() => applyAgentRemoval(child, { planHash: before.planHash, confirmation: before.confirmationPhrase }, f.options), { code: "plan_changed" });
  assert.ok(existsSync(files.project));
});

// ---------------------------------------------------------------------------
// Communication between agents (plan step S14): the enrollment is archived with
// the agent, every grant that names it is revoked, and a restore brings back
// the enrollment and no grant.

const DAY = 86400000;
const verified = () => ({ verification: { status: "verified", head: "a".repeat(40), reason: "current" }, run: { updatedAt: "2026-11-16T08:00:00.000Z" } });
const running = () => ({ state: "running" });
/** Every file below a directory with its size and time, so a test can show that nothing changed. */
const tree = (directory) => readdirSync(directory, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
  .map((entry) => { const file = path.join(entry.parentPath, entry.name); return `${path.relative(directory, file)} ${statSync(file).mtimeMs} ${statSync(file).size}`; }).sort();

/** The communication fixture's specialist and caller as factory children of one instance. */
function peers(t) {
  const fixture = communicationFixture(t);
  const options = { root, stateRoot: fixture.stateRoot, memoryRoot: fixture.memoryRoot, agentParent: fixture.agentParent, env: { PRITHA_STATE_ROOT: fixture.stateRoot, PRITHA_AGENT_PARENT: fixture.agentParent } };
  for (const agent of Object.values(fixture.agents)) {
    mkdirSync(path.join(agent.project, "delivery"), { recursive: true });
    writeFileSync(path.join(agent.project, "delivery", "outcome-lineage.json"), JSON.stringify({ schema: "pritha-child-outcome-lineage-v1" }));
  }
  const reading = { ...options, readiness: verified, observeRuntime: running };
  const enrollment = path.join(fixture.memoryRoot, "communication", "enrollments", `${SPECIALIST.agentId}.json`);
  const enroll = () => enrollCapability(readFixtureDocuments().descriptor.portable, options);
  /** A grant as the user issues it; `now` backdates it. */
  const grant = async (changes = {}, now = undefined) => {
    const scope = { ...reading, ...(now ? { now } : {}) };
    const pin = (await listCapabilities(scope)).rows[0].descriptor_revision;
    return createGrant({
      caller_agent_id: CALLER.agentId, provider_agent_id: SPECIALIST.agentId, capability_id: "text.summarize-bullets", version_major: 1,
      pinned_descriptor_revision: pin, data_categories: ["user-supplied-text"], quota: { max_calls: 10, window_ms: 600000 },
      deadline_ms: 60000, root_budget: { max_subtasks: 3, max_reserved_tokens: 30000 }, valid_for_ms: 30 * DAY, ...changes,
    }, { ...scope, actor: "user" });
  };
  const grants = () => listGrants(options).map((item) => [item.grant_id, item.revoked_at]);
  const remove = (agentId) => { const plan = planAgentRemoval(agentId, options); return applyAgentRemoval(agentId, { planHash: plan.planHash, confirmation: plan.confirmationPhrase }, options); };
  const manifest = (archive) => JSON.parse(readFileSync(path.join(archive, "manifest.json"), "utf8"));
  return { fixture, options, reading, enrollment, enroll, grant, grants, remove, manifest };
}
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
const sorted = (ids) => [...ids].sort();

test("removing a provider archives its enrollment and revokes every grant that names it; a restore brings back the enrollment and no grant", async t => {
  const p = peers(t);
  p.enroll();
  setHostSwitch(true, { ...p.options, actor: "user" });
  const expired = await p.grant({}, ago(40)), active = await p.grant(), earlier = await p.grant({}, ago(2));
  const before = revokeGrant(earlier.grant_id, p.options).revoked_at;
  const record = readFileSync(p.enrollment);
  const files = tree(p.fixture.parent);

  const plan = planAgentRemoval(SPECIALIST.agentId, p.options);
  assert.equal(plan.removable, true, JSON.stringify(plan.blockers));
  assert.deepEqual(plan.communication, {
    agentId: SPECIALIST.agentId, enrollment: { capabilityId: "text.summarize-bullets", capabilityVersion: "1.0.0" }, peerToken: false,
    // The grant that is already revoked is not listed; the expired one is, so that no clock decides.
    grants: [expired, active].sort((a, b) => (a.grant_id < b.grant_id ? -1 : 1)).map((item) => ({ grantId: item.grant_id, role: "provider", peerAgentId: CALLER.agentId, capabilityId: "text.summarize-bullets", versionMajor: 1, expiresAt: item.expires_at })),
  });
  assert.deepEqual(plan.moves.filter((move) => move.kind === "enrollment"), [{ kind: "enrollment", from: p.enrollment }]);
  assert.deepEqual(tree(p.fixture.parent), files, "a plan reads only");
  assert.deepEqual(p.grants().filter(([, revoked]) => revoked).map(([id]) => id), [earlier.grant_id]);

  const result = applyAgentRemoval(SPECIALIST.agentId, { planHash: plan.planHash, confirmation: plan.confirmationPhrase }, p.options);
  assert.deepEqual([result.grantsRevoked, Object.hasOwn(result, "grantsNotRevoked"), result.moved], [2, false, plan.moves.length]);
  assert.ok(p.grants().every(([, revoked]) => typeof revoked === "string"), "no grant that names the agent is left in force");
  assert.equal(p.grants().find(([id]) => id === earlier.grant_id)[1], before, "an earlier revocation keeps its time");
  const archived = path.join(result.archive, "enrollment", "communication", "enrollments", `${SPECIALIST.agentId}.json`);
  assert.deepEqual([existsSync(p.enrollment), readFileSync(archived).equals(record), readEnrollments(p.options).records.length], [false, true, 0]);
  assert.deepEqual(p.manifest(result.archive).communication, { agentId: SPECIALIST.agentId, grantsRevoked: sorted([expired.grant_id, active.grant_id]), grantsNotRevoked: [], peerTokenRevoked: false });
  // The caller is left without a grant and says so.
  assert.deepEqual(callerEligibility(CALLER.agentId, p.reading), { eligible: false, reason: "no_active_grant" });
  assert.deepEqual((await agentCommunicationViews(p.reading)).get(CALLER.agentId).caller.blockers, [{ code: "grant-missing", reference: "text.summarize-bullets@1" }]);
  const revokedAt = p.grants();

  // A manifest whose record of the removal is damaged stops the restore before a file is back.
  const manifestFile = path.join(result.archive, "manifest.json"), intact = readFileSync(manifestFile, "utf8");
  const damaged = JSON.parse(intact);
  delete damaged.communication.grantsRevoked;
  writeFileSync(manifestFile, JSON.stringify(damaged));
  assert.throws(() => restoreAgentRemoval(result.archive, p.options), TypeError);
  assert.deepEqual([existsSync(p.fixture.agents.specialist.project), existsSync(p.enrollment), existsSync(p.fixture.agents.specialist.contractPath)], [false, false, false]);
  writeFileSync(manifestFile, intact);
  const restored = restoreAgentRemoval(result.archive, p.options);
  assert.deepEqual(restored.communication, { enrollmentRestored: true, grantsRestored: 0, grantsRevoked: 2 });
  assert.equal(readFileSync(p.enrollment).equals(record), true, "the enrollment the user reviewed comes back byte for byte");
  assert.deepEqual((await listCapabilities(p.reading)).rows.map((row) => [row.agent_id, row.declared, row.evidence.status]), [[SPECIALIST.agentId, true, "verified"]]);
  assert.deepEqual(p.grants(), revokedAt, "a restore changes no grant");
  assert.deepEqual(callerEligibility(CALLER.agentId, p.reading), { eligible: false, reason: "no_active_grant" });
  assert.equal((await agentCommunicationViews(p.reading)).get(CALLER.agentId).caller.ready, false);
  // Only the user gives authority back, with a new grant.
  await p.grant();
  assert.deepEqual(callerEligibility(CALLER.agentId, p.reading), { eligible: true, reason: null });
});

test("removing a caller revokes its grants and its peer token and leaves the provider's enrollment alone", async t => {
  const p = peers(t);
  p.enroll();
  setHostSwitch(true, { ...p.options, actor: "user" });
  const issued = await p.grant();
  // Another caller of the same provider: its grant is no business of this removal.
  p.fixture.addAgent("other", { ...CALLER, agentId: "other-caller", name: "Other Caller", folder: "other-caller" });
  const foreign = await p.grant({ caller_agent_id: "other-caller" });
  const own = [{ grantId: issued.grant_id, role: "caller", peerAgentId: SPECIALIST.agentId, capabilityId: "text.summarize-bullets", versionMajor: 1, expiresAt: issued.expires_at }];
  // A grant alone, without an enrollment or a token, is enough for the plan to list it.
  assert.deepEqual(planAgentRemoval(CALLER.agentId, p.options).communication, { agentId: CALLER.agentId, enrollment: null, grants: own, peerToken: false });
  const token = issuePeerToken({ agent_id: CALLER.agentId }, p.options);
  const record = readFileSync(p.enrollment);

  const plan = planAgentRemoval(CALLER.agentId, p.options);
  assert.deepEqual(plan.communication, { agentId: CALLER.agentId, enrollment: null, peerToken: true, grants: own });
  assert.equal(plan.moves.some((move) => move.kind === "enrollment"), false);
  assert.deepEqual(verifyPeerToken(token, p.options), { caller_agent_id: CALLER.agentId });

  const result = applyAgentRemoval(CALLER.agentId, { planHash: plan.planHash, confirmation: plan.confirmationPhrase }, p.options);
  assert.equal(result.grantsRevoked, 1);
  assert.deepEqual(p.manifest(result.archive).communication, { agentId: CALLER.agentId, grantsRevoked: [issued.grant_id], grantsNotRevoked: [], peerTokenRevoked: true });
  assert.deepEqual(listPeerTokens(p.options), [{ agent_id: CALLER.agentId, state: "revoked", issued_at: listPeerTokens(p.options)[0].issued_at }]);
  assert.equal(readFileSync(p.enrollment).equals(record), true);
  assert.deepEqual(p.grants().find(([id]) => id === foreign.grant_id), [foreign.grant_id, null], "the other caller keeps its grant");
  // The provider's card still lists both callers, with this one's grant revoked.
  assert.deepEqual((await agentCommunicationViews(p.reading)).get(SPECIALIST.agentId).provider.callers.map((item) => [item.callerAgentId, item.state]), [["other-caller", "active"], [CALLER.agentId, "revoked"]]);

  const restored = restoreAgentRemoval(result.archive, p.options);
  assert.deepEqual(restored.communication, { enrollmentRestored: false, grantsRestored: 0, grantsRevoked: 1 });
  assert.deepEqual(p.grants().find(([id]) => id === foreign.grant_id), [foreign.grant_id, null]);
  // The restored Contract is the one the old token was bound to, and the token still does not work.
  assert.throws(() => verifyPeerToken(token, p.options), { code: "peer_authorization_denied", reason: "token_revoked" });
  assert.deepEqual(callerEligibility(CALLER.agentId, p.reading), { eligible: false, reason: "no_active_grant" });
});

test("a live peer token alone is listed and revoked, and a grant issued after the plan was shown changes the plan", async t => {
  const p = peers(t);
  p.enroll();
  const first = await p.grant({}, ago(3));
  issuePeerToken({ agent_id: CALLER.agentId }, p.options);
  revokeGrant(first.grant_id, p.options);
  const plan = planAgentRemoval(CALLER.agentId, p.options);
  assert.deepEqual(plan.communication, { agentId: CALLER.agentId, enrollment: null, grants: [], peerToken: true });

  // The user issues a grant while the plan is on screen: the confirmation no longer covers what would be revoked.
  const late = await p.grant();
  assert.throws(() => applyAgentRemoval(CALLER.agentId, { planHash: plan.planHash, confirmation: plan.confirmationPhrase }, p.options), { code: "plan_changed" });
  assert.deepEqual([existsSync(p.fixture.agents.caller.project), p.grants().find(([id]) => id === late.grant_id)[1], listPeerTokens(p.options)[0].state], [true, null, "live"]);
  revokeGrant(late.grant_id, p.options);

  assert.equal(planAgentRemoval(CALLER.agentId, p.options).planHash, plan.planHash, "the same records give the same plan");
  const result = applyAgentRemoval(CALLER.agentId, { planHash: plan.planHash, confirmation: plan.confirmationPhrase }, p.options);
  assert.deepEqual([result.grantsRevoked, listPeerTokens(p.options)[0].state], [0, "revoked"]);
  assert.deepEqual(p.manifest(result.archive).communication, { agentId: CALLER.agentId, grantsRevoked: [], grantsNotRevoked: [], peerTokenRevoked: true });
});

test("an enrollment file that cannot be read is still archived, and a peer token that cannot be revoked does not stop the removal", async t => {
  const p = peers(t);
  p.enroll();
  writeFileSync(p.enrollment, "not a record\n");
  const plan = planAgentRemoval(SPECIALIST.agentId, p.options);
  assert.deepEqual(plan.communication, { agentId: SPECIALIST.agentId, enrollment: { capabilityId: null, capabilityVersion: null }, grants: [], peerToken: false });
  const result = applyAgentRemoval(SPECIALIST.agentId, { planHash: plan.planHash, confirmation: plan.confirmationPhrase }, p.options);
  assert.deepEqual([result.grantsRevoked, existsSync(p.enrollment), readFileSync(path.join(result.archive, "enrollment", "communication", "enrollments", `${SPECIALIST.agentId}.json`), "utf8")], [0, false, "not a record\n"]);

  // Another operation holds the caller's token record.
  const token = issuePeerToken({ agent_id: CALLER.agentId }, p.options);
  const lock = path.join(p.fixture.stateRoot, "private", "communication", "tokens", `${CALLER.agentId}.json.lock`);
  writeFileSync(lock, JSON.stringify({ schema: "pritha-local-file-lock-v1", token: "held", pid: process.pid, hostname: os.hostname(), created_at: new Date().toISOString() }));
  const removed = p.remove(CALLER.agentId);
  assert.deepEqual([removed.ok, removed.grantsRevoked, p.manifest(removed.archive).communication.peerTokenRevoked, listPeerTokens(p.options)[0].state], [true, 0, false, "live"]);
  // The token is bound to a Contract that is no longer there.
  assert.throws(() => verifyPeerToken(token, p.options), { code: "peer_authorization_denied", reason: "contract_changed" });
  rmSync(lock);
  restoreAgentRemoval(removed.archive, p.options);
  assert.deepEqual(listPeerTokens(p.options)[0].state, "revoked", "the restore revokes it before the Contract is back");
  assert.throws(() => verifyPeerToken(token, p.options), { code: "peer_authorization_denied", reason: "token_revoked" });
});

test("a revoked token, another agent's token and another agent's enrollment are not this agent's records", async t => {
  const p = peers(t);
  // The caller holds a live token; the specialist has nothing of its own.
  issuePeerToken({ agent_id: CALLER.agentId }, p.options);
  assert.equal(Object.hasOwn(planAgentRemoval(SPECIALIST.agentId, p.options), "communication"), false);
  assert.equal(planAgentRemoval(CALLER.agentId, p.options).communication.peerToken, true);
  // A token that is already revoked is nothing to revoke.
  issuePeerToken({ agent_id: SPECIALIST.agentId }, p.options);
  const second = planAgentRemoval(SPECIALIST.agentId, p.options);
  assert.deepEqual(second.communication, { agentId: SPECIALIST.agentId, enrollment: null, grants: [], peerToken: true });
  revokePeerToken(SPECIALIST.agentId, p.options);
  assert.deepEqual(listPeerTokens(p.options).map((item) => [item.agent_id, item.state]).sort(), [[CALLER.agentId, "live"], [SPECIALIST.agentId, "revoked"]].sort());
  assert.equal(Object.hasOwn(planAgentRemoval(SPECIALIST.agentId, p.options), "communication"), false);

  // A project without an authored ID beside an agent whose ID is the word a missing ID would print as.
  p.fixture.addAgent("named", { ...SPECIALIST, agentId: "null", name: "Null Named", folder: "null-named" });
  const stored = enrollCapability({ ...readFixtureDocuments().descriptor.portable, agent_id: "null" }, p.options).file;
  const folder = path.join(p.fixture.agentParent, "plain-folder");
  mkdirSync(path.join(folder, "delivery"), { recursive: true });
  writeFileSync(path.join(folder, "AGENTS.md"), "# Plain folder\n");
  writeFileSync(path.join(folder, "delivery", "outcome-lineage.json"), JSON.stringify({ schema: "pritha-child-outcome-lineage-v1" }));
  const plain = planAgentRemoval(folder, p.options);
  assert.deepEqual([plain.removable, Object.hasOwn(plain, "communication"), plain.moves.map((move) => move.kind)], [true, false, ["project"]]);
  applyAgentRemoval(folder, { planHash: plain.planHash, confirmation: plain.confirmationPhrase }, p.options);
  assert.equal(existsSync(stored), true, "the other agent's enrollment stays where it is");
});

test("an agent that never took part in communication has the plan, the hash, the manifest and the results it always had", t => {
  const f = fixture(t), id = "agent-" + "d".repeat(24);
  f.agent("plain-agent", id);
  const plan = planAgentRemoval(id, f.options);
  assert.equal(Object.hasOwn(plan, "communication"), false);
  assert.equal(plan.moves.some((move) => move.kind === "enrollment"), false);
  const { removable: _removable, confirmationPhrase: _phrase, planHash, ...body } = plan;
  assert.deepEqual(Object.keys(body), ["schema", "agentId", "name", "projectPath", "moves", "blockers", "archiveRoot"]);
  assert.equal(planHash, `sha256:${createHash("sha256").update(JSON.stringify(body)).digest("hex")}`);
  const result = applyAgentRemoval(id, { planHash, confirmation: plan.confirmationPhrase }, f.options);
  assert.deepEqual(Object.keys(result), ["ok", "archive", "moved", "name", "registryRebuilt"]);
  assert.equal(Object.hasOwn(JSON.parse(readFileSync(path.join(result.archive, "manifest.json"), "utf8")), "communication"), false);
  assert.deepEqual(Object.keys(restoreAgentRemoval(result.archive, f.options)), ["ok", "restored", "name", "registryRebuilt"]);
  assert.equal(existsSync(path.join(f.stateRoot, "private")), false, "no communication state appears for such an agent");
  assert.equal(existsSync(path.join(f.memoryRoot, "communication")), false);
});

test("a removal whose files cannot be moved revokes nothing", async t => {
  const p = peers(t);
  p.enroll();
  const issued = await p.grant();
  const record = readFileSync(p.enrollment);
  const plan = planAgentRemoval(SPECIALIST.agentId, p.options);
  // The project cannot leave its parent; the enrollment and the documents move first and are put back.
  chmodSync(p.fixture.agentParent, 0o500);
  try { assert.throws(() => applyAgentRemoval(SPECIALIST.agentId, { planHash: plan.planHash, confirmation: plan.confirmationPhrase }, p.options), { code: "removal_failed" }); }
  finally { chmodSync(p.fixture.agentParent, 0o700); }
  assert.deepEqual(p.grants(), [[issued.grant_id, null]], "the grant is still in force");
  assert.deepEqual([readFileSync(p.enrollment).equals(record), existsSync(p.fixture.agents.specialist.project), existsSync(p.fixture.agents.specialist.contractPath)], [true, true, true]);
  assert.equal(planAgentRemoval(SPECIALIST.agentId, p.options).planHash, plan.planHash);
  const [archive] = readdirSync(plan.archiveRoot);
  const failed = p.manifest(path.join(plan.archiveRoot, archive));
  assert.deepEqual([failed.status, failed.completed, failed.communication.grantsRevoked], [undefined, [], []]);
  assert.throws(() => restoreAgentRemoval(path.join(plan.archiveRoot, archive), p.options), { code: "archive_invalid" });
  assert.deepEqual(p.grants(), [[issued.grant_id, null]]);
});

test("a grant that could not be revoked is reported, and nothing is restored until it is revoked", async t => {
  const p = peers(t);
  p.enroll();
  const locked = await p.grant({}, ago(1)), free = await p.grant();
  // Another operation holds the grant's file.
  const lock = path.join(p.fixture.stateRoot, "private", "communication", "grants", `${locked.grant_id}.json.lock`);
  writeFileSync(lock, JSON.stringify({ schema: "pritha-local-file-lock-v1", token: "held", pid: process.pid, hostname: os.hostname(), created_at: new Date().toISOString() }));
  const result = p.remove(SPECIALIST.agentId);
  assert.deepEqual([result.ok, result.grantsRevoked, result.grantsNotRevoked], [true, 1, 1]);
  assert.deepEqual(p.manifest(result.archive).communication, { agentId: SPECIALIST.agentId, grantsRevoked: [free.grant_id], grantsNotRevoked: [locked.grant_id], peerTokenRevoked: false });
  assert.deepEqual(p.grants().map(([id, revoked]) => [id, Boolean(revoked)]).sort(), [[free.grant_id, true], [locked.grant_id, false]].sort());
  assert.equal(existsSync(p.fixture.agents.specialist.project), false, "the agent is removed; the grant names an agent that no longer exists");

  // While it cannot be revoked, the agent does not come back with it.
  assert.throws(() => restoreAgentRemoval(result.archive, p.options), { code: "restore_grants_not_revoked" });
  assert.deepEqual([existsSync(p.fixture.agents.specialist.project), existsSync(p.enrollment), p.manifest(result.archive).status], [false, false, "removed"]);
  rmSync(lock);
  // While the grants cannot be read, nobody knows that none is left: nothing is restored either.
  const store = path.dirname(lock);
  renameSync(store, `${store}.aside`);
  writeFileSync(store, "not a directory\n");
  assert.throws(() => restoreAgentRemoval(result.archive, p.options), { code: "restore_grants_not_revoked" });
  assert.deepEqual([existsSync(p.fixture.agents.specialist.project), existsSync(p.enrollment), p.manifest(result.archive).status], [false, false, "removed"]);
  rmSync(store);
  renameSync(`${store}.aside`, store);
  const restored = restoreAgentRemoval(result.archive, p.options);
  assert.deepEqual(restored.communication, { enrollmentRestored: true, grantsRestored: 0, grantsRevoked: 2 });
  assert.ok(p.grants().every(([, revoked]) => typeof revoked === "string"));
  assert.deepEqual(p.manifest(result.archive).communication, { agentId: SPECIALIST.agentId, grantsRevoked: [free.grant_id, locked.grant_id], grantsNotRevoked: [], peerTokenRevoked: false });
  assert.deepEqual([existsSync(p.fixture.agents.specialist.project), existsSync(p.enrollment)], [true, true]);
  assert.deepEqual(callerEligibility(CALLER.agentId, p.reading).eligible, false);
});

test("a restore looks at the grants again: one that the removal never saw is revoked before the agent comes back", async t => {
  const p = peers(t);
  p.enroll();
  const issued = await p.grant();
  const result = p.remove(SPECIALIST.agentId);
  assert.equal(result.grantsRevoked, 1);
  // A grant that names the removed agent and is in force, as one issued in the instant of the removal would be,
  // and one that names other agents only.
  const store = path.join(p.fixture.stateRoot, "private", "communication", "grants");
  const copy = (grantId, changes) => writeFileSync(path.join(store, `${grantId}.json`), `${JSON.stringify({ ...JSON.parse(readFileSync(path.join(store, `${issued.grant_id}.json`), "utf8")), grant_id: grantId, revoked_at: null, ...changes })}\n`, { mode: 0o600 });
  const unseen = "grant_" + "u".repeat(24), foreign = "grant_" + "f".repeat(24);
  copy(unseen, {});
  copy(foreign, { provider_agent_id: "another-provider", caller_agent_id: "another-caller" });
  assert.deepEqual(p.grants().filter(([, revoked]) => !revoked).map(([id]) => id).sort(), [foreign, unseen]);
  const restored = restoreAgentRemoval(result.archive, p.options);
  assert.deepEqual(restored.communication, { enrollmentRestored: true, grantsRestored: 0, grantsRevoked: 2 });
  assert.deepEqual(p.grants().filter(([, revoked]) => !revoked).map(([id]) => id), [foreign], "a grant between other agents is not touched");
  assert.deepEqual(p.manifest(result.archive).communication.grantsRevoked, [issued.grant_id, unseen]);
  assert.deepEqual(callerEligibility(CALLER.agentId, p.reading).eligible, false);
});

test("grants that cannot be read block the removal", async t => {
  const p = peers(t);
  p.enroll();
  await p.grant();
  const store = path.join(p.fixture.stateRoot, "private", "communication", "grants");
  renameSync(store, `${store}.aside`);
  writeFileSync(store, "not a directory\n");
  const plan = planAgentRemoval(SPECIALIST.agentId, p.options);
  assert.deepEqual([plan.removable, plan.blockers.map((blocker) => blocker.code), Object.hasOwn(plan, "communication")], [false, ["communication_unreadable"], false]);
  assert.throws(() => applyAgentRemoval(SPECIALIST.agentId, { planHash: plan.planHash, confirmation: plan.confirmationPhrase }, p.options), { code: "removal_blocked" });
  assert.deepEqual([existsSync(p.fixture.agents.specialist.project), existsSync(p.enrollment)], [true, true]);
});

test("the removal route passes the communication part of the plan on, and the dialog says that grants are revoked for good", () => {
  const route = readFileSync("interfaces/control-center/src/app/api/agents/[id]/remove/route.ts", "utf8");
  assert.ok(route.includes("...(plan.communication ? { communication: plan.communication } : {}),"));
  assert.ok(route.includes("...(result.grantsRevoked === undefined ? {} : { grantsRevoked: result.grantsRevoked }), ...(result.grantsNotRevoked ? { grantsNotRevoked: result.grantsNotRevoked } : {}) });"));
  const dialog = readFileSync("interfaces/control-center/src/components/agents/AgentsOperatorExperience.tsx", "utf8");
  assert.ok(dialog.includes("{removal.plan.communication?.grants.length ? ` Grants between this agent and other agents are revoked for good (${removal.plan.communication.grants.length}): a restore does not bring them back.` : \"\"}"));
  assert.ok(dialog.includes('enrollment: "capability enrollment"'));
  assert.ok(dialog.includes("grantsRevoked: json.grantsRevoked, grantsNotRevoked: json.grantsNotRevoked"));
});
