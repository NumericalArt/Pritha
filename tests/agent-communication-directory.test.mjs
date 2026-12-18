import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  activeGrants, describeCapability, discoverCapabilities, enrollCapability, enrollmentDirectory, listCapabilities,
  planEnrollment, readEnrollments, resolveBinding,
} from "../scripts/agent-communication/directory.mjs";
import { CALLER, SPECIALIST, catalogArtifact, communicationFixture, communicationLines, readFixtureDocuments } from "./helpers/agent-communication-fixture.mjs";

const NOW = "2026-11-16T10:00:00.000Z";
const HEAD = "a".repeat(40);
const sha = text => createHash("sha256").update(text).digest("hex");
const portable = (changes = {}) => ({ ...structuredClone(readFixtureDocuments().descriptor.portable), ...changes });
const verified = (head = HEAD) => () => ({ verification: { status: "verified", head, reason: "current" }, run: { updatedAt: "2026-11-16T08:00:00.000Z" } });
const running = () => ({ state: "running" });
const refused = reason => ({ code: "communication_enrollment_refused", reason });

function setup(t, extra = {}) {
  const fixture = communicationFixture(t);
  const options = { ...fixture.options, now: NOW, readiness: verified(), observeRuntime: running, ...extra };
  return { fixture, options };
}

const grantFor = (pin, changes = {}) => ({ ...structuredClone(readFixtureDocuments().grant), pinned_descriptor_revision: pin, ...changes });
const query = (changes = {}) => ({ caller_agent_id: CALLER.agentId, capability_id: "text.summarize-bullets", version_major: 1, ...changes });
async function currentRevision(options, agentId = SPECIALIST.agentId) {
  return (await listCapabilities(options)).rows.find(row => row.agent_id === agentId).descriptor_revision;
}

test("enrollment checks the declaration against the protected verifier and stores a user-reviewed record", async t => {
  const { fixture, options } = setup(t);
  const { specialist } = fixture.agents;
  const plan = planEnrollment(portable(), options);
  assert.equal(plan.record.binding.route, SPECIALIST.route);
  assert.equal(plan.record.evidence_revision, `sha256:${sha(fs.readFileSync(specialist.verifierPath))}`);
  assert.equal(plan.record.contract_revision, `sha256:${sha(fs.readFileSync(specialist.contractPath))}`);
  assert.equal(plan.record.instance_key, fixture.instanceKey);
  assert.equal(plan.record.reviewed_by, "user");
  assert.equal(fs.existsSync(enrollmentDirectory(options)), false, "planning writes nothing");

  const { file } = enrollCapability(portable(), options);
  assert.equal(file, path.join(fixture.memoryRoot, "communication", "enrollments", `${SPECIALIST.agentId}.json`));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(readEnrollments(options), { records: [plan.record], issues: [] });
  assert.throws(() => enrollCapability(portable(), options), refused("enrollment-exists"));
  assert.ok(enrollCapability(portable({ summary: "Short bullet summaries." }), { ...options, replace: true }));

  // The declared example must be one of the protected examples, and every
  // successful protected example must fit the declared schemas.
  const unprotected = { input: { text: "Other text.", bullets: 1 }, output: { bullets: ["Other text."] } };
  assert.throws(() => planEnrollment(portable({ example: unprotected }), options), refused("example-not-protected"));
  const narrow = portable();
  narrow.output_schema.properties.bullets.minItems = 2;
  assert.throws(() => planEnrollment(narrow, options), { ...refused("protected-example-invalid"), example: 1 });
  assert.throws(() => planEnrollment(portable({ unknown: true }), options), refused("declaration-invalid"));
  assert.throws(() => planEnrollment(portable({ agent_id: "fixture-missing" }), options), refused("agent-not-found"));
  // Another agent's protected examples are not the summarizer's.
  fixture.addAgent("other", { ...CALLER, agentId: "fixture-other-product", folder: "other-product", contractLines: [] });
  assert.throws(() => planEnrollment(portable({ agent_id: "fixture-other-product" }), options), refused("protected-example-invalid"));
  // The agent's own Contract decides whether it may be bound as a provider. The specialist above has no A2A
  // section (a legacy agent), so the enrollment alone declares it. An enabled section must name the provider role
  // and this capability; a client, a discovery-only agent and an enabled section that is not valid are never bound.
  const declaring = (name, contractLines) => { const agentId = `fixture-declaring-${name}`; fixture.addAgent(name, { ...SPECIALIST, agentId, folder: `declaring-${name}`, contractLines }); return portable({ agent_id: agentId }); };
  const client = { mode: "client", consumes: ["notes.extract@1"] };
  assert.throws(() => planEnrollment(portable({ agent_id: CALLER.agentId }), options), refused("contract-role"));
  assert.throws(() => planEnrollment(declaring("client", communicationLines(client)), options), refused("contract-role"));
  assert.throws(() => planEnrollment(declaring("discovery", communicationLines({ mode: "discovery-only", consumes: ["notes.extract@1"] })), options), refused("contract-role"));
  assert.throws(() => planEnrollment(declaring("invalid", communicationLines({ mode: "provider", provides: "text.summarize-bullets" }, { "A2A auth": "none-local-only" })), options), refused("contract-role"));
  assert.throws(() => planEnrollment(declaring("another", communicationLines({ mode: "provider", provides: "notes.extract" })), options), refused("contract-capability"));
  assert.throws(() => planEnrollment(declaring("both-another", communicationLines({ mode: "both", consumes: ["notes.extract@1"], provides: "notes.brief" })), options), refused("contract-capability"));
  for (const [name, lines] of [
    ["provider", communicationLines({ mode: "provider", provides: "text.summarize-bullets" })],
    ["both", communicationLines({ mode: "both", consumes: ["notes.extract@1"], provides: "text.summarize-bullets" })],
    ["off", communicationLines(client, { "A2A enabled": "false" })],
    ["later", communicationLines(client, { "A2A enabled": "later" })],
  ]) assert.equal(planEnrollment(declaring(name, lines), options).record.agent_id, `fixture-declaring-${name}`, name);
  // The operation is the verifier's single path.
  fixture.addAgent("multi", { ...SPECIALIST, agentId: "fixture-multi-route", folder: "multi-route", checks: [...SPECIALIST.checks, { path: "/other", input_json: { text: "A.", bullets: 1 }, expected_json: { bullets: ["A."] } }] });
  assert.throws(() => planEnrollment(portable({ agent_id: "fixture-multi-route" }), options), refused("multiple-routes"));
  // A changed verifier no longer matches the Outcome pin.
  fs.appendFileSync(specialist.verifierPath, "// changed\n");
  assert.throws(() => planEnrollment(portable(), options), refused("verifier-changed"));
});

