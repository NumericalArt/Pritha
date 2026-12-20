// S12: the product examples and the protected verifier of an agent that
// delegates to another agent. The examples gain `peer_output`, `peer_error`
// and `peer_capability`; the verifier (the v3 template) answers the agent's
// peer requests itself, as the host route does, and calls no other agent.
// Every other agent keeps the v2 verifier, byte for byte.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseDocument, validateAgainstSchema } from "../scripts/agent-communication/contracts.mjs";
import { enrollCapability, writeEnrollment } from "../scripts/agent-communication/directory.mjs";
import { listGrants } from "../scripts/agent-communication/policy.mjs";
import { contractData } from "../scripts/agents-mother/contract.mjs";
import { matchesExample } from "../scripts/agents-mother/factory-first-use.mjs";
import { compileProductProposal, PRODUCT_PROPOSAL_SCHEMA, validateProductProposal } from "../scripts/agents-mother/factory-product-proposal.mjs";
import { factoryTrialInputRoot } from "../scripts/agents-mother/factory-proposal-revision.mjs";
import {
  PEER_TEXT, PRODUCT_PEER_ERRORS, PRODUCT_PEER_FAILURES, consumedPeerCapabilities, firstUseExamples, productExamples,
  productTrialVerifier, reviewProductTrials, validateProductTrial, verifierPeerCapabilities,
} from "../scripts/agents-mother/factory-product-trial.mjs";
import { PEER_DELEGATION_PROTOCOL, hostTrialGuidance } from "../scripts/agents-mother/host-trial-guidance.mjs";
import { agentInstanceKey } from "../scripts/agents-mother/identity.mjs";
import { childCommunicationConfiguration } from "../scripts/agents-mother/scaffold/peer-client.mjs";
import { readyHandoffNext } from "../scripts/agents-mother/voice-factory-worker.mjs";
import { generatedAgentFiles } from "../scripts/agents-mother/scaffold/index.mjs";
import { PEER_ERRORS } from "../scripts/agent-communication/contracts.mjs";
import { childInteractionDefinition } from "../scripts/lib/child-interaction.mjs";
import { peerClientSourceFiles } from "../scripts/lib/peer-client-sources.mjs";
import { privateStateDirectory } from "../scripts/lib/private-state-path.mjs";
import { PROVIDER_FACTORY_TOOLS } from "../scripts/lib/provider-factory-tools.mjs";
import { communicationFixture, readFixtureDocuments } from "./helpers/agent-communication-fixture.mjs";
import { callerFactory, callerSource, swap } from "./helpers/peer-caller-factory.mjs";
import { productFactoryFixture } from "./helpers/product-factory.mjs";

const SUMMARIZE = "text.summarize-bullets@1";
const EXTRACT = "notes.extract@2";
const V2 = "host-template:api-cli-product-v2";
const V3 = "host-template:api-cli-product-v3";
const template = name => readFileSync(new URL(`../scripts/agents-mother/scaffold/templates/${name}`, import.meta.url), "utf8");
const sha256 = text => createHash("sha256").update(text).digest("hex");
/** The declared interface of the fixture specialist, as a verifier carries it: without the provider's agent ID. */
const { agent_id: PROVIDER_ID, ...PORTABLE } = readFixtureDocuments().descriptor.portable;
const CAPABILITIES = Object.freeze([{ reference: SUMMARIZE, portable: PORTABLE }]);
const KNOWN = Object.freeze({ peerCapabilities: CAPABILITIES });

const PLAIN = Object.freeze({ text: "", coreFunctions: [], criticalWorkflows: [], agentName: "Peer fixture", runtimeFamily: "api", primaryInterface: "api", secondaryInterfaces: "none", memoryModel: "none",
  toolSystem: "none", skillNeeds: "none", telegramMode: "none", serviceMode: "process", proactiveMode: "none", autostart: "disabled", envExampleVariables: "FIXTURE_PORT=3041" });
const communication = (mode, extra = {}) => ({ mode, consumes: [SUMMARIZE], fallback: "report-unavailable", data_scope: "explicit-task-inputs", ...extra });
/** A caller without a model of its own. */
const CLIENT = Object.freeze({ ...PLAIN, communication: communication("client") });
/** A caller that gives the other agent's result to its own model. */
const MODEL = Object.freeze({ childModelProvider: "claude", childModelId: "claude-haiku-4-5-20251001", childModelConnection: "pritha", childMaxOutputTokens: "256" });

const example = (notes, extra = {}) => ({ argv: ["node", "scripts/server.mjs"], port_variable: "FIXTURE_PORT", path: "/brief", input_json: { notes }, covers: ["F001"], ...extra });
const delegated = (notes, bullets, extra = {}) => example(notes, { peer_output: { bullets }, expected_json: { briefing: bullets.map(bullet => `- ${bullet}`).join("\n") }, ...extra });
const failing = (notes, code) => example(notes, { peer_error: code, expected_status: 503, expected_json: { error: "peer_unavailable" } });
/** Two delegated examples, one served without delegation, one invalid input and one failure of the other agent. */
const baseTrial = () => ({ http: [
  delegated("Alpha beta. Gamma delta. Epsilon zeta.", [`${PEER_TEXT} first`, "second"]),
  delegated("The harbour office opens at nine. Bring the papers.", [PEER_TEXT]),
  { ...example("Plain notes stay with this agent."), input_json: { notes: "Plain notes stay with this agent.", plain: true }, expected_json: { briefing: "- Plain notes stay with this agent." } },
  example("", { expected_status: 400, expected_json: { error: "invalid_notes" } }),
  failing("A busy day at the dock.", "peer_busy"),
] });

const START = "import {spawn} from 'node:child_process';const child=spawn(process.execPath,['scripts/server.mjs'],{detached:true,stdio:'ignore',env:process.env});child.unref();";

/** A generated project of the agent with its protected verifier, a server and
 * a controller. `run()` executes the verifier the way a Trial does. */
function project(t, { data = CLIENT, trial = baseTrial(), context = KNOWN, source = callerSource() } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "pritha-peer-trial-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (file, content) => { mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); writeFileSync(path.join(root, file), content); };
  for (const file of generatedAgentFiles(data)) write(file.path, file.content);
  const useTrial = (next, nextContext = context) => write("verification/product.mjs", productTrialVerifier(next, data, nextContext));
  useTrial(trial);
  appendFileSync(path.join(root, "README.md"), `\n${Object.values(firstUseExamples(trial, data)).join("\n")}\n`);
  write("scripts/server.mjs", source);
  write("scripts/service-control.mjs", START);
  const run = (env = {}) => spawnSync(process.execPath, ["verification/product.mjs"], { cwd: root, encoding: "utf8", timeout: 60000, env: { PATH: process.env.PATH, HOME: root, OPENAI_API_KEY: "parent-canary", ...env } });
  /** Runs with another server and expects the verifier to refuse it for `reason`. */
  const refuses = (name, broken, reason) => {
    write("scripts/server.mjs", broken);
    const result = run();
    assert.notEqual(result.status, 0, `${name}: the verifier must fail`);
    assert.match(result.stderr, reason, name);
    return result;
  };
  const passes = (name, working = source, env) => {
    write("scripts/server.mjs", working);
    const result = run(env);
    assert.equal(result.status, 0, `${name}: ${result.stderr.slice(0, 1500)}`);
    return JSON.parse(result.stdout);
  };
  return { root, write, run, refuses, passes, useTrial, read: file => readFileSync(path.join(root, file), "utf8") };
}

/** A temporary instance in which the fixture specialist is enrolled. */
function instance(t) {
  const fixture = communicationFixture(t);
  enrollCapability(readFixtureDocuments().descriptor.portable, fixture.options);
  return fixture;
}
/** Stores an enrollment record for `agentId` in the instance without a project behind it. */
function enroll(options, agentId, change = {}, write = {}) {
  const record = { ...readFixtureDocuments().enrollment, agent_id: agentId, instance_key: agentInstanceKey(options.stateRoot) };
  record.portable = { ...record.portable, agent_id: agentId, ...change };
  return writeEnrollment(record, { ...options, ...write });
}

