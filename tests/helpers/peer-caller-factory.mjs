// A synthetic agent that delegates and follows the delegation protocol, and
// the model-led factory fixture whose builder writes it. Shared by the tests
// of the product verifier (S12) and of Pritha's design step (S13). Nothing
// here calls a model or another agent.
import assert from "node:assert/strict";
import { PEER_TEXT } from "../../scripts/agents-mother/factory-product-trial.mjs";
import { productFactoryFixture } from "./product-factory.mjs";

export const SUMMARIZE = "text.summarize-bullets@1";

/** A caller that follows the protocol. `managed` is the managed /health and
 * /stop handler of the factory fixture; without it /health answers plainly. */
export function callerSource({ managed = "", port = "FIXTURE_PORT" } = {}) {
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
export function swap(source, from, to) {
  assert.equal(source.split(from).length, 2, `fragment occurs once: ${from}`);
  return source.replace(from, () => to);
}

/** The model-led factory fixture for a caller whose builder writes a server that follows the protocol.
 * With `model`, the caller gives the other agent's result to its own model. */
export async function callerFactory(t, slug, { model = true, connectorId = "claude", builderModel = "claude-sonnet-5-5", hostOptions } = {}) {
  const plain = managed => swap(callerSource({ managed, port: "PEER_CALLER_PORT" }), "if (input.plain === true) { res.end(JSON.stringify({ briefing: '- ' + input.notes })); return; }", "");
  const withModel = managed => swap(swap(plain(managed), "import { createPeerClient, taskContextFrom } from './lib/peer-client.mjs';",
    "import { createPeerClient, taskContextFrom } from './lib/peer-client.mjs';\nimport { readChildProvider, requestChildModel } from './lib/child-model-client.mjs';"),
  "res.end(JSON.stringify({ briefing: result.result.bullets.map(bullet => '- ' + bullet).join('\\n') }));",
  `let answer;
    try { const selected = readChildProvider(process.cwd()); answer = await requestChildModel(selected.configuration, { system: 'Write a briefing as JSON from these points.', messages: [{ role: 'user', content: result.result.bullets.join('\\n') }], maxTokens: 256 }, selected); }
    catch (error) { res.writeHead(503); res.end(JSON.stringify({ error: error.code || 'provider_unavailable' })); return; }
    res.end(JSON.stringify(JSON.parse(answer.content[0].text)));`);
  const scenario = { connectorId, model: builderModel, ...(model ? { childProvider: "claude", childModel: "claude-haiku-4-5-20251001" } : {}), httpOnly: true, rawResearch: true,
    slug, name: `Peer ${slug}`, field: "notes", route: "/brief", portVariable: "PEER_CALLER_PORT", cliInput: "first", httpInput: "second", result: text => ({ briefing: text }),
    // The synthetic builder: a later revision may ask for another code on blank notes.
    serverSource: managed => (model ? withModel : plain)(managed).replaceAll("'invalid_notes'", JSON.stringify(scenario.invalidError || "invalid_notes")) };
  const f = await productFactoryFixture(scenario, () => {}, { automate: true, creationMode: "model-led", hostOptions });
  // A Trial prepared by hand (the incremental route) is the one whose commands the synthetic build documents.
  f.documents = trial => { scenario.productTrial = () => trial; };
  t.after(() => f.close());
  const answered = model ? { model_output: { briefing: "__PRITHA_MODEL_TEXT__" }, expected_json: { briefing: "__PRITHA_MODEL_TEXT__" } } : { expected_json: { briefing: `- ${PEER_TEXT} point` } };
  const product = { http: [
    { functions: [1], path: "/brief", input_json: { notes: "ship the crate today" }, peer_output: { bullets: [`${PEER_TEXT} point`] }, ...answered },
    { functions: [1], path: "/brief", input_json: { notes: "  " }, expected_status: 400, expected_json: { error: "invalid_notes" } },
    { functions: [1], path: "/brief", input_json: { notes: "the dock is closed today" }, peer_error: "peer_unavailable", expected_status: 503, expected_json: { error: "peer_unavailable" } },
  ] };
  const options = { root: f.root, stateRoot: f.stateRoot, agentParent: f.agentParent };
  return Object.assign(f, { product, options, input: { brief: { ...f.brief, communication: { mode: "client", consumes: [SUMMARIZE] } }, product, build_token_budget: 10000, build_iteration_budget: 6 } });
}