test("only identified agents of this instance with a project inside the agent parent qualify", async t => {
  const { fixture, options } = setup(t);
  const contracts = path.join(fixture.memoryRoot, "contracts");
  const write = (name, frontmatter, title) => fs.writeFileSync(path.join(contracts, name), catalogArtifact({ type: "agent-contract", status: "accepted", ...frontmatter }, `# Agent Project Contract: ${title}\n\n- Agent name: ${title}`));
  // Legacy identity: no authored agent_id.
  fs.mkdirSync(path.join(fixture.agentParent, "legacy-helper"));
  fs.writeFileSync(path.join(fixture.agentParent, "legacy-helper", "AGENTS.md"), "# Legacy helper\n");
  write("legacy.md", { id: "contract-legacy", project_path: path.join(fixture.agentParent, "legacy-helper") }, "Legacy Helper");
  // Another instance's contract.
  write("foreign.md", { id: "contract-foreign", agent_id: "fixture-foreign", instance_key: "pritha-ffffffffffffffffffffffff", project_path: fixture.agents.specialist.project }, "Foreign");
  // A project outside the agent parent.
  fs.mkdirSync(path.join(fixture.parent, "outside", "elsewhere"), { recursive: true });
  write("outside.md", { id: "contract-outside", agent_id: "fixture-outside", project_path: path.join(fixture.parent, "outside", "elsewhere") }, "Outside");
  assert.throws(() => planEnrollment(portable({ agent_id: "legacy-helper" }), options), refused("agent-not-found"));
  assert.throws(() => planEnrollment(portable({ agent_id: "fixture-foreign" }), options), refused("agent-not-found"));
  assert.throws(() => planEnrollment(portable({ agent_id: "fixture-outside" }), options), refused("identity-conflict"));

  // An enrolled agent whose project gains a second identity is excluded.
  enrollCapability(portable(), options);
  const grants = [grantFor(await currentRevision(options))];
  assert.equal((await discoverCapabilities(query(), { ...options, grants })).candidates.length, 1);
  write("duplicate.md", { id: "contract-duplicate", agent_id: "fixture-duplicate", project_path: fixture.agents.specialist.project }, "Duplicate");
  assert.equal((await listCapabilities(options)).rows[0].excluded, "identity-conflict");
  assert.deepEqual((await discoverCapabilities(query(), { ...options, grants })).candidates, []);
  await assert.rejects(describeCapability({ ...query(), agent_id: SPECIALIST.agentId }, { ...options, grants }), { code: "peer_no_match" });
});