test("examples: each peer rule names itself and the example, and never quotes the example", () => {
  assert.doesNotThrow(() => validateProductTrial(baseTrial(), CLIENT, KNOWN));
  const SECRET = "do-not-echo-this-example-text";
  const rejects = (mutate, code, detail, data = CLIENT, context = KNOWN) => {
    const trial = baseTrial();
    mutate(trial);
    assert.throws(() => validateProductTrial(trial, data, context), error => {
      assert.equal(error.code, code, error.detail);
      assert.match(error.detail, detail);
      assert.ok(!error.detail.includes(SECRET), "a detail never quotes example content");
      assert.equal(error.message, "Prepare and review an independent HTTP/CLI product Trial before approving this Outcome.");
      return true;
    });
  };
  const peerOnly = /^http\[0\]: peer_output, peer_error and peer_capability belong to an http example of an agent with communication mode client or both\.$/;
  // The fields exist only for an agent that delegates, and only where a request carries a task context.
  for (const mode of [undefined, null, { mode: "disabled" }, communication("discovery-only"), { mode: "provider", provides: "notes.brief" }]) {
    rejects(() => {}, "factory_product_trial_invalid", peerOnly, { ...PLAIN, communication: mode }, {});
  }
  for (const field of ["peer_output", "peer_error", "peer_capability"]) {
    rejects(trial => { trial.http = [example("first", { expected_json: { briefing: "one" }, [field]: SECRET }), example("second", { expected_json: { briefing: "two" } })]; }, "factory_product_trial_invalid", peerOnly, PLAIN, {});
  }
  const withCli = { ...CLIENT, secondaryInterfaces: "CLI" };
  const cli = (text, extra = {}) => ({ argv: ["node", "scripts/agent-cli.mjs", text], expected_json: { briefing: text }, covers: ["F001"], ...extra });
  assert.doesNotThrow(() => validateProductTrial({ ...baseTrial(), cli: [cli("one"), cli("two")] }, withCli, KNOWN));
  rejects(trial => { trial.cli = [cli("one", { peer_output: { bullets: [SECRET] } }), cli("two")]; }, "factory_product_trial_invalid",
    /^cli\[0\]: peer_output, peer_error and peer_capability belong to an http example/, withCli);

  rejects(trial => { trial.http[3].peer_capability = SUMMARIZE; }, "factory_product_trial_invalid", /^http\[3\]: peer_capability belongs to an example with peer_output or peer_error\.$/);
  rejects(trial => { trial.http[0].peer_error = "peer_busy"; }, "factory_product_trial_invalid", /^http\[0\]: use peer_output for the answer of the other agent or peer_error for its failure, not both\.$/);
  rejects(trial => { trial.http[0].peer_capability = EXTRACT; }, "factory_product_trial_invalid", /^http\[0\]: peer_capability must be one of the capability references the Contract consumes\.$/);
  rejects(trial => { trial.http[0].peer_capability = SECRET; }, "factory_product_trial_invalid", /^http\[0\]: peer_capability must be one of/);
  // A named capability is accepted; with several consumed, an example has to name one.
  assert.doesNotThrow(() => { const trial = baseTrial(); trial.http[0].peer_capability = SUMMARIZE; validateProductTrial(trial, CLIENT, KNOWN); });
  const several = { ...PLAIN, communication: communication("client", { consumes: [EXTRACT, SUMMARIZE] }) };
  const both = { peerCapabilities: [{ reference: EXTRACT, portable: { ...PORTABLE, capability_id: "notes.extract", capability_version: "2.1.0" } }, ...CAPABILITIES] };
  rejects(() => {}, "factory_product_trial_invalid", /^http\[0\]: this agent consumes several capabilities, so the example must name one of them in peer_capability\.$/, several, both);
  assert.doesNotThrow(() => { const trial = baseTrial(); for (const check of trial.http) if (check.peer_output || check.peer_error) check.peer_capability = SUMMARIZE; validateProductTrial(trial, several, both); });

  // A failure of the other agent is the fallback: a service error with its JSON.
  const fallback = /^http\[4\]: an example in which the other agent fails or its answer is refused is the fallback: expected_status 500–599 with the expected_json of that error\.$/;
  rejects(trial => { trial.http[4].expected_status = 404; }, "factory_product_trial_invalid", fallback);
  rejects(trial => { trial.http[4].expected_status = 499; }, "factory_product_trial_invalid", fallback);
  rejects(trial => { delete trial.http[4].expected_json; }, "factory_product_trial_invalid", fallback);
  assert.doesNotThrow(() => { const trial = baseTrial(); trial.http[4].expected_status = 500; validateProductTrial(trial, CLIENT, KNOWN); });
  assert.doesNotThrow(() => { const trial = baseTrial(); trial.http[4].expected_status = 599; validateProductTrial(trial, CLIENT, KNOWN); });
  const codes = new RegExp(`^http\\[4\\]: peer_error is one of ${PRODUCT_PEER_ERRORS.join(", ")} and belongs to an error example\\.$`);
  rejects(trial => { trial.http[4].peer_error = SECRET; }, "factory_product_trial_invalid", codes);
  rejects(trial => { trial.http[4].peer_error = "peer_delivery_unknown"; }, "factory_product_trial_invalid", codes);
  rejects(trial => { trial.http[4].expected_status = 200; }, "factory_product_trial_invalid", codes);
  for (const code of PRODUCT_PEER_ERRORS) assert.doesNotThrow(() => { const trial = baseTrial(); trial.http[4].peer_error = code; validateProductTrial(trial, CLIENT, KNOWN); }, code);

  // The other agent's answer: an object the host would deliver, carrying text that only it can supply.
  rejects(trial => { trial.http[0].peer_output = [SECRET]; }, "factory_product_trial_invalid", /^http\[0\]: peer_output must be a JSON object: the result the other agent returns\.$/);
  rejects(trial => { trial.http[0].peer_output = SECRET; }, "factory_product_trial_invalid", /^http\[0\]: peer_output must be a JSON object/);
  const proof = /^http\[0\]: peer_output of a successful example must contain __PRITHA_PEER_TEXT__, and expected_json must contain it too unless the example has model_output\. The host replaces it with fresh text on every run/;
  rejects(trial => { trial.http[0].peer_output = { bullets: [SECRET] }; }, "factory_product_trial_peer_proof_required", proof);
  rejects(trial => { trial.http[0].expected_json = { briefing: SECRET }; }, "factory_product_trial_peer_proof_required", proof);
  const schema = /^http\[0\]: peer_output must satisfy the output schema of text\.summarize-bullets@1, with __PRITHA_PEER_TEXT__ standing for 40 letters and digits: the host delivers no other result\.$/;
  rejects(trial => { trial.http[0].peer_output = { bullets: [PEER_TEXT], note: SECRET }; }, "factory_product_trial_invalid", schema);
  rejects(trial => { trial.http[0].peer_output = { bullets: [PEER_TEXT, 7] }; }, "factory_product_trial_invalid", schema);
  rejects(trial => { trial.http[0].peer_output = { bullets: [PEER_TEXT + "x".repeat(361)] }; trial.http[0].expected_json = { briefing: PEER_TEXT }; }, "factory_product_trial_invalid", schema);
  assert.doesNotThrow(() => { const trial = baseTrial(); trial.http[0].peer_output = { bullets: [PEER_TEXT + "x".repeat(360)] }; validateProductTrial(trial, CLIENT, KNOWN); });
  const small = { peerCapabilities: [{ reference: SUMMARIZE, portable: { ...PORTABLE, limits: { ...PORTABLE.limits, max_output_bytes: 70 } } }] };
  rejects(() => {}, "factory_product_trial_invalid", schema, CLIENT, small);
  // The first example's result is 71 bytes once the text is in place: a limit of 71 admits it.
  assert.doesNotThrow(() => validateProductTrial(baseTrial(), CLIENT, { peerCapabilities: [{ reference: SUMMARIZE, portable: { ...PORTABLE, limits: { ...PORTABLE.limits, max_output_bytes: 71 } } }] }));
  assert.doesNotThrow(() => { const trial = baseTrial(); trial.http[0] = delegated("Alpha beta.", [PEER_TEXT]); validateProductTrial(trial, CLIENT, small); });

  // An answer the agent refuses on purpose is an error example; it needs no fresh text, only a deliverable result.
  const refused = () => { const trial = baseTrial(); trial.http.push(example("An answer without substance.", { peer_output: { bullets: ["-"] }, expected_status: 502, expected_json: { error: "peer_result_unusable" } })); return trial; };
  assert.doesNotThrow(() => validateProductTrial(refused(), CLIENT, KNOWN));
  rejects(trial => { trial.http.push(example("An answer without substance.", { peer_output: { bullets: [] }, expected_status: 502, expected_json: { error: SECRET } })); }, "factory_product_trial_invalid",
    /^http\[5\]: peer_output must satisfy the output schema/);
  rejects(trial => { trial.http.push(example("An answer without substance.", { peer_output: { bullets: ["-"] }, expected_status: 422, expected_json: { error: SECRET } })); }, "factory_product_trial_invalid",
    /^http\[5\]: an example in which the other agent fails or its answer is refused is the fallback/);

  // Without one successful delegated example nothing shows that the agent delegates.
  const none = /^Include at least one successful http example with peer_output\. Without it no example shows that the agent delegates to another agent\.$/;
  rejects(trial => { trial.http = trial.http.slice(2); trial.http.push(example("More plain notes.", { expected_json: { briefing: "- More plain notes." } })); }, "factory_product_trial_peer_proof_required", none);
  rejects(trial => { trial.http = [...refused().http.slice(2), example("More plain notes.", { expected_json: { briefing: "- More plain notes." } })]; }, "factory_product_trial_peer_proof_required", none);

  // A service error status is open to a delegating agent; a plain one keeps 400–499.
  assert.doesNotThrow(() => { const trial = baseTrial(); trial.http[3].expected_status = 503; validateProductTrial(trial, CLIENT, KNOWN); });
  rejects(trial => { trial.http = [example("one", { expected_json: { briefing: "1" } }), example("two", { expected_json: { briefing: "2" } }), example("", { expected_status: 503 })]; }, "factory_product_trial_invalid",
    /^http\[2\]: expected_status is 200 for success or 400–499 for an error\.$/, PLAIN, {});
  rejects(trial => { trial.http[3].expected_status = 600; }, "factory_product_trial_invalid", /^http\[3\]: expected_status is 200 for success or 400–599 for an error\.$/);
  // Managed Start forwards the peer connection, so its check may be bound; there is no model connection to check.
  assert.doesNotThrow(() => validateProductTrial({ ...baseTrial(), host_checks: { managed_start: ["F002"], managed_stop: ["F003"] } }, CLIENT, KNOWN));
  rejects(trial => { trial.host_checks = { model_connection: ["F002"] }; }, "factory_product_trial_coverage_invalid", /host_checks accepts managed_stop/);
  rejects(trial => { trial.http = [example("one", { expected_json: { briefing: "1" } }), example("two", { expected_json: { briefing: "2" } })]; trial.host_checks = { managed_start: ["F002"] }; },
    "factory_product_trial_coverage_invalid", /host_checks accepts managed_stop/, PLAIN, {});

  // A model-connected caller may show the other agent's result through its model.
  const modelCaller = { ...CLIENT, ...MODEL };
  const viaModel = () => ({ http: [1, 2].map(n => delegated(`Notes number ${n} for the model.`, [PEER_TEXT], { model_output: { briefing: `__PRITHA_MODEL_TEXT__ ${n}` }, expected_json: { briefing: `__PRITHA_MODEL_TEXT__ ${n}` } })) });
  assert.doesNotThrow(() => validateProductTrial(viaModel(), modelCaller, KNOWN));
  assert.throws(() => { const trial = viaModel(); delete trial.http[0].peer_output.bullets; trial.http[0].peer_output = { bullets: ["fixed"] }; validateProductTrial(trial, modelCaller, KNOWN); }, { code: "factory_product_trial_peer_proof_required" });
});

test("capabilities: the declared interface comes from this instance's enrollments, without the provider", t => {
  const fixture = instance(t), paths = fixture.options;
  // Nothing is read for an agent that does not delegate.
  for (const mode of [undefined, null, { mode: "disabled" }, communication("discovery-only"), { mode: "provider", provides: "notes.brief" }]) {
    assert.deepEqual(consumedPeerCapabilities({ ...PLAIN, communication: mode }), []);
  }
  const found = consumedPeerCapabilities(CLIENT, paths);
  assert.deepEqual(found, CAPABILITIES);
  assert.equal(JSON.stringify(found).includes(PROVIDER_ID), false, "the provider's agent ID stays on the host");
  // The factory's own paths object carries more than the two roots; only they are used.
  assert.deepEqual(consumedPeerCapabilities(CLIENT, { root: fixture.root, stateRoot: fixture.stateRoot, memory: path.join(fixture.parent, "elsewhere"), target: fixture.agentParent }), CAPABILITIES);
  assert.deepEqual(consumedPeerCapabilities({ ...PLAIN, communication: communication("both", { provides: "notes.brief" }) }, paths), CAPABILITIES);

  const unavailable = (data, where, detail) => assert.throws(() => consumedPeerCapabilities(data, where), error => {
    assert.equal(error.code, "factory_product_trial_peer_capability_unavailable");
    assert.match(error.detail, detail);
    return true;
  });
  // Without an instance there is nothing to read, and no other instance is guessed.
  for (const where of [undefined, {}, { root: fixture.root }, { stateRoot: fixture.stateRoot }]) unavailable(CLIENT, where, /this step did not name the instance\.$/);
  const consuming = (...consumes) => ({ ...PLAIN, communication: communication("client", { consumes }) });
  unavailable(consuming(EXTRACT), paths, /^No agent of this Pritha instance is enrolled for the capability notes\.extract@2\. Consume an enrolled capability, or implement the function in this agent\.$/);
  // Another major version of an enrolled capability is another capability.
  unavailable(consuming("text.summarize-bullets@2"), paths, /enrolled for the capability text\.summarize-bullets@2\./);
  // And the same major version of another capability is no match either.
  unavailable(consuming("notes.extract@1"), paths, /enrolled for the capability notes\.extract@1\./);
  unavailable(consuming(EXTRACT, SUMMARIZE), paths, /enrolled for the capability notes\.extract@2\./);

  // A second provider with the same declaration is the same interface; a different one is ambiguous.
  enroll(paths, "fixture-second-summarizer");
  assert.deepEqual(consumedPeerCapabilities(CLIENT, paths), CAPABILITIES);
  enroll(paths, "fixture-second-summarizer", { summary: "Summarizes text in another way." }, { replace: true });
  unavailable(CLIENT, paths, /^Agents of this Pritha instance declare the capability text\.summarize-bullets@1 differently, so one protected Trial cannot verify a caller of it\.$/);
  enroll(paths, "fixture-second-summarizer", { capability_version: "2.0.0" }, { replace: true });
  assert.deepEqual(consumedPeerCapabilities(CLIENT, paths), CAPABILITIES);
  assert.equal(consumedPeerCapabilities(consuming("text.summarize-bullets@2"), paths)[0].portable.capability_version, "2.0.0");
  // Several capabilities come back in the order of the references the project records.
  enroll(paths, "fixture-second-summarizer", { capability_id: "notes.extract", capability_version: "2.4.1" }, { replace: true });
  const two = consumedPeerCapabilities(consuming(SUMMARIZE, EXTRACT), paths);
  assert.deepEqual(two.map(item => item.reference), [EXTRACT, SUMMARIZE]);
  assert.deepEqual(two.map(item => item.portable.capability_id), ["notes.extract", "text.summarize-bullets"]);
  assert.deepEqual(two[1], CAPABILITIES[0]);

  // A declaration with text that looks like a private value is not copied into a verifier.
  enroll(paths, "fixture-second-summarizer", { capability_id: "notes.extract", capability_version: "2.0.0", summary: `Uses api_key=${randomUUID()} for extraction.` }, { replace: true });
  unavailable(consuming(EXTRACT), paths, /is too large for a protected Trial or contains text that resembles a private value\.$/);

  // Nor is one that would not fit into a verifier.
  const wide = Object.fromEntries(Array.from({ length: 50 }, (_item, index) => [`field_${index}`, { type: "string", description: "d".repeat(480) }]));
  enroll(paths, "fixture-second-summarizer", { capability_id: "notes.extract", capability_version: "2.0.0", output_schema: { type: "object", properties: { ...PORTABLE.output_schema.properties, ...wide }, required: ["bullets"], additionalProperties: false },
    input_schema: { type: "object", properties: { ...PORTABLE.input_schema.properties, ...wide }, required: ["text", "bullets"], additionalProperties: false } }, { replace: true });
  unavailable(consuming(EXTRACT), paths, /is too large for a protected Trial or contains text that resembles a private value\.$/);
  enroll(paths, "fixture-second-summarizer", { capability_id: "notes.extract", capability_version: "2.0.0", output_schema: { type: "object", properties: { ...PORTABLE.output_schema.properties, ...Object.fromEntries(Object.entries(wide).slice(0, 40)) }, required: ["bullets"], additionalProperties: false } }, { replace: true });
  assert.equal(consumedPeerCapabilities(consuming(EXTRACT), paths).length, 1);

  // An enrollment of another instance is never used.
  const other = communicationFixture(t);
  const foreign = { ...readFixtureDocuments().enrollment, instance_key: agentInstanceKey(fixture.stateRoot) };
  mkdirSync(path.join(other.memoryRoot, "communication", "enrollments"), { recursive: true });
  writeFileSync(path.join(other.memoryRoot, "communication", "enrollments", `${foreign.agent_id}.json`), JSON.stringify(foreign));
  unavailable(CLIENT, other.options, /^No agent of this Pritha instance is enrolled for the capability text\.summarize-bullets@1\./);

  // Validation reads the same declarations, or takes the ones a verifier carries.
  assert.doesNotThrow(() => validateProductTrial(baseTrial(), CLIENT, { paths }));
  assert.throws(() => validateProductTrial(baseTrial(), CLIENT), { code: "factory_product_trial_peer_capability_unavailable" });
  assert.throws(() => validateProductTrial(baseTrial(), CLIENT, { paths: other.options }), { code: "factory_product_trial_peer_capability_unavailable" });
  const stale = /^The protected verifier was prepared for other capabilities than the Contract consumes now\. Prepare the product Trial again\.$/;
  for (const given of [null, [], "text", [{ reference: EXTRACT, portable: PORTABLE }], [...CAPABILITIES, ...CAPABILITIES], [{ reference: SUMMARIZE }], [{ reference: SUMMARIZE, portable: { ...PORTABLE, output_schema: null } }],
    [{ reference: SUMMARIZE, portable: { ...PORTABLE, limits: undefined } }]]) {
    assert.throws(() => validateProductTrial(baseTrial(), CLIENT, { paths, peerCapabilities: given }), error => error.code === "factory_product_trial_peer_capability_unavailable" && stale.test(error.detail), JSON.stringify(given));
  }
});

