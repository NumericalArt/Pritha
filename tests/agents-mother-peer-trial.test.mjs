import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {appendFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {productFactoryFixture,scenarios,until} from './helpers/product-factory.mjs';
import {writeEnrollment} from '../scripts/agent-communication/directory.mjs';
import {agentInstanceKey} from '../scripts/agents-mother/identity.mjs';
import {readFixtureDocuments} from './helpers/agent-communication-fixture.mjs';
import {PEER_TEXT,firstUseExamples,productTrialVerifier} from '../scripts/agents-mother/factory-product-trial.mjs';
import {generatedAgentFiles} from '../scripts/agents-mother/scaffold/index.mjs';

/** A caller that follows the protocol. `managed` is the managed /health and
 * /stop handler of the factory fixture; without it /health answers plainly. */
function callerSource({ managed = "", port = "FIXTURE_PORT" } = {}) {
  return `import http from 'node:http';
import { createPeerClient, taskContextFrom } from './lib/peer-client.mjs';
${managed}
const peerClient = createPeerClient({ pollMs: 20 }), CAP = '${SUMMARIZE}';
const unavailable = res => { res.writeHead(503); res.end(JSON.stringify({ error: 'peer_unavailable' })); };
const server = http.createServer(async (req, res) => {
  ${managed ? "if (managed(req, res, server)) return;" : "if (req.url === '/health') { res.end(JSON.stringify({ ok: true })); return; }"}
  let body = ''; for await (const part of req) body += part;
  const input = JSON.parse(body);
  res.setHeader('content-type', 'application/json');
  if (typeof input.notes !== 'string' || !input.notes.trim()) { res.writeHead(400); res.end(JSON.stringify({ error: 'invalid_notes' })); return; }
  if (input.plain === true) { res.end(JSON.stringify({ briefing: '- ' + input.notes })); return; }
  try {
    const { candidates } = await peerClient.discover({ capability: CAP });
    if (!candidates.length) return unavailable(res);
    const { descriptor } = await peerClient.describe({ agent_id: candidates[0].portable.agent_id, capability: CAP });
    const receipt = await peerClient.delegate({ context: taskContextFrom(req.headers), capability: CAP, goal: 'Summarize the notes into bullets.', input: { text: input.notes, bullets: 2 }, data_category: descriptor.portable.data_categories[0] });
    const result = await peerClient.wait(receipt);
    if (result.state !== 'completed' || !Array.isArray(result.result.bullets) || !result.result.bullets.length) return unavailable(res);
    res.end(JSON.stringify({ briefing: result.result.bullets.map(bullet => '- ' + bullet).join('\\n') }));
  } catch { unavailable(res); }
});
server.listen(Number(process.env.${port}), '127.0.0.1');
`;
}
/** Replaces one fragment of a source that must occur exactly once. */
function swap(source, from, to) {
  assert.equal(source.split(from).length, 2, `fragment occurs once: ${from}`);
  return source.replace(from, () => to);
}


const SUMMARIZE = "text.summarize-bullets@1";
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

  const fixed=swap(callerSource(),"result.result.bullets.map(bullet => '- ' + bullet)","['constant']");
  caller.refuses("a fixed answer cannot prove delegation",fixed,/peer|expected_json|observed|match|expected|differ/i);
});

test('the public factory binds the peer verifier to the enrollment and requests both approvals', {timeout:30000}, async t=>{
  const f=await productFactoryFixture(scenarios[1]);
  t.after(()=>f.close());
  const ok=value=>assert.equal(value.error,undefined,JSON.stringify(value));
  const approve=async(kind,hash)=>{
    const operation=f.call('approve_'+kind,{expected_sha256:hash});
    await until(()=>f.pending().length===1);
    await f.answer();
    ok(await operation);
  };
  ok(await f.call('init',{brief:{...f.brief,communication:CLIENT.communication},build_token_budget:10000}));
  assert.match(f.artifact('contract').text,/text\.summarize-bullets@1/);
  assert.equal(f.state().contractApproval,undefined);
  await approve('contract',f.artifact('contract').sha256);
  ok(await f.call('create_outcome'));
  const trial=f.trial;
  trial.http[0]={...trial.http[0],peer_output:{bullets:[PEER_TEXT]},expected_json:{briefing:PEER_TEXT}};
  const draft=f.artifact('outcome').sha256;
  const prepare=()=>f.call('prepare_product_trial',{expected_sha256:draft,trial});
  assert.equal((await prepare()).error,'factory_product_trial_peer_capability_unavailable');
  assert.equal(f.artifact('outcome').sha256,draft);
  const record=readFixtureDocuments().enrollment;
  writeEnrollment({...record,instance_key:agentInstanceKey(f.stateRoot)},f.paths);
  const prepared=await prepare();
  ok(prepared);
  assert.equal(prepared.verifier.provenance,'host-template:api-cli-product-v3');
  assert.equal(f.state().outcomeApproval,undefined);
  await approve('outcome',prepared.sha256);
  assert.ok(f.state().outcomeApproval);
});