test("enrollments stay inside their instance; unsafe files are ignored", async t => {
  const first = setup(t), second = setup(t);
  const { file } = enrollCapability(portable(), first.options);
  assert.deepEqual(readEnrollments(second.options), { records: [], issues: [] });
  const target = enrollmentDirectory(second.options);
  fs.mkdirSync(target, { recursive: true });
  fs.copyFileSync(file, path.join(target, path.basename(file)));
  assert.deepEqual(readEnrollments(second.options), { records: [], issues: [{ file: path.basename(file), code: "foreign-instance" }] });
  fs.rmSync(path.join(target, path.basename(file)));
  fs.symlinkSync(file, path.join(target, `${CALLER.agentId}.json`));
  fs.writeFileSync(path.join(target, "bad name.json"), "{}");
  fs.writeFileSync(path.join(target, "fixture-other.json"), "{\"schema\":\"pritha-capability-enrollment-v1\"}");
  assert.deepEqual(readEnrollments(second.options).issues.map(issue => issue.code).sort(), ["enrollment-invalid", "enrollment-name-invalid", "enrollment-unsafe"]);
  const pin = await currentRevision(first.options);
  assert.deepEqual((await discoverCapabilities(query(), { ...second.options, grants: [grantFor(pin)] })).candidates, []);
});

test("discover reveals nothing without a matching active grant and applies version, data and schema policy", async t => {
  const { options } = setup(t);
  enrollCapability(portable(), options);
  const pin = await currentRevision(options);
  const noMatch = { candidates: [], error: { schema: "pritha-peer-error-v1", code: "peer_no_match", retryable: false } };
  const discover = (q, grants) => discoverCapabilities(query(q), { ...options, grants });
  assert.deepEqual(await discover({}, []), noMatch);
  assert.deepEqual(await discover({}, [grantFor(pin, { caller_agent_id: "fixture-someone-else" })]), noMatch);
  assert.deepEqual(await discover({}, [grantFor(pin, { revoked_at: "2026-11-16T09:00:00.000Z" })]), noMatch);
  assert.deepEqual(await discover({}, [grantFor(pin, { expires_at: "2026-11-16T09:30:00.000Z" })]), noMatch);
  assert.deepEqual(await discover({ version_major: 2 }, [grantFor(pin)]), noMatch);
  assert.deepEqual(await discover({ version_major: 2 }, [grantFor(pin, { version_major: 2 })]), noMatch);
  assert.deepEqual(await discover({ data_categories: ["health-data"] }, [grantFor(pin)]), noMatch);
  assert.deepEqual(await discover({}, [grantFor(pin, { data_categories: ["health-data"] })]), noMatch);
  assert.deepEqual(await discover({ input_sample: { text: "x" } }, [grantFor(pin)]), noMatch);
  assert.deepEqual(await discover({}, [grantFor(`sha256:${"0".repeat(64)}`)]), noMatch);
  await assert.rejects(discover({ capability_id: "Not Valid" }, [grantFor(pin)]), { code: "peer_input_invalid", reason: "invalid:capability_id" });
  await assert.rejects(discover({ provider_hint: "x" }, [grantFor(pin)]), { code: "peer_input_invalid", reason: "unknown_field" });

  const found = await discover({ input_sample: { text: "One. Two.", bullets: 1 }, data_categories: ["user-supplied-text"] }, [grantFor(pin), { schema: "not-a-grant" }]);
  assert.equal(found.candidates.length, 1);
  const [candidate] = found.candidates;
  assert.equal(candidate.descriptor_revision, pin);
  assert.equal(Object.hasOwn(candidate, "binding_ref"), false);
  assert.deepEqual(candidate.evidence.status, "verified");
  assert.equal(candidate.availability.state, "running");
  assert.equal(JSON.stringify(found).includes(options.root), false, "no host path reaches a caller");
  assert.equal(activeGrants([grantFor(pin)], "2026-11-15T08:00:00.000Z").length, 0, "not yet issued");
});