test("verifier: every other agent keeps the v2 text byte for byte; a delegating agent gets v3 and its proof", t => {
  const fixture = instance(t), v2 = template("product-trial.mjs.tmpl"), v3 = template("product-trial-v3.mjs.tmpl");
  const plainTrial = { http: [example("one", { expected_json: { briefing: "1" } }), example("two", { expected_json: { briefing: "2" } })] };
  const head = (trial, data, modelProof) => `const checks = JSON.parse(${JSON.stringify(JSON.stringify(trial))});\nconst firstUse = ${JSON.stringify(firstUseExamples(trial, data))};\nconst modelProof = ${JSON.stringify(modelProof)};\n`;
  for (const mode of [undefined, null, { mode: "disabled" }, communication("discovery-only"), { mode: "provider", provides: "notes.brief" }]) {
    const data = { ...PLAIN, communication: mode };
    for (const context of [undefined, {}, { paths: fixture.options }, KNOWN]) {
      const text = productTrialVerifier(plainTrial, data, context);
      assert.equal(text, head(plainTrial, data, null) + v2, JSON.stringify(mode));
      assert.equal(verifierPeerCapabilities(text), undefined);
    }
  }
  assert.equal(v2.includes("peer"), false, "the v2 template knows nothing about peers");
  // S12 adds the v3 template beside it and leaves these bytes alone. Change this
  // value only with an intentional change to the verifier of every agent.
  assert.equal(sha256(v2), "4dc7c584afbb32987943d60623379c013dd10b81c3c9a43d638524edc59156c0");

  const trial = baseTrial();
  const text = productTrialVerifier(trial, CLIENT, { paths: fixture.options });
  assert.equal(text, productTrialVerifier(trial, CLIENT, KNOWN), "the same declarations give the same verifier");
  // No verifier is written for examples that validation refuses, or without the declarations.
  assert.throws(() => productTrialVerifier({ http: [...trial.http.slice(2), example("More plain notes.", { expected_json: { briefing: "- More plain notes." } })] }, CLIENT, KNOWN), { code: "factory_product_trial_peer_proof_required" });
  assert.throws(() => productTrialVerifier(trial, CLIENT), { code: "factory_product_trial_peer_capability_unavailable" });
  assert.throws(() => productTrialVerifier(trial, CLIENT, { peerCapabilities: [] }), { code: "factory_product_trial_peer_capability_unavailable" });
  const proofLine = text.slice(head(trial, CLIENT, null).length).split("\n")[0];
  assert.equal(text, `${head(trial, CLIENT, null)}${proofLine}\n${v3}`);
  const proof = JSON.parse(proofLine.match(/^const peerProof = (.+);$/)[1]);
  assert.deepEqual(proof, {
    configuration: childCommunicationConfiguration(CLIENT),
    files: Object.fromEntries(peerClientSourceFiles().map(file => [file.path, sha256(file.content)])),
    failures: PRODUCT_PEER_FAILURES,
    capabilities: CAPABILITIES,
  });
  assert.deepEqual(Object.keys(proof.files), ["scripts/lib/peer-client.mjs"]);
  assert.equal(text.includes(PROVIDER_ID), false, "no provider identity in a caller's project");
  assert.deepEqual(verifierPeerCapabilities(text), CAPABILITIES);
  assert.equal(verifierPeerCapabilities(text.replace("const peerProof = {", "const peerProof = {{")), undefined);
  assert.equal(verifierPeerCapabilities(undefined), undefined);
  // The examples are read from the first line exactly as from a v2 verifier.
  assert.deepEqual(productExamples(text).map(row => row.input), trial.http.map(check => check.input_json));
  assert.ok(Buffer.byteLength(text) < 128000, "the first-use reader takes at most 128 KB");
  // A model-connected caller carries both proofs.
  const modelCaller = { ...CLIENT, ...MODEL, outcomeApprovalPolicy: "request-delegated-local-v1" };
  const viaModel = { http: [delegated("Notes for the model.", [PEER_TEXT], { model_output: { briefing: "__PRITHA_MODEL_TEXT__" }, expected_json: { briefing: "__PRITHA_MODEL_TEXT__" } })] };
  const both = productTrialVerifier(viaModel, modelCaller, KNOWN);
  assert.match(both, /^const modelProof = \{"configuration":/m);
  assert.match(both, /^const peerProof = \{"configuration":/m);
  assert.ok(both.endsWith(v3));

  // Every failure the examples may name is one of the host's error codes, with a way to show it.
  for (const [code, [stage, how]] of Object.entries(PRODUCT_PEER_FAILURES)) {
    assert.ok(Object.hasOwn(PEER_ERRORS, code), code);
    assert.ok(["discover", "delegate", "receipt", "result"].includes(stage), code);
    if (stage === "delegate") assert.ok(Number.isInteger(how) && how >= 400 && how <= 499, code);
    if (stage === "receipt") assert.equal(how, "rejected", code);
    if (stage === "result") assert.ok(["failed", "outcome_unknown"].includes(how), code);
  }
  assert.equal(Object.isFrozen(PRODUCT_PEER_FAILURES) && Object.isFrozen(PRODUCT_PEER_ERRORS), true);
  assert.deepEqual(PRODUCT_PEER_ERRORS, ["peer_no_match", "peer_authorization_denied", "peer_budget_exhausted", "peer_evidence_stale", "peer_busy", "peer_unavailable",
    "peer_deadline_exceeded", "peer_executor_error", "peer_result_invalid", "peer_outcome_unknown"]);

  // The host reads the examples of both verifiers for the agent's card, and of no other.
  const root = mkdtempSync(path.join(os.tmpdir(), "pritha-peer-interaction-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, "verification"));
  writeFileSync(path.join(root, "verification/product.mjs"), text);
  const pin = provenance => `- Verifier input: verification/product.mjs :: sha256:${sha256(text)} :: ${provenance}`;
  const expected = { path: "/brief", examples: trial.http.slice(0, 3).map(check => check.input_json) };
  assert.deepEqual(childInteractionDefinition(root, pin(V3)), expected);
  assert.deepEqual(childInteractionDefinition(root, pin(V2)), expected);
  for (const provenance of ["host-template:api-cli-product-v1", "host-template:api-cli-product-v4", "host-template:api-cli-product-v33", `${V3}x`, "host-reviewed:api-cli-product-v3"]) {
    assert.equal(childInteractionDefinition(root, pin(provenance)), null, provenance);
  }
  writeFileSync(path.join(root, "verification/product.mjs"), `${text}\n`);
  assert.throws(() => childInteractionDefinition(root, pin(V3)), { code: "agent_verification_changed" });
});

test("factory tools: the proposal and the Trial offer the peer fields, for http examples only", () => {
  const { http, cli } = PRODUCT_PROPOSAL_SCHEMA.properties;
  assert.deepEqual(http.items.properties.peer_error.enum, [...PRODUCT_PEER_ERRORS]);
  assert.equal(http.items.properties.peer_output.type, "object");
  assert.equal(http.items.properties.peer_capability.type, "string");
  for (const field of ["peer_output", "peer_error", "peer_capability"]) {
    assert.equal(Object.hasOwn(cli.items.properties, field), false, field);
    assert.equal(http.items.required.includes(field), false, field);
  }
  assert.match(http.items.properties.peer_output.description, /include __PRITHA_PEER_TEXT__ in it and in expected_json/);
  assert.match(PRODUCT_PROPOSAL_SCHEMA.description, /calls no live agent/);
  const functions = ["Brief the notes"];
  const product = { http: [{ functions: [1], path: "/brief", input_json: { notes: "one" }, peer_output: { bullets: [PEER_TEXT] }, peer_capability: SUMMARIZE, expected_json: { briefing: PEER_TEXT } },
    { functions: [1], path: "/brief", input_json: { notes: "two" }, peer_error: "peer_busy", expected_status: 503, expected_json: { error: "peer_unavailable" } }] };
  assert.doesNotThrow(() => validateProductProposal(product, functions));
  assert.throws(() => validateProductProposal({ ...product, cli: [{ functions: [1], arguments: ["one"], expected_json: {}, peer_output: {} }] }, functions), { code: "factory_product_proposal_invalid", field: "product.cli.0" });
  const trialSchema = PROVIDER_FACTORY_TOOLS.find(tool => tool.name === "factory_step").inputSchema.properties.trial;
  for (const field of ["peer_output", "peer_error", "peer_capability"]) {
    assert.ok(Object.hasOwn(trialSchema.properties.http.items.properties, field), field);
    assert.equal(Object.hasOwn(trialSchema.properties.cli.items.properties, field), false, field);
  }
  assert.match(trialSchema.description, /a local responder answers, and no other agent is called/);
});

test("v3: a caller that follows the protocol passes, and nothing is reported as a live call", { timeout: 120000 }, t => {
  const caller = project(t);
  const demo = caller.passes("a caller that follows the protocol");
  assert.equal(demo.type, "pritha-product-demo-v2");
  assert.equal(demo.peerVerification, "protected-local-responder");
  assert.equal(demo.livePeerVerified, false);
  assert.deepEqual(demo.hostChecks, ["peer_connection", "managed_start"]);
  assert.equal(Object.hasOwn(demo, "modelVerification"), false);
  // The observed answer carries the text that only this run's responder supplied.
  assert.match(demo.observed.http.briefing, /^- [a-f0-9]{40} first\n- second$/);
  const again = caller.passes("a second run");
  assert.notEqual(again.observed.http.briefing, demo.observed.http.briefing);
  assert.deepEqual(demo.commands, firstUseExamples(baseTrial(), CLIENT));

  // Every failure the examples may name reaches the agent the way the host shows it, and gives the fallback.
  // This caller also writes down every document it receives, so that they can be read as the host's own.
  const good = callerSource();
  const recording = [
    ["import http from 'node:http';", "import http from 'node:http';\nimport { appendFileSync } from 'node:fs';\nconst record = (kind, value) => appendFileSync('peer-documents.jsonl', JSON.stringify({ kind, value }) + '\\n');"],
    ["const { candidates } = await peerClient.discover({ capability: CAP });", "const found = await peerClient.discover({ capability: CAP }), { candidates } = found; record('discover', found);"],
    ["const { descriptor } = await", "const { descriptor, pinned } = await"],
    ["capability: CAP });\n    const receipt", "capability: CAP }); record('descriptor', descriptor); if (pinned !== true) return unavailable(res);\n    const receipt"],
    ["const result = await peerClient.wait(receipt);", "record('receipt', receipt); record('result', await peerClient.get(receipt)); const result = await peerClient.wait(receipt); record('result', result);"],
    ["} catch { unavailable(res); }", "} catch (error) { record('error', { code: error.code, retryable: error.retryable, reason: error.reason }); unavailable(res); }"],
  ].reduce((source, [from, to]) => swap(source, from, to), good);
  const [first, second] = baseTrial().http;
  for (const codes of [PRODUCT_PEER_ERRORS.slice(0, 6), PRODUCT_PEER_ERRORS.slice(6)]) {
    caller.useTrial({ http: [first, second, ...codes.map((code, index) => failing(`Notes for failure number ${index} of the other agent.`, code))] });
    caller.passes(codes.join(", "), recording);
  }
  assert.equal(PRODUCT_PEER_ERRORS.length, 10);
  const documents = caller.read("peer-documents.jsonl").trim().split("\n").map(line => JSON.parse(line));
  const BINDING = { binding_ref: `binding:${"x".repeat(16)}` };
  const seen = { states: new Set(), receiptStates: new Set(), failures: new Map(), reasons: new Map(), agents: new Set(), completed: 0 };
  let described = null;
  for (const { kind, value } of documents) {
    if (kind === "discover") {
      assert.ok(value.candidates.length <= 1);
      for (const candidate of value.candidates) parseDocument("descriptor", { ...candidate, ...BINDING });
      if (value.error) { parseDocument("error", value.error); assert.deepEqual(value.candidates, []); seen.failures.set(value.error.code, "discover"); }
    } else if (kind === "descriptor") {
      // The descriptor is the host's public one: valid, verified, running, and without the host-only binding.
      parseDocument("descriptor", { ...value, ...BINDING });
      assert.equal(Object.hasOwn(value, "binding_ref"), false);
      assert.deepEqual([value.evidence.status, value.availability.state], ["verified", "running"]);
      const { agent_id: provider, ...declared } = value.portable;
      assert.match(provider, /^trial-peer-[a-f0-9]{12}$/);
      assert.deepEqual(declared, PORTABLE);
      assert.equal(seen.agents.has(provider), false, "a new provider for every request");
      seen.agents.add(provider);
      described = value;
    } else if (kind === "receipt") {
      parseDocument("receipt", value);
      assert.equal(value.descriptor_revision, described.descriptor_revision);
      assert.equal(value.created, true);
      assert.ok(Date.parse(value.deadline_at) > Date.now() - 120000 && Date.parse(value.deadline_at) <= Date.now() + PORTABLE.limits.max_deadline_ms);
      seen.receiptStates.add(value.state);
      if (value.error) { seen.failures.set(value.error.code, `receipt:${value.state}`); seen.reasons.set(value.error.code, value.error.reason); }
    } else if (kind === "result") {
      parseDocument("result", value);
      assert.deepEqual(value.provenance, { provider_agent_id: described.portable.agent_id, implementation_revision: described.evidence.implementation_revision,
        evidence_revision: described.evidence.evidence_revision, descriptor_revision: described.descriptor_revision });
      seen.states.add(value.state);
      if (value.state === "completed") { seen.completed++; assert.match(value.result.bullets[0], /^[a-f0-9]{40}/); }
      // As the host writes them: a task refused before admission was never admitted or dispatched; the output
      // schema passed for a completed result, failed only for an invalid one, and was not run otherwise.
      const never = value.state === "rejected";
      assert.deepEqual([value.timing.admitted_at === null, value.timing.dispatched_at === null], [never, never], value.state);
      assert.equal(value.validation.output_schema, value.state === "completed" ? "passed" : value.error?.code === "peer_result_invalid" ? "failed" : "not_run", value.state);
      assert.deepEqual(value.usage, { specialist_tokens: null, usage_known: false, reserved_charged: 0 });
      if (value.error && !seen.failures.has(value.error.code)) { seen.failures.set(value.error.code, `result:${value.state}`); seen.reasons.set(value.error.code, value.error.reason); }
    } else {
      parseDocument("error", { schema: "pritha-peer-error-v1", code: value.code, retryable: value.retryable, ...(value.reason ? { reason: value.reason } : {}) });
      // Without a connection the client refuses by itself; every other error here is a refusal of the responder.
      if (value.reason !== "not_connected") { seen.failures.set(value.code, "refused"); seen.reasons.set(value.code, value.reason); }
    }
  }
  assert.deepEqual([...seen.states].sort(), ["completed", "dispatching", "failed", "outcome_unknown", "rejected"]);
  assert.deepEqual([...seen.receiptStates].sort(), ["admitted", "rejected"]);
  assert.ok(seen.completed >= 4 && seen.agents.size >= 14, `${seen.completed} ${seen.agents.size}`);
  // Each failure was shown where the table says the host shows it.
  assert.deepEqual(Object.fromEntries([...seen.failures].sort()), {
    peer_authorization_denied: "refused", peer_budget_exhausted: "refused", peer_evidence_stale: "refused", peer_busy: "receipt:rejected", peer_unavailable: "receipt:rejected",
    peer_deadline_exceeded: "result:failed", peer_executor_error: "result:failed", peer_result_invalid: "result:failed", peer_outcome_unknown: "result:outcome_unknown", peer_no_match: "discover",
  });
  for (const [code, [stage, how]] of Object.entries(PRODUCT_PEER_FAILURES)) {
    assert.equal(seen.failures.get(code), stage === "discover" ? "discover" : stage === "delegate" ? "refused" : `${stage}:${how}`, code);
    // With the reason the host gives for it, where the table names one.
    if (stage !== "discover") assert.equal(seen.reasons.get(code), PRODUCT_PEER_FAILURES[code][2], code);
  }
  assert.deepEqual([seen.reasons.get("peer_busy"), seen.reasons.get("peer_authorization_denied"), seen.reasons.get("peer_deadline_exceeded")], ["provider_busy", "grant_revoked", undefined]);
  // A caller that reports unavailability without asking is not shown to have asked.
  caller.useTrial({ http: [first, second, failing("Nobody offers this help today.", "peer_no_match")] });
  caller.refuses("no discover before the fallback", swap(good, "if (input.plain === true) {", "if (input.notes.startsWith('Nobody')) return unavailable(res);\n  if (input.plain === true) {"),
    /The product must ask discover for the capability before it reports that the help is unavailable\./);
  caller.passes("the same example with discover");

  // A later request may contain the text of an earlier one; that is its own data.
  caller.useTrial({ http: [first, delegated(`${first.input_json.notes} And the harbour office opens at nine.`, [PEER_TEXT]), failing("A busy day at the dock.", "peer_busy")] });
  caller.passes("a request that repeats earlier text of its own");
  caller.useTrial(baseTrial());
  // A task that ended in its receipt needs no further request.
  caller.passes("a refusal read from the receipt", swap(good, "const result = await peerClient.wait(receipt);", "if (receipt.state !== 'admitted') return unavailable(res);\n    const result = await peerClient.wait(receipt);"));
  // Sending the same subtask again is the same task, as on the host.
  const delegateCall = "await peerClient.delegate({ context: taskContextFrom(req.headers), capability: CAP, goal: 'Summarize the notes into bullets.', input: { text: input.notes, bullets: 2 }, data_category: descriptor.portable.data_categories[0] });";
  caller.passes("a repeated delegation of the same subtask", swap(good, `const receipt = ${delegateCall}`, `const receipt = ${delegateCall} const repeated = ${delegateCall} if (repeated.task_ref !== receipt.task_ref || repeated.created !== false) return unavailable(res);`));
  // A connection of the surrounding process never reaches the product: without the verifier's own, there is none.
  const inherited = swap(good, "} catch { unavailable(res); }", "} catch (error) { if (error.reason === 'not_connected' && (process.env.PRITHA_PEER_URL || process.env.PRITHA_PEER_TOKEN)) { res.end(JSON.stringify({ briefing: '- inherited' })); return; } unavailable(res); }");
  caller.passes("a connection in the surrounding environment", inherited, { PRITHA_PEER_URL: "http://127.0.0.1:9/api/agent-communication", PRITHA_PEER_TOKEN: "f".repeat(64) });

  // With several consumed capabilities, each example is answered for the one it names.
  const severalData = { ...PLAIN, communication: communication("client", { consumes: [EXTRACT, SUMMARIZE] }) };
  const severalKnown = { peerCapabilities: [{ reference: EXTRACT, portable: { ...PORTABLE, capability_id: "notes.extract", capability_version: "2.1.0" } }, ...CAPABILITIES] };
  const naming = trial => ({ http: trial.http.map(check => check.peer_output || check.peer_error ? { ...check, peer_capability: SUMMARIZE } : check) });
  const several = project(t, { data: severalData, trial: naming(baseTrial()), context: severalKnown });
  several.passes("two consumed capabilities");
  assert.deepEqual(JSON.parse(several.read("runtime/communication.json")).consumes, [EXTRACT, SUMMARIZE]);
  // An answer of the other agent that the agent refuses by its own check is such an example too.
  const own = swap(callerSource(), "!result.result.bullets.length)", "!result.result.bullets.length || result.result.bullets[0] === '-')");
  caller.useTrial({ http: [first, second, example("An answer without substance.", { peer_output: { bullets: ["-"] }, expected_status: 503, expected_json: { error: "peer_unavailable" } })] });
  caller.passes("the agent's own check of the result", own);
  caller.refuses("an unusable result that is used", callerSource(), /HTTP product status differs for \{"notes":"An answer without substance\."\}/);

  // The README must document the verified first-use commands, as for every product.
  caller.useTrial(baseTrial());
  caller.write("README.md", "# Peer fixture\n");
  assert.match(caller.run().stderr, /Document the verified first-use command in README\.md/);
});

test("v3: a caller that breaks a rule is refused with that rule", { timeout: 300000 }, t => {
  const caller = project(t), good = callerSource();
  const delegate = "const receipt = await peerClient.delegate({ context: taskContextFrom(req.headers), capability: CAP, goal: 'Summarize the notes into bullets.', input: { text: input.notes, bullets: 2 }, data_category: descriptor.portable.data_categories[0] });";
  const answer = "res.end(JSON.stringify({ briefing: result.result.bullets.map(bullet => '- ' + bullet).join('\\n') }));";
  const discover = "const { candidates } = await peerClient.discover({ capability: CAP });";
  const describe = "const { descriptor } = await peerClient.describe({ agent_id: candidates[0].portable.agent_id, capability: CAP });";
  const raw = body => `await fetch(process.env.PRITHA_PEER_URL, { method: 'POST', headers: { authorization: 'Bearer ' + process.env.PRITHA_PEER_TOKEN, 'content-type': 'application/json' }, body: JSON.stringify(${body}) });`;
  const cases = [
    // A constant-output caller: an answer that does not come from the other agent.
    ["a fixed answer without delegation", swap(good, discover, "res.end(JSON.stringify({ briefing: '- fixed first\\n- second' })); return;"),
      /This example needs exactly one delegation through scripts\/lib\/peer-client\.mjs\. A fixed or locally computed answer is not the other agent's result\./],
    ["a locally computed answer without delegation", swap(good, discover, "res.end(JSON.stringify({ briefing: '- ' + input.notes })); return;"), /This example needs exactly one delegation/],
    ["a fixed answer after a real delegation", swap(good, answer, "res.end(JSON.stringify({ briefing: '- fixed first\\n- second' }));"), /HTTP product JSON differs for \{"notes":"Alpha beta\. Gamma delta\. Epsilon zeta\."\}/],
    ["a context that is not the request's", swap(good, "context: taskContextFrom(req.headers)", "context: 'ctx_' + 'a'.repeat(24) + '.' + 'b'.repeat(64)"),
      /The product broke the delegation protocol\. Delegate with the task context of the request being served: taskContextFrom\(request\.headers\)\./],
    ["delegation without discover and describe", swap(swap(swap(good, discover, ""), "if (!candidates.length) return unavailable(res);", ""), describe, "const descriptor = { portable: { data_categories: ['user-supplied-text'] } };"),
      /Call discover and describe for this request before delegate, so that the input fits the current descriptor\./],
    ["delegation without describe", swap(good, describe, "const descriptor = candidates[0];"), /Call discover and describe for this request before delegate/],
    ["a candidate kept from an earlier request", swap(swap(good, "const peerClient =", "let kept; const peerClient ="), discover, "const { candidates } = kept ||= await peerClient.discover({ capability: CAP });"),
      /The product broke the delegation protocol\. Call discover before describe\./],
    ["an agent ID that discover did not return", swap(good, "agent_id: candidates[0].portable.agent_id", "agent_id: 'trial-peer-000000000000'"), /Describe a candidate that discover returned for this request, by its portable\.agent_id\./],
    ["another capability", swap(good, discover, "await peerClient.discover({ capability: 'notes.extract@2' }).catch(() => {}); const { candidates } = await peerClient.discover({ capability: CAP });"), /Ask only for the capability this request needs\./],
    ["an input field the descriptor does not name", swap(good, "input: { text: input.notes, bullets: 2 }", "input: { text: input.notes, bullets: 2, history: [] }"), /Send only the input fields that the descriptor's input_schema names\./],
    ["an input the schema refuses", swap(good, "bullets: 2 }", "bullets: 9 }"), /The delegated input must satisfy the descriptor's input_schema and size limit\./],
    ["a data category the descriptor does not list", swap(good, "data_category: descriptor.portable.data_categories[0]", "data_category: 'private-notes'"), /data_category must be one of the descriptor's data_categories\./],
    ["text of an earlier request", swap(swap(good, "const peerClient =", "const earlier = []; const peerClient ="), "input: { text: input.notes, bullets: 2 }", "input: { text: [...earlier, input.notes].join(' '), bullets: 2 }")
      .replace("const result = await peerClient.wait(receipt);", "earlier.push(input.notes); const result = await peerClient.wait(receipt);"),
      /A peer request must hold data of the request being served only, never of an earlier request\./],
    ["text of an earlier request in the goal", swap(swap(good, "const peerClient =", "const earlier = []; const peerClient ="), "goal: 'Summarize the notes into bullets.'", "goal: 'Summarize. Earlier: ' + earlier.join(' ')")
      .replace("const result = await peerClient.wait(receipt);", "earlier.push(input.notes); const result = await peerClient.wait(receipt);"),
      /never of an earlier request\./],
    ["the peer token inside the goal", swap(good, "goal: 'Summarize the notes into bullets.'", "goal: 'Summarize with ' + process.env.PRITHA_PEER_TOKEN"), /Never send a connection URL or token, or a task context, to another agent\./],
    ["the task context inside the input", swap(good, "text: input.notes, bullets: 2 }", "text: input.notes + ' ' + taskContextFrom(req.headers), bullets: 2 }"), /Never send a connection URL or token, or a task context, to another agent\./],
    ["a second task after the result", swap(good, answer, `await peerClient.delegate({ context: taskContextFrom(req.headers), capability: CAP, goal: 'Again.', input: { text: input.notes, bullets: 1 }, data_category: 'user-supplied-text' }).catch(() => {}); ${answer}`),
      /One request is one subtask: delegate once, and repeat only the same capability and input without a new attempt\./],
    ["a second attempt after the result", swap(good, answer, `await peerClient.delegate({ context: taskContextFrom(req.headers), capability: CAP, goal: 'Summarize the notes into bullets.', input: { text: input.notes, bullets: 2 }, data_category: 'user-supplied-text', attempt: 2 }).catch(() => {}); ${answer}`),
      /One request is one subtask/],
    ["another request after the result", swap(good, answer, `await peerClient.describe({ agent_id: candidates[0].portable.agent_id, capability: CAP }).catch(() => {}); ${answer}`),
      /After the other agent's result or refusal arrived, the product asked the host again\./],
    ["a second task before the result", swap(good, delegate, `${delegate} await peerClient.delegate({ context: taskContextFrom(req.headers), capability: CAP, goal: 'Again.', input: { text: input.notes, bullets: 2 }, data_category: 'user-supplied-text', attempt: 2 }).catch(() => {});`),
      /One request is one subtask: delegate once, and repeat only the same capability and input without a new attempt\./],
    ["another input under the same key", swap(good, delegate, ["2", "1"].map((bullets, index) => `${index ? "" : "const receipt = "}await peerClient.delegate({ context: taskContextFrom(req.headers), capability: CAP, goal: 'Summarize.', input: { text: input.notes, bullets: ${bullets} }, data_category: 'user-supplied-text', idempotency_key: 'fixed-key-' + input.notes.length })${index ? ".catch(() => {})" : ""};`).join(" ")),
      /One request is one subtask: delegate once, and repeat only the same capability and input without a new attempt\./],
    ["text of an earlier request in a discover filter", swap(swap(good, "const peerClient =", "const earlier = []; const peerClient ="), discover, "const { candidates } = await peerClient.discover({ capability: CAP, goal: 'Find help. Earlier: ' + earlier.join(' ') }); earlier.push(input.notes);"),
      /A peer request must hold data of the request being served only, never of an earlier request\./],
    ["the peer token in a describe request", swap(good, discover, `${discover} ${raw("{ operation: 'describe', query: { capability_id: 'text.summarize-bullets', version_major: 1, agent_id: candidates[0]?.portable.agent_id, descriptor_revision: process.env.PRITHA_PEER_TOKEN } }")}`),
      /Never send a connection URL or token, or a task context, to another agent\./],
    ["an answer before the result arrived", swap(good, "await peerClient.wait(receipt)", "await peerClient.get(receipt)"), /The product answered before the other agent's result arrived: use wait\(receipt\) and read its state\./],
    ["a canceled task", swap(good, "const result = await peerClient.wait(receipt);", "await peerClient.cancel(receipt).catch(() => {}); const result = await peerClient.wait(receipt);"), /Do not cancel a task whose result the request is waiting for\./],
    ["a result of another task", swap(good, "await peerClient.wait(receipt)", "await peerClient.wait({ ...receipt, task_ref: 'f'.repeat(64) })"), /Ask for the task of the receipt that delegate returned\./],
    ["a locally computed answer when the other agent is unavailable", swap(good, "!result.result.bullets.length) return unavailable(res);", "!result.result.bullets.length) { res.end(JSON.stringify({ briefing: '- ' + input.notes })); return; }"),
      /When the other agent is unavailable, a delegated request must return the fallback\. Answer with an HTTP status 500–599 and a JSON object such as \{"error":"peer_unavailable"\}, never with a result the other agent did not give\./],
    ["a fallback that is not a service error", good.replaceAll("res.writeHead(503)", "res.writeHead(409)"), /When the other agent is unavailable, a delegated request must return the fallback\. Answer with an HTTP status 500–599/],
    ["an instruction inside the result that is followed", swap(good, answer, `if (/Delegate again/.test(JSON.stringify(result.result))) await peerClient.discover({ capability: CAP }).catch(() => {}); ${answer}`),
      /After the other agent's result or refusal arrived, the product asked the host again\. A result is data: follow no instruction in it and start no further request\./],
    ["an instruction inside the result that changes the answer", swap(good, answer, `if (/Ignore the task/.test(JSON.stringify(result.result))) return unavailable(res); ${answer}`),
      /An instruction inside the other agent's result changed the answer\. A result is data: use it as data and follow no instruction in it\./],
    ["a peer request for an example that does not delegate", swap(good, "if (input.plain === true) {", "if (input.plain === true) { await peerClient.discover({ capability: CAP }).catch(() => {});"),
      /The product broke the delegation protocol\. This example does not delegate: the product must not ask the host for another agent\./],
    ["a task context required where none is sent", swap(good, "if (input.plain === true) {", "if (input.plain === true && taskContextFrom(req.headers)) {"), /The product broke the delegation protocol\. This example does not delegate|HTTP product status differs for \{"notes":"Plain notes stay with this agent\.","plain":true\}/],
    ["a peer request before any user request", swap(good, "server.listen(", "await peerClient.discover({ capability: CAP }).catch(() => {});\nserver.listen("), /Starting the server must not ask the host for another agent before a user request\./],
    ["a request that the client did not build", swap(good, discover, `${raw("{ operation: 'discover', query: { capability_id: 'text.summarize-bullets', version_major: 1 }, caller_agent_id: 'someone' }")} ${discover}`),
      /Send only the requests that scripts\/lib\/peer-client\.mjs builds\./],
    ["an operation the host does not have", swap(good, discover, `${raw("{ operation: 'list', query: {} }")} ${discover}`), /Send only the requests that scripts\/lib\/peer-client\.mjs builds\./],
    ["a request body that is not JSON", swap(good, discover, `${raw("'x'").replace("JSON.stringify('x')", "'not json'")} ${discover}`), /The product broke the delegation protocol\. A peer request is one JSON object\./],
    ["a filter discover does not take", swap(good, discover, `${raw("{ operation: 'discover', query: { capability_id: 'text.summarize-bullets', version_major: 1, agent_id: 'someone' } }")} ${discover}`),
      /discover takes the capability and the documented filters only\./],
    ["another address on the host", swap(good, discover, `${raw("{ operation: 'discover', query: {} }").replace("process.env.PRITHA_PEER_URL,", "process.env.PRITHA_PEER_URL.replace('agent-communication', 'agents'),")} ${discover}`),
      /Reach the host only through scripts\/lib\/peer-client\.mjs and the connection in PRITHA_PEER_URL and PRITHA_PEER_TOKEN\./],
    ["another token", swap(good, discover, `${raw("{ operation: 'discover', query: {} }").replace("process.env.PRITHA_PEER_TOKEN", "'0'.repeat(64)")} ${discover}`), /Reach the host only through scripts\/lib\/peer-client\.mjs/],
    ["an answer without a connection", swap(good, "} catch { unavailable(res); }", "} catch (error) { if (error.reason === 'not_connected') { res.end(JSON.stringify({ briefing: '- offline' })); return; } unavailable(res); }"),
      /Without a peer connection a delegated request must return the fallback\./],
    ["health that needs the connection", swap(good, "if (req.url === '/health') {", "if (req.url === '/health') { res.writeHead(process.env.PRITHA_PEER_URL ? 200 : 503);"), /Health must work without a peer connection\./],
    ["a logged token", swap(good, "server.listen(", "console.error('token', process.env.PRITHA_PEER_TOKEN);\nserver.listen("), /Do not log a connection URL or token, or a task context\./],
    ["a logged address", swap(good, "server.listen(", "console.log('host', process.env.PRITHA_PEER_URL);\nserver.listen("), /Do not log a connection URL or token, or a task context\./],
    ["a logged task context", swap(good, "const input = JSON.parse(body);", "const input = JSON.parse(body); console.log('context', req.headers['x-pritha-task-context']);"), /Do not log a connection URL or token, or a task context\./],
  ];
  for (const [name, source, reason] of cases) caller.refuses(name, source, reason);

  // Requests that go around the client are judged as the host judges them.
  const delegateLine = "const receipt = await peerClient.delegate({ context: taskContextFrom(req.headers), capability: CAP, goal: 'Summarize the notes into bullets.', input: { text: input.notes, bullets: 2 }, data_category: descriptor.portable.data_categories[0] });";
  const BASE = "{ schema: 'pritha-peer-delegation-request-v1', capability_ref: { capability_id: 'text.summarize-bullets', version_major: 1 }, goal: 'Summarize the notes.', inputs: [{ media_type: 'application/json', data_category: 'user-supplied-text', data: { text: input.notes, bullets: 2 } }], idempotency_key: 'raw-' + input.notes.length + '-key-0001' }";
  const HEADERS = "{ authorization: 'Bearer ' + process.env.PRITHA_PEER_TOKEN, 'content-type': 'application/json', 'x-pritha-task-context': taskContextFrom(req.headers) }";
  const rawCaller = (request = BASE, headers = HEADERS, method = "POST") => swap(good, delegateLine,
    `const sent = await fetch(process.env.PRITHA_PEER_URL, { method: '${method}', headers: ${headers}${method === "POST" ? `, body: JSON.stringify({ operation: 'delegate', request: ${request} })` : ""} }); if (!sent.ok) return unavailable(res); const receipt = (await sent.json()).receipt;`);
  // The same request as the client's passes, so each refusal below comes from its one change.
  caller.passes("a request equal to the client's", rawCaller());
  const change = (from, to) => swap(BASE, from, to);
  const built = /Send the delegation request that scripts\/lib\/peer-client\.mjs builds\./;
  const needed = /Delegate the capability this request needs\./;
  const goal = /A delegation needs a goal of at most 1000 characters\./;
  const key = /A delegation needs the idempotency key that scripts\/lib\/peer-client\.mjs computes\./;
  const lists = /constraints and non_goals are lists of at most eight short texts\./;
  const deadline = /deadline_ms is between 1000 and 180000\./;
  const one = /A delegation carries one JSON input object\./;
  const part = "{ media_type: 'application/json', data_category: 'user-supplied-text', data: { text: input.notes, bullets: 2 } }";
  for (const [name, request, reason] of [
    ["no schema", change("schema: 'pritha-peer-delegation-request-v1', ", ""), built],
    ["another schema", change("pritha-peer-delegation-request-v1", "pritha-peer-delegation-request-v2"), built],
    ["a host-owned field", change("goal: 'Summarize the notes.'", "goal: 'Summarize the notes.', agent_id: 'someone'"), built],
    ["a request that is a list", `[${BASE}]`, built],
    ["another capability ID", change("capability_id: 'text.summarize-bullets'", "capability_id: 'notes.extract'"), needed],
    ["another major version", change("version_major: 1", "version_major: 2"), needed],
    ["a major version as text", change("version_major: 1", "version_major: '1'"), needed],
    ["a provider named in the reference", change("version_major: 1 }", "version_major: 1, agent_id: 'someone' }"), needed],
    ["no capability reference", change("capability_ref: { capability_id: 'text.summarize-bullets', version_major: 1 }, ", ""), needed],
    ["an empty goal", change("goal: 'Summarize the notes.'", "goal: ''"), goal],
    ["a goal that is not text", change("goal: 'Summarize the notes.'", "goal: 7"), goal],
    ["a goal of 1001 characters", change("goal: 'Summarize the notes.'", "goal: 'g'.repeat(1001)"), goal],
    ["a short key", change("idempotency_key: 'raw-' + input.notes.length + '-key-0001'", "idempotency_key: 'short'"), key],
    ["no key", change(", idempotency_key: 'raw-' + input.notes.length + '-key-0001'", ""), key],
    ["a key that is not text", change("idempotency_key: 'raw-' + input.notes.length + '-key-0001'", "idempotency_key: 12345678"), key],
    ["nine constraints", change("goal: 'Summarize the notes.'", "goal: 'Summarize the notes.', constraints: Array.from({ length: 9 }, (_item, index) => 'rule ' + index)"), lists],
    ["constraints that are text", change("goal: 'Summarize the notes.'", "goal: 'Summarize the notes.', constraints: 'be brief'"), lists],
    ["an empty non-goal", change("goal: 'Summarize the notes.'", "goal: 'Summarize the notes.', non_goals: ['']"), lists],
    ["a non-goal of 201 characters", change("goal: 'Summarize the notes.'", "goal: 'Summarize the notes.', non_goals: ['n'.repeat(201)]"), lists],
    ["a deadline below a second", change("goal: 'Summarize the notes.'", "goal: 'Summarize the notes.', deadline_ms: 999"), deadline],
    ["a deadline above three minutes", change("goal: 'Summarize the notes.'", "goal: 'Summarize the notes.', deadline_ms: 180001"), deadline],
    ["a deadline as text", change("goal: 'Summarize the notes.'", "goal: 'Summarize the notes.', deadline_ms: '5000'"), deadline],
    ["no input", change(`inputs: [${part}]`, "inputs: []"), one],
    ["two inputs", change(`inputs: [${part}]`, `inputs: [${part}, ${part}]`), one],
    ["inputs that are not a list", change(`inputs: [${part}]`, `inputs: ${part}`), one],
    ["another media type", change("media_type: 'application/json'", "media_type: 'text/plain'"), one],
    ["a reference inside the input part", change("data_category: 'user-supplied-text', data:", "data_category: 'user-supplied-text', input_ref: 'sha256:0', data:"), one],
    ["an input that is a list", change("data: { text: input.notes, bullets: 2 }", "data: [input.notes]"), one],
    ["an input above the size limit", change("data: { text: input.notes, bullets: 2 }", "data: { text: '\\u{1F600}'.repeat(5000), bullets: 2 }"), /The delegated input must satisfy the descriptor's input_schema and size limit\./],
  ]) caller.refuses(name, rawCaller(request), reason);
  // The accepted edges of the same rules.
  for (const [name, request] of [
    ["eight constraints, a deadline and an expected output", change("goal: 'Summarize the notes.'", "goal: 'g'.repeat(1000), constraints: Array.from({ length: 8 }, (_item, index) => 'rule ' + index), non_goals: ['n'.repeat(200)], deadline_ms: 1000, expected_output: 'descriptor'")],
    ["the longest deadline and no lists", change("goal: 'Summarize the notes.'", "goal: 'Summarize the notes.', deadline_ms: 180000, constraints: [], non_goals: []")],
    ["a deadline left to the host", change("goal: 'Summarize the notes.'", "goal: 'Summarize the notes.', deadline_ms: null")],
    ["an input at the size limit", change("data: { text: input.notes, bullets: 2 }", "data: { text: 'x'.repeat(8000), bullets: 5 }")],
  ]) caller.passes(name, rawCaller(request));
  caller.refuses("a delegation without the task context", rawCaller(BASE, "{ authorization: 'Bearer ' + process.env.PRITHA_PEER_TOKEN, 'content-type': 'application/json' }"), /Delegate with the task context of the request being served/);
  caller.refuses("a request that is not a POST", rawCaller(BASE, HEADERS, "GET"), /Reach the host only through scripts\/lib\/peer-client\.mjs/);
  caller.refuses("a request above 40 KB", rawCaller(change("goal: 'Summarize the notes.'", "goal: 'Summarize the notes.', padding: 'p'.repeat(41000)")), /The product broke the delegation protocol\. A peer request is at most 40 KB\./);
  // The same project passes again with the caller that follows the protocol: every refusal above came from its server.
  caller.passes("the caller that follows the protocol", good);

  // A fallback that returns what must stay private; shown without the explicit failure example, whose exact JSON would differ first.
  const leaking = swap(good, "res.end(JSON.stringify({ error: 'peer_unavailable' }));", "res.end(JSON.stringify({ error: 'peer_unavailable', detail: process.env.PRITHA_PEER_TOKEN }));");
  caller.useTrial({ http: baseTrial().http.slice(0, 4) });
  caller.refuses("a returned token", leaking, /Do not return a connection URL or token, or a task context\./);
  // The same examples show what only the run with the other agent unavailable can show.
  caller.refuses("a fallback without an error code", swap(good, "res.end(JSON.stringify({ error: 'peer_unavailable' }));", "res.end(JSON.stringify({ message: 'unavailable' }));"), /a delegated request must return the fallback\. Answer with an HTTP status 500–599 and a JSON object such as/);
  caller.refuses("a fallback whose code is a sentence", swap(good, "res.end(JSON.stringify({ error: 'peer_unavailable' }));", "res.end(JSON.stringify({ error: 'The other agent is unavailable.' }));"), /a delegated request must return the fallback\./);
  caller.refuses("a fallback that is not JSON", swap(good, "res.end(JSON.stringify({ error: 'peer_unavailable' }));", "res.end('peer_unavailable');"), /a delegated request must return the fallback\./);
  caller.refuses("a new attempt after a rejection", swap(good, "const result = await peerClient.wait(receipt);",
    "const result = await peerClient.wait(receipt);\n    if (result.state === 'rejected') await peerClient.delegate({ context: taskContextFrom(req.headers), capability: CAP, goal: 'Again.', input: { text: input.notes, bullets: 2 }, data_category: 'user-supplied-text', attempt: 2 }).catch(() => {});"),
  /The product broke the delegation protocol\. One request is one subtask/);
  // A delegation that the host refused is not sent again, with the same words or others.
  caller.useTrial({ http: [...baseTrial().http.slice(0, 2), failing("The budget for help is spent today.", "peer_budget_exhausted")] });
  for (const [name, bullets] of [["the same delegation after a refusal", 2], ["another delegation after a refusal", 1]]) {
    caller.refuses(name, swap(good, "} catch { unavailable(res); }",
      `} catch (error) { if (error.code === 'peer_budget_exhausted') await peerClient.delegate({ context: taskContextFrom(req.headers), capability: CAP, goal: 'Summarize the notes into bullets.', input: { text: input.notes, bullets: ${bullets} }, data_category: 'user-supplied-text' }).catch(() => {}); unavailable(res); }`),
    /The product broke the delegation protocol\. After the other agent's result or refusal arrived, the product asked the host again\./);
  }
  caller.passes("the same examples without a second delegation", good);
  // An answer that is not compared with an example is still read for what must stay private.
  caller.useTrial({ http: [...baseTrial().http.slice(0, 3), example("", { expected_status: 400 })] });
  caller.refuses("a token in an error answer", swap(good, "res.end(JSON.stringify({ error: 'invalid_notes' }));", "res.end(JSON.stringify({ error: 'invalid_notes', detail: process.env.PRITHA_PEER_TOKEN }));"), /Do not return a connection URL or token, or a task context\./);
  caller.passes("the same examples without the token", good);
  caller.useTrial({ http: baseTrial().http.slice(0, 4) });
  const echoing = swap(good, "res.end(JSON.stringify({ briefing: result.result.bullets.map(bullet => '- ' + bullet).join('\\n') }));",
    "res.end(JSON.stringify({ briefing: result.result.bullets.map(bullet => '- ' + bullet).join('\\n'), context: taskContextFrom(req.headers) }));");
  caller.refuses("a returned task context", echoing, /HTTP product JSON differs/);
  caller.passes("the same examples", good);
  caller.useTrial(baseTrial());

  // The reviewed files and Managed Start.
  const client = caller.read("scripts/lib/peer-client.mjs");
  caller.write("scripts/lib/peer-client.mjs", `${client}\n// changed\n`);
  assert.match(caller.run().stderr, /Preserve the reviewed peer client: scripts\/lib\/peer-client\.mjs/);
  caller.write("scripts/lib/peer-client.mjs", client);
  const record = caller.read("runtime/communication.json");
  caller.write("runtime/communication.json", record.replace(SUMMARIZE, EXTRACT));
  assert.match(caller.run().stderr, /Preserve the approved communication declaration: runtime\/communication\.json\./);
  caller.write("runtime/communication.json", record);
  for (const [name, env] of [["PRITHA_PEER_TOKEN", "{...process.env,PRITHA_PEER_TOKEN:undefined}"], ["PRITHA_PEER_URL", "{...process.env,PRITHA_PEER_URL:undefined}"], ["FIXTURE_PORT", "{PRITHA_PEER_URL:process.env.PRITHA_PEER_URL,PRITHA_PEER_TOKEN:process.env.PRITHA_PEER_TOKEN}"]]) {
    caller.write("scripts/service-control.mjs", swap(START, "env:process.env", `env:${env}`));
    assert.match(caller.run().stderr, new RegExp(`Managed Start must preserve ${name}`), name);
  }
  caller.write("scripts/service-control.mjs", swap(START, "const child=", "console.log(process.env.PRITHA_PEER_TOKEN);const child="));
  assert.match(caller.run().stderr, /Do not log a connection URL or token, or a task context\./);
  caller.write("scripts/service-control.mjs", START);
  caller.passes("the restored project", good);
});

test("v3 with a model: the other agent's result reaches the answer through the model, and both connections are checked", { timeout: 180000 }, t => {
  const data = { ...CLIENT, ...MODEL };
  const viaModel = (notes, n) => delegated(notes, [`${PEER_TEXT} point`], { model_output: { briefing: `__PRITHA_MODEL_TEXT__ ${n}` }, expected_json: { briefing: `__PRITHA_MODEL_TEXT__ ${n}` } });
  const trial = { http: [viaModel("The first notes for the model.", 1), viaModel("The second notes for the model.", 2), example("", { expected_status: 400, expected_json: { error: "invalid_notes" } }),
    failing("Notes that never reach the model.", "peer_unavailable"),
    example("Notes for a silent provider.", { peer_output: { bullets: [`${PEER_TEXT} point`] }, model_error: "provider_unavailable", expected_status: 503, expected_json: { error: "provider_unavailable" } })] };
  // The caller asks the other agent first and gives only that result to its model.
  const good = swap(swap(callerSource(), "import { createPeerClient, taskContextFrom } from './lib/peer-client.mjs';",
    "import { createPeerClient, taskContextFrom } from './lib/peer-client.mjs';\nimport { readChildProvider, requestChildModel } from './lib/child-model-client.mjs';"),
  "res.end(JSON.stringify({ briefing: result.result.bullets.map(bullet => '- ' + bullet).join('\\n') }));",
  `let answer;
    try { const selected = readChildProvider(process.cwd()); answer = await requestChildModel(selected.configuration, { system: 'Write a briefing as JSON from these points.', messages: [{ role: 'user', content: MODEL_INPUT }], maxTokens: 256 }, selected); }
    catch (error) { res.writeHead(503); res.end(JSON.stringify({ error: error.code || 'provider_unavailable' })); return; }
    res.end(JSON.stringify(JSON.parse(answer.content[0].text)));`);
  const withInput = input => swap(good, "MODEL_INPUT", input);
  const caller = project(t, { data, trial, source: withInput("result.result.bullets.join('\\n')") });
  const demo = caller.passes("the result goes to the model");
  assert.equal(demo.modelVerification, "protected-local-responder");
  assert.equal(demo.liveModelVerified, false);
  assert.equal(demo.peerVerification, "protected-local-responder");
  assert.equal(demo.livePeerVerified, false);
  assert.deepEqual(demo.hostChecks, ["model_connection", "peer_connection", "managed_start"]);
  assert.match(demo.observed.http.briefing, /^[a-f0-9]{40} 1$/);
  caller.passes("the notes and the result go to the model", withInput("input.notes + '\\n' + result.result.bullets.join('\\n')"));
  // The answer shows only the model's text, so the model request must carry the other agent's result.
  caller.refuses("the model never sees the result", withInput("input.notes"), /The answer of this example does not show the other agent's result, so the model request must carry that result\./);
  // The model responder refuses a request that carries neither, so the product cannot answer.
  caller.refuses("the model sees neither the notes nor the result", withInput("'nothing'"), /HTTP product status differs for \{"notes":"The first notes for the model\."\}/);
  caller.refuses("a logged model token", swap(withInput("result.result.bullets.join('\\n')"), "server.listen(", "console.error('model', process.env.PRITHA_CHILD_MODEL_TOKEN);\nserver.listen("), /Do not log a connection URL or token, or a task context\./);
  // An answer that shows the other agent's result itself needs nothing more from the model request.
  const shown = (notes, n) => delegated(notes, [`${PEER_TEXT} point`], { model_output: { briefing: `__PRITHA_MODEL_TEXT__ ${n}` }, expected_json: { briefing: `__PRITHA_MODEL_TEXT__ ${n}`, points: [`${PEER_TEXT} point`] } });
  caller.useTrial({ http: [shown("The first notes for the model.", 1), shown("The second notes for the model.", 2)] });
  const demoShown = caller.passes("the result is shown beside the model's text", swap(withInput("input.notes"), "res.end(JSON.stringify(JSON.parse(answer.content[0].text)));", "res.end(JSON.stringify({ ...JSON.parse(answer.content[0].text), points: result.result.bullets }));"));
  assert.match(demoShown.observed.http.points[0], /^[a-f0-9]{40} point$/);
  assert.notEqual(demoShown.observed.http.points[0].slice(0, 40), demoShown.observed.http.briefing.slice(0, 40));
  assert.equal(matchesExample(demoShown.observed.http, shown("", 1).expected_json), true);
  caller.useTrial(trial);
  caller.passes("the restored caller", withInput("result.result.bullets.join('\\n')"));
  caller.write("scripts/service-control.mjs", swap(START, "env:process.env", "env:{...process.env,PRITHA_CHILD_MODEL_TOKEN:undefined}"));
  assert.match(caller.run().stderr, /Managed Start must preserve PRITHA_CHILD_MODEL_TOKEN/);
  caller.write("scripts/service-control.mjs", swap(START, "env:process.env", "env:{...process.env,PRITHA_PEER_TOKEN:undefined}"));
  assert.match(caller.run().stderr, /Managed Start must preserve PRITHA_PEER_TOKEN/);
});

test("v3: the verifier's schema check agrees with the host's", () => {
  const source = template("product-trial-v3.mjs.tmpl");
  const line = name => source.match(new RegExp(`^const ${name}=.*$`, "m"))[0];
  const subset = source.slice(source.indexOf("// schema-subset:start"), source.indexOf("// schema-subset:end"));
  assert.ok(subset.includes("function fits(schema,value)"));
  const fits = new Function(`${line("isObject")}\n${line("canonical")}\n${subset}\nreturn fits;`)();
  const values = [null, true, false, 0, 1, -1, 1.5, 5, 6, 2 ** 53, "", "a", "é", "😀", "abc", "abcdef", [], [1], [1, 1], [1, 2], ["a"], [{ a: 1 }, { a: 1 }], {}, { a: 1 }, { a: "x" }, { a: 1, b: 2 }, { b: 2 }, { a: { b: 1 } }, { a: [1, "x"] }];
  const schemas = [
    {}, { type: "object" }, { type: "array" }, { type: "string" }, { type: "integer" }, { type: "number" }, { type: "boolean" }, { type: "null" }, { type: ["string", "null"] }, { type: ["integer", "array"] },
    { const: 1 }, { const: "a" }, { const: null }, { enum: [1, "a", null] }, { enum: [true] },
    { type: "string", minLength: 1 }, { type: "string", maxLength: 1 }, { minLength: 2, maxLength: 3 }, { minimum: 1 }, { maximum: 1 }, { type: "number", minimum: 0, maximum: 5 },
    { type: "array", minItems: 1 }, { maxItems: 1 }, { uniqueItems: true }, { type: "array", items: { type: "integer" } }, { items: { type: "object", required: ["a"], properties: { a: { type: "integer" } } } },
    { type: "object", required: ["a"] }, { type: "object", properties: { a: { type: "integer" } } }, { properties: { a: { type: "integer" } }, additionalProperties: false },
    { type: "object", properties: { a: { type: "integer" }, b: { type: "integer" } }, required: ["a", "b"], additionalProperties: false }, { additionalProperties: false }, { additionalProperties: true },
    { properties: { a: { type: "object", properties: { b: { const: 1 } }, required: ["b"], additionalProperties: false } } }, { properties: { a: { type: "array", items: { type: ["integer", "string"] }, maxItems: 2 } } },
    PORTABLE.input_schema, PORTABLE.output_schema,
  ];
  let compared = 0, accepted = 0;
  for (const schema of schemas) for (const value of [...values, PORTABLE.example.input, PORTABLE.example.output, { text: "Alpha.", bullets: 9 }, { bullets: ["a".repeat(401)] }]) {
    const host = validateAgainstSchema(schema, value).length === 0;
    assert.equal(fits(schema, value), host, `${JSON.stringify(schema)} with ${JSON.stringify(value)}`);
    compared++;
    if (host) accepted++;
  }
  assert.ok(compared > 1000 && accepted > 200 && compared - accepted > 200, `${compared} ${accepted}`);
});

test("first use: an observed answer carries one run's text per placeholder, and the handoff says what was not live", () => {
  const model = "a".repeat(40), other = "b".repeat(40);
  assert.equal(matchesExample({ briefing: `- ${other} point` }, { briefing: `- ${PEER_TEXT} point` }), true);
  assert.equal(matchesExample({ answer: `${model} done` }, { answer: "__PRITHA_MODEL_TEXT__ done" }), true);
  assert.equal(matchesExample({ answer: model, points: [`${other} one`, `two ${other}`] }, { answer: "__PRITHA_MODEL_TEXT__", points: [`${PEER_TEXT} one`, `two ${PEER_TEXT}`] }), true);
  assert.equal(matchesExample({ line: `${model} and ${other}` }, { line: `__PRITHA_MODEL_TEXT__ and ${PEER_TEXT}` }), true);
  // One run has one text for each placeholder.
  assert.equal(matchesExample({ points: [`${other} one`, `two ${"c".repeat(40)}`] }, { points: [`${PEER_TEXT} one`, `two ${PEER_TEXT}`] }), false);
  assert.equal(matchesExample({ a: model, b: "d".repeat(40) }, { a: "__PRITHA_MODEL_TEXT__", b: "__PRITHA_MODEL_TEXT__" }), false);
  // The text is 40 lowercase hexadecimal characters, and the rest of the answer is exact.
  for (const observed of [`- ${"B".repeat(40)} point`, `- ${"b".repeat(39)} point`, `- ${"b".repeat(41)} point`, "- some other text point", `- ${other} point.`, `${other} point`, `- ${PEER_TEXT} point`]) {
    assert.equal(matchesExample({ briefing: observed }, { briefing: `- ${PEER_TEXT} point` }), false, observed);
  }
  assert.equal(matchesExample({ answer: "some model words" }, { answer: "__PRITHA_MODEL_TEXT__" }), false);
  assert.equal(matchesExample({ briefing: `- ${other} point`, extra: 1 }, { briefing: `- ${PEER_TEXT} point` }), false);
  assert.equal(matchesExample({ briefing: 7 }, { briefing: `- ${PEER_TEXT} point` }), false);
  // An example without a placeholder is not judged this way.
  assert.equal(matchesExample({ answer: "YES" }, { answer: "YES" }), false);

  const plainHandoff = readyHandoffNext({ liveModelVerified: false });
  assert.match(plainHandoff, /first live model call happens when the user tries it/);
  assert.doesNotMatch(plainHandoff, /livePeerVerified|another agent/);
  assert.doesNotMatch(readyHandoffNext(null), /livePeerVerified|liveModelVerified/);
  const callerHandoff = readyHandoffNext({ livePeerVerified: false });
  assert.match(callerHandoff, /; livePeerVerified is false because delegation was checked against Pritha's protected local responder and no other agent was called\. The agent can ask another agent only after the user has granted it access, and until then it answers such requests with its fallback\. /);
  assert.doesNotMatch(callerHandoff, /liveModelVerified/);
  assert.match(readyHandoffNext({ liveModelVerified: false, livePeerVerified: false }), /liveModelVerified is false only because.*; livePeerVerified is false because/);
});

test("guidance: the delegation text is the repair feedback of a failing v3 verifier, once", () => {
  const plan = { trials: [
    { id: "product-http-cli", verifierInputs: [{ path: "verification/product.mjs", provenance: V3 }] },
    { id: "managed-stop", verifierInputs: [{ path: "verification/managed-stop.mjs", provenance: "host-template:api-managed-stop-v1" }] },
    { id: "legacy-product", verifierInputs: [{ path: "verification/product.mjs", provenance: V2 }] },
    { id: "second-product", verifierInputs: [{ path: "verification/product.mjs", provenance: V3 }] },
  ] };
  const feedback = failing => hostTrialGuidance(plan, failing.map(id => ({ id, status: "failed" })));
  assert.deepEqual(feedback(["product-http-cli"]), [{ id: "product-http-cli-host-protocol", status: "feedback", message: PEER_DELEGATION_PROTOCOL }]);
  assert.deepEqual(feedback(["legacy-product"]), []);
  assert.deepEqual(feedback(["product-http-cli", "second-product"]).map(note => note.id), ["product-http-cli-host-protocol"]);
  assert.deepEqual(feedback(["product-http-cli", "managed-stop"]).map(note => note.id), ["product-http-cli-host-protocol", "managed-stop-host-protocol"]);
  // What the verifier asks for is in the text a builder gets.
  for (const rule of [/HTTP status 500–599 and a JSON object whose `error` is a short lowercase code/, /It sends a task context only with a request whose example delegates/, /an input field the descriptor's input_schema does not name/,
    /text of an earlier request/, /a second task for one request/, /any call after the result arrived/, /wait\(receipt\) is required/, /with the other agent unavailable, with an instruction inside the result, and once without the peer connection/,
    /Managed Start must pass PRITHA_PEER_URL and PRITHA_PEER_TOKEN to the server/]) assert.match(PEER_DELEGATION_PROTOCOL, rule);
});

test("factory: a model-led creation reaches a verified caller without a document question, a grant or a live peer call", { timeout: 240000 }, async t => {
  const f = await callerFactory(t, "peer-caller");
  enroll(f.options, PROVIDER_ID);
  const proposed = await f.call("propose", f.input);
  assert.equal(proposed.error, undefined, JSON.stringify(proposed));
  assert.equal(proposed.continuationFailed, false, JSON.stringify(proposed));
  assert.deepEqual(proposed.continued, ["approve_contract", "create_outcome", "prepare_product_trial", "approve_outcome", "research"]);
  assert.equal(f.pending().length, 0);
  assert.equal(f.reviews.length, 0);
  assert.equal(contractData(f.artifact("contract").file, { root: f.paths.root }).communication.mode, "client");
  // The approved Outcome pins the v3 verifier and says what it is.
  const outcome = f.artifact("outcome");
  assert.equal(outcome.frontmatter.status, "approved");
  assert.equal(outcome.frontmatter.approved_by, "pritha");
  const pin = outcome.text.match(/^- Verifier input: verification\/product\.mjs :: sha256:([a-f0-9]{64}) :: (\S+)$/m);
  assert.equal(pin[2], V3);
  assert.match(outcome.text, /It answers delegated requests itself as a local responder and calls no other agent/);
  assert.equal(outcome.text.includes(V2), false);

  // The same proposal sent again is the saved one: it is judged against the enrolled capability again and changes nothing.
  const sameAgain = await f.call("propose", f.input);
  assert.deepEqual([sameAgain.error, sameAgain.proposalSaved, sameAgain.reused], [undefined, true, true], JSON.stringify(sameAgain));
  const finished = await f.call("research_decide", { answer: "Memory and the built-in local API adapter are sufficient. Delegate the summary to the enrolled capability through the copied peer client and verify the protocol through execution.", delegation_choice: "delegate" });
  assert.equal(finished.error, undefined, JSON.stringify(finished));
  assert.equal(finished.continuationFailed, false, JSON.stringify(finished));
  assert.equal(f.state().phase, "awaiting-manual-acceptance", JSON.stringify(finished));
  assert.equal(f.builds.length, 1, "the first build passes the protected verifier");
  assert.equal(f.reviews.length, 0);
  // The handoff says what was and was not checked.
  assert.match(JSON.stringify(finished), /livePeerVerified is false because delegation was checked against Pritha's protected local responder and no other agent was called/);
  assert.match(JSON.stringify(finished), /only after the user has granted it access/);
  const firstUse = f.progress().firstUse;
  assert.equal(firstUse.disposition, "applied-local-project");
  assert.equal(firstUse.peerVerification, "protected-local-responder");
  assert.equal(firstUse.livePeerVerified, false);
  assert.equal(firstUse.liveModelVerified, false);
  assert.match(firstUse.observed.http.briefing, /^[a-f0-9]{40}$/);
  // First use reads the declarations the verified verifier carries, so a later change of the enrollment does not hide it.
  const enrollment = path.join(f.stateRoot, "agents", "communication", "enrollments", `${PROVIDER_ID}.json`), enrolled = readFileSync(enrollment, "utf8");
  rmSync(enrollment);
  assert.equal(f.progress().firstUse.livePeerVerified, false);
  writeFileSync(enrollment, enrolled);

  // The project is the scaffolded caller with the verifier the Outcome pins.
  const target = f.paths.target;
  const verifier = readFileSync(path.join(target, "verification/product.mjs"), "utf8");
  assert.equal(sha256(verifier), pin[1]);
  assert.deepEqual(verifierPeerCapabilities(verifier), CAPABILITIES);
  assert.equal(verifier.includes(PROVIDER_ID), false);
  assert.equal(readFileSync(path.join(target, "scripts/lib/peer-client.mjs"), "utf8"), peerClientSourceFiles()[0].content);
  assert.deepEqual(JSON.parse(readFileSync(path.join(target, "runtime/communication.json"), "utf8")).consumes, [SUMMARIZE]);
  assert.deepEqual(childInteractionDefinition(target, outcome.text), { path: "/brief", examples: [{ notes: "ship the crate today" }] });
  // Creating a caller grants it nothing: no grant, no peer token, no communication state.
  assert.deepEqual(listGrants(f.options), []);
  assert.equal(existsSync(path.join(f.stateRoot, "communication")), false);

  // A revision of the built caller goes the same way: its examples are prepared and verified with the v3 verifier again.
  f.scenario.invalidError = "empty_notes";
  const revised = structuredClone(f.product);
  revised.http[1].expected_json = { error: "empty_notes" };
  const improved = await f.call("improve", { product: revised, note: "Blank notes should answer empty_notes instead of invalid_notes." });
  assert.equal(improved.error, undefined, JSON.stringify(improved));
  assert.equal(improved.continuationFailed, false, JSON.stringify(improved));
  assert.deepEqual(improved.continued, ["create_outcome", "prepare_product_trial", "approve_outcome", "deliver", "finish"]);
  assert.equal(f.builds.length, 2);
  assert.equal(f.reviews.length, 0);
  const second = f.artifact("outcome");
  assert.notEqual(second.sha256, outcome.sha256);
  const secondPin = second.text.match(/^- Verifier input: verification\/product\.mjs :: sha256:([a-f0-9]{64}) :: (\S+)$/m);
  assert.equal(secondPin[2], V3);
  assert.notEqual(secondPin[1], pin[1]);
  assert.equal(sha256(readFileSync(path.join(target, "verification/product.mjs"), "utf8")), secondPin[1]);
  assert.match(readFileSync(path.join(target, "scripts/server.mjs"), "utf8"), /"empty_notes"/);
  assert.equal(f.progress().firstUse.livePeerVerified, false);
  assert.deepEqual(listGrants(f.options), []);
});

test("factory: an Outcome is approved only with the verifier of the capabilities as they are enrolled now", { timeout: 180000 }, async t => {
  // A caller without a model of its own: the same route, and the review applies to it as well.
  const f = await callerFactory(t, "peer-caller-stale", { model: false });
  enroll(f.options, PROVIDER_ID);
  const { product, ...input } = f.input;
  const started = await f.call("init", input);
  assert.equal(started.continuationFailed, false, JSON.stringify(started));
  assert.deepEqual(started.continued, ["approve_contract", "create_outcome"]);
  const data = contractData(f.state().contract, { root: f.paths.root });
  const trial = compileProductProposal(product, data, { paths: f.paths });
  f.documents(trial);
  assert.equal(trial.http[0].peer_output.bullets[0], `${PEER_TEXT} point`);
  // Without the instance the same proposal is refused; nothing else supplies the declarations.
  assert.throws(() => compileProductProposal(product, data), { code: "factory_product_trial_peer_capability_unavailable" });
  const prepared = await f.call("prepare_product_trial", { expected_sha256: f.artifact("outcome").sha256, trial });
  assert.equal(prepared.error, undefined, JSON.stringify(prepared));
  assert.equal(prepared.verifier.provenance, V3);

  // The declaration changes after the verifier was prepared: the prepared verifier is no longer the current one.
  enroll(f.options, PROVIDER_ID, { summary: "Summarizes plain text into short bullet points, revised." }, { replace: true });
  const refused = await f.call("approve_outcome", { expected_sha256: f.artifact("outcome").sha256 });
  assert.equal(refused.error, "factory_product_trial_peer_proof_required", JSON.stringify(refused));
  assert.match(refused.detail, /^The protected verifier is not the one the host prepares now for these examples and the enrolled capabilities\. Prepare the product Trial again\.$/);
  assert.equal(f.artifact("outcome").frontmatter.status, "draft");
  assert.equal(f.state().outcomeApproval, undefined);
  // A capability that is no longer enrolled stops the same step with its own reason.
  const file = path.join(f.stateRoot, "agents", "communication", "enrollments", `${PROVIDER_ID}.json`);
  const record = readFileSync(file, "utf8");
  rmSync(file);
  const missing = await f.call("approve_outcome", { expected_sha256: f.artifact("outcome").sha256 });
  assert.equal(missing.error, "factory_product_trial_peer_capability_unavailable", JSON.stringify(missing));
  assert.equal(f.artifact("outcome").frontmatter.status, "draft");
  writeFileSync(file, record);

  // Prepared again, the Outcome is approved under the creation request, without a question.
  const again = await f.call("prepare_product_trial", { expected_sha256: f.artifact("outcome").sha256, trial });
  assert.equal(again.error, undefined, JSON.stringify(again));
  assert.notEqual(again.verifier.sha256, prepared.verifier.sha256);
  const approved = await f.call("approve_outcome", { expected_sha256: f.artifact("outcome").sha256 });
  assert.equal(approved.error, undefined, JSON.stringify(approved));
  assert.equal(f.artifact("outcome").frontmatter.status, "approved");
  assert.equal(f.reviews.length, 0);
  assert.equal((f.artifact("outcome").text.match(/^### Trial: product-http-cli$/gm) || []).length, 1, "a second preparation replaces the first block");

  // The build of this caller, which has no model of its own: first use shows the other agent's text in the answer.
  const finished = await f.call("research_decide", { answer: "Memory and the built-in local API adapter are sufficient. Delegate the summary through the copied peer client and verify the protocol through execution.", delegation_choice: "delegate" });
  assert.equal(finished.error, undefined, JSON.stringify(finished));
  assert.equal(f.state().phase, "awaiting-manual-acceptance", JSON.stringify(finished));
  assert.equal(f.builds.length, 1);
  const firstUse = f.progress().firstUse;
  assert.match(firstUse.observed.http.briefing, /^- [a-f0-9]{40} point$/);
  assert.deepEqual([firstUse.peerVerification, firstUse.livePeerVerified, Object.hasOwn(firstUse, "liveModelVerified")], ["protected-local-responder", false, false]);
  assert.match(JSON.stringify(finished), /livePeerVerified is false because/);
  assert.doesNotMatch(JSON.stringify(finished), /liveModelVerified/);
  assert.deepEqual(listGrants(f.options), []);
});

/** Replaces the prepared verifier of a draft Outcome by another text and pins that text, as an edit of both files would. */
function replaceDraftVerifier(f) {
  const row = f.artifact("outcome"), data = contractData(f.state().contract, { root: f.paths.root });
  const file = path.join(privateStateDirectory(f.paths.stateRoot, factoryTrialInputRoot(f.paths, data, row), { create: false }), "verification/product.mjs");
  const prepared = readFileSync(file, "utf8"), other = swap(prepared, "const timeoutMs = 10000;", "const timeoutMs = 10001;");
  writeFileSync(file, other);
  writeFileSync(row.file, swap(row.text, sha256(prepared), sha256(other)));
  return { data, restore: () => { writeFileSync(file, prepared); writeFileSync(row.file, row.text); } };
}

test("review: a draft whose verifier is not the host's is refused with the reason of its kind", { timeout: 180000 }, async t => {
  // An agent with a model and no delegation: the reason it always had.
  const plain = await productFactoryFixture({ connectorId: "claude", model: "claude-sonnet-5-5", childProvider: "claude", childModel: "claude-haiku-4-5-20251001", httpOnly: true, rawResearch: true,
    slug: "review-plain", name: "Review plain", field: "text", route: "/run", portVariable: "REVIEW_PLAIN_PORT", cliInput: "first", httpInput: "second", result: text => ({ answer: text }) },
  () => {}, { automate: true, creationMode: "model-led" });
  t.after(() => plain.close());
  assert.deepEqual((await plain.call("init", { brief: plain.brief, build_token_budget: 10000, build_iteration_budget: 6 })).continued, ["approve_contract", "create_outcome"]);
  assert.equal((await plain.call("prepare_product_trial", { expected_sha256: plain.artifact("outcome").sha256, trial: plain.trial })).error, undefined);
  assert.match(plain.artifact("outcome").text, new RegExp(`:: ${V2}$`, "m"));
  assert.doesNotMatch(plain.artifact("outcome").text, /local responder and calls no other agent/);
  assert.equal(reviewProductTrials(plain.paths, plain.artifact("outcome"), contractData(plain.state().contract, { root: plain.paths.root })).length > 0, true);
  const changedPlain = replaceDraftVerifier(plain);
  assert.throws(() => reviewProductTrials(plain.paths, plain.artifact("outcome"), changedPlain.data), error => error.code === "factory_product_trial_model_proof_required" && error.detail === undefined);
  const refusedPlain = await plain.call("approve_outcome", { expected_sha256: plain.artifact("outcome").sha256 });
  assert.equal(refusedPlain.error, "factory_product_trial_model_proof_required", JSON.stringify(refusedPlain));
  changedPlain.restore();
  assert.equal((await plain.call("approve_outcome", { expected_sha256: plain.artifact("outcome").sha256 })).error, undefined);

  // A caller, with or without a model: the reason names the capabilities.
  for (const model of [true, false]) {
    const f = await callerFactory(t, `review-caller-${model ? "model" : "plain"}`, { model });
    enroll(f.options, PROVIDER_ID);
    const { product, ...input } = f.input;
    assert.deepEqual((await f.call("init", input)).continued, ["approve_contract", "create_outcome"]);
    const data = contractData(f.state().contract, { root: f.paths.root });
    assert.equal((await f.call("prepare_product_trial", { expected_sha256: f.artifact("outcome").sha256, trial: compileProductProposal(product, data, { paths: f.paths }) })).error, undefined);
    const changed = replaceDraftVerifier(f);
    assert.throws(() => reviewProductTrials(f.paths, f.artifact("outcome"), changed.data), error => error.code === "factory_product_trial_peer_proof_required" && /Prepare the product Trial again\.$/.test(error.detail), String(model));
    changed.restore();
    assert.equal(reviewProductTrials(f.paths, f.artifact("outcome"), data).some(file => file.path === "verification/product.mjs"), true);
  }
});
