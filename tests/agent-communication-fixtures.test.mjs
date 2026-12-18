import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { childInteractionDefinition, requestChildProduct } from "../scripts/lib/child-interaction.mjs";
import { parseDocument, validateAgainstSchema } from "../scripts/agent-communication/contracts.mjs";
import { communicationFixture, readFixtureDocuments, SPECIALIST, CALLER } from "./helpers/agent-communication-fixture.mjs";

test("fixture agents use the verifier format and product path the host already trusts", async t => {
  const fixture = communicationFixture(t);
  for (const relative of ["mother", "state", "children"]) assert.ok(fs.statSync(path.join(fixture.parent, relative)).isDirectory());
  assert.notEqual(fixture.stateRoot, process.env.PRITHA_STATE_ROOT);
  for (const [name, agent] of Object.entries({ specialist: SPECIALIST, caller: CALLER })) {
    const { project, outcomeText } = fixture.agents[name];
    assert.ok(project.startsWith(fixture.agentParent + path.sep));
    const definition = childInteractionDefinition(project, outcomeText);
    const successful = agent.checks.filter(check => (check.expected_status ?? 200) === 200);
    assert.deepEqual(definition, { path: agent.route, examples: successful.map(check => check.input_json) });
    const served = await fixture.startAgent(name);
    for (const check of successful) {
      const response = await requestChildProduct({ projectPath: project, upstream: served.upstream, definition, input: check.input_json });
      assert.deepEqual(response, { ok: true, status: 200, output: check.expected_json });
    }
    assert.equal(served.observed.requests.length, successful.length);
    assert.equal(served.observed.health, successful.length);
  }
  // The protected hash pin still guards the fixture verifier.
  fs.appendFileSync(fixture.agents.specialist.verifierPath, "// changed\n");
  assert.throws(() => childInteractionDefinition(fixture.agents.specialist.project, fixture.agents.specialist.outcomeText), { code: "agent_verification_changed" });
});

test("a test can hold a specialist request open and choose its status", async t => {
  const fixture = communicationFixture(t);
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const served = await fixture.startAgent("specialist", { respond: async () => { await held; return { status: 503, body: { error: "busy" } }; } });
  const { project, outcomeText } = fixture.agents.specialist;
  const pending = requestChildProduct({ projectPath: project, upstream: served.upstream, definition: childInteractionDefinition(project, outcomeText), input: SPECIALIST.checks[0].input_json });
  while (!served.observed.requests.length) await new Promise(resolve => setTimeout(resolve, 5));
  release();
  assert.deepEqual(await pending, { ok: false, status: 503, output: { error: "busy" } });
});

test("the sample descriptor declares exactly what the specialist's protected examples show", () => {
  const { descriptor } = readFixtureDocuments();
  assert.ok(parseDocument("descriptor", descriptor));
  const { portable } = descriptor;
  assert.equal(portable.agent_id, SPECIALIST.agentId);
  assert.deepEqual(portable.example, { input: SPECIALIST.checks[0].input_json, output: SPECIALIST.checks[0].expected_json });
  // Enrollment rule (plan 6.1): every successful protected example validates
  // against the declared schemas; the refusal example does not.
  for (const check of SPECIALIST.checks) {
    const valid = !validateAgainstSchema(portable.input_schema, check.input_json).length && !validateAgainstSchema(portable.output_schema, check.expected_json).length;
    assert.equal(valid, (check.expected_status ?? 200) === 200, JSON.stringify(check.input_json));
  }
});