test("ranking orders at most three verified survivors: available first, then goal overlap", async t => {
  const { fixture, options } = setup(t);
  const providers = ["alpha", "bravo", "charlie", "delta", "echo"].map(name => `fixture-summarizer-${name}`);
  const summaries = { alpha: "Summarizes text.", bravo: "Summarizes meeting notes into bullets.", charlie: "Turns meeting notes into bullet points.", delta: "Summarizes text into bullets.", echo: "Summarizes text." };
  for (const agentId of providers) {
    const short = agentId.split("-").at(-1);
    fixture.addAgent(short, { ...SPECIALIST, agentId, name: `Summarizer ${short}`, folder: `summarizer-${short}` });
    enrollCapability(portable({ agent_id: agentId, summary: summaries[short] }), options);
  }
  const offline = new Set([fixture.agents.bravo.project]);
  const observed = { ...options, observeRuntime: projectPath => ({ state: offline.has(projectPath) ? "unavailable" : "running" }) };
  const grants = [];
  for (const agentId of providers) grants.push(grantFor(await currentRevision(observed, agentId), { provider_agent_id: agentId, grant_id: `grant_${agentId.replaceAll("-", "_")}_0001` }));
  const { candidates } = await discoverCapabilities(query({ goal: "Meeting notes into bullets" }), { ...observed, grants });
  assert.deepEqual(candidates.map(item => item.portable.agent_id), ["fixture-summarizer-charlie", "fixture-summarizer-delta", "fixture-summarizer-alpha"]);
  assert.ok(candidates.every(item => item.availability.state === "running"));
  const all = await discoverCapabilities(query({ goal: "meeting notes" }), { ...observed, grants: grants.filter(grant => /bravo|echo/.test(grant.provider_agent_id)) });
  assert.deepEqual(all.candidates.map(item => [item.portable.agent_id, item.availability.state]), [["fixture-summarizer-echo", "running"], ["fixture-summarizer-bravo", "unavailable"]]);
});

test("stale evidence and offline agents are reported as separate states", async t => {
  const { fixture, options } = setup(t, { observeRuntime: undefined });
  const { specialist } = fixture.agents;
  enrollCapability(portable(), options);
  const describe = (extra = {}, changes = {}) => describeCapability({ ...query(), agent_id: SPECIALIST.agentId, ...changes }, { ...options, ...extra });

  // Offline: verified but unavailable, observed with the real service-record rule.
  let { rows } = await listCapabilities(options);
  assert.deepEqual([rows[0].evidence.status, rows[0].availability], ["verified", "unavailable"]);
  const pin = rows[0].descriptor_revision;
  const grants = [grantFor(pin)];
  const served = await fixture.startAgent("specialist");
  const described = await describe({ grants });
  assert.deepEqual([described.descriptor.evidence.status, described.descriptor.availability.state, described.pinned], ["verified", "running", true]);
  assert.equal(served.observed.requests.length, 0, "observing availability sends no product input");
  assert.equal(described.descriptor.descriptor_revision, pin, "availability is not part of the revision");

  // Unverified and stale results from readiness; a new commit changes the revision.
  assert.equal((await describe({ grants, readiness: () => ({ verification: { status: "unverified", reason: "no-current-evidence" } }) })).descriptor.evidence.status, "unverified");
  assert.equal((await describe({ grants, readiness: () => ({ verification: { status: "stale", reason: "workspace_revision_changed" } }) })).descriptor.evidence.status, "stale");
  const rebuilt = await describe({ grants, readiness: verified("b".repeat(40)) });
  assert.notEqual(rebuilt.descriptor.descriptor_revision, pin);
  assert.equal(rebuilt.pinned, false);
  assert.deepEqual((await discoverCapabilities(query(), { ...options, grants, readiness: verified("b".repeat(40)) })).candidates, []);
  // The default readiness reader finds no build evidence in the fixture.
  assert.equal((await describe({ grants, readiness: undefined })).descriptor.evidence.status, "unverified");

  // A Contract change makes the same declaration stale; a named old revision is refused.
  fs.appendFileSync(specialist.contractPath, "- Note: revised.\n");
  ({ rows } = await listCapabilities(options));
  assert.deepEqual([rows[0].evidence.status, rows[0].evidence.reason], ["stale", "contract-changed"]);
  await assert.rejects(describe({ grants }, { descriptor_revision: pin }), { code: "peer_evidence_stale" });
  assert.deepEqual((await discoverCapabilities(query(), { ...options, grants })).candidates, []);
  fs.writeFileSync(specialist.contractPath, fs.readFileSync(specialist.contractPath, "utf8").replace("- Note: revised.\n", ""));
  assert.equal((await listCapabilities(options)).rows[0].descriptor_revision, pin);
  // A changed verifier is stale too, even with an unchanged schema: whether the
  // Outcome pin no longer matches, or a revised Outcome pins the new verifier.
  const originalOutcome = fs.readFileSync(specialist.outcomePath, "utf8");
  fs.appendFileSync(specialist.verifierPath, "// changed\n");
  ({ rows } = await listCapabilities(options));
  assert.deepEqual([rows[0].evidence.status, rows[0].evidence.reason], ["stale", "verifier-changed"]);
  fs.writeFileSync(specialist.outcomePath, originalOutcome.replace(/sha256:[a-f0-9]{64}/, `sha256:${sha(fs.readFileSync(specialist.verifierPath))}`));
  ({ rows } = await listCapabilities(options));
  assert.deepEqual([rows[0].evidence.status, rows[0].evidence.reason], ["stale", "verifier-changed"]);
  assert.notEqual(rows[0].descriptor_revision, pin);
});

test("describe needs an active grant, the granted major version, and resolves its binding only on the host", async t => {
  const { fixture, options } = setup(t);
  enrollCapability(portable(), options);
  const pin = await currentRevision(options);
  const ask = (changes, grants = [grantFor(pin)]) => describeCapability({ ...query(), agent_id: SPECIALIST.agentId, ...changes }, { ...options, grants });
  await assert.rejects(ask({}, []), { code: "peer_no_match" });
  await assert.rejects(ask({ agent_id: CALLER.agentId }), { code: "peer_no_match" });
  await assert.rejects(ask({ version_major: 2 }), { code: "peer_version_mismatch" });
  await assert.rejects(ask({}, [grantFor(pin, { version_major: 2 })]), { code: "peer_version_mismatch" });
  const { descriptor } = await ask({ descriptor_revision: pin });
  assert.equal(descriptor.portable.agent_id, SPECIALIST.agentId);
  // The binding reference stays on the host side.
  const listed = await listCapabilities(options);
  assert.equal(Object.hasOwn(listed.rows[0], "binding_ref"), false);
  const [record] = readEnrollments(options).records;
  const reference = `binding:${createHash("sha256").update([fixture.instanceKey, record.agent_id, record.portable.capability_id, fixture.agents.specialist.project, record.binding.route].join("\n")).digest("base64url").slice(0, 32)}`;
  assert.deepEqual(await resolveBinding(reference, options), { agent_id: SPECIALIST.agentId, projectPath: fixture.agents.specialist.project, route: SPECIALIST.route });
  assert.equal(await resolveBinding("binding:unknownunknownunknown", options), null);
});

test("availability follows the managed service record and /health identity", async t => {
  const { observeChildRuntime } = await import("../scripts/lib/child-interaction.mjs");
  const fixture = communicationFixture(t);
  const { project } = fixture.agents.specialist;
  assert.deepEqual(await observeChildRuntime(project), { state: "unavailable", reason: "service_record_unverified" });
  const served = await fixture.startAgent("specialist");
  assert.deepEqual(await observeChildRuntime(project), { state: "running", upstream: served.upstream });
  const record = path.join(project, ".state/service.pid.json");
  fs.writeFileSync(record, JSON.stringify({ ...served.record, instance_id: "another-launch" }));
  assert.deepEqual(await observeChildRuntime(project), { state: "unavailable", reason: "health_unverified" });
  fs.writeFileSync(record, JSON.stringify({ ...served.record, project_root: fixture.agents.caller.project }));
  assert.deepEqual(await observeChildRuntime(project), { state: "unavailable", reason: "service_record_unverified" });
  assert.equal(served.observed.requests.length, 0);
});
