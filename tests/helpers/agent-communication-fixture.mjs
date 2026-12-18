// Isolated fixture for agent-communication tests: a temporary instance
// (mother root, state root, agent parent) and two synthetic API agents, a
// specialist and a caller. Each agent has a protected product verifier in the
// format the host reads (`childInteractionDefinition`) and the Outcome line
// that pins its hash. Nothing here starts a live agent, calls a model or reads
// the operator's instance.
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { agentInstanceKey } from "../../scripts/agents-mother/identity.mjs";
import { communicationContractSection } from "../../scripts/agents-mother/communication.mjs";

export const VERIFIER_PROVENANCE = "host-template:api-cli-product-v2";
export const documentsPath = fileURLToPath(new URL("../fixtures/agent-communication/documents.json", import.meta.url));
export const readFixtureDocuments = () => JSON.parse(fs.readFileSync(documentsPath, "utf8"));

const splitSentences = value => String(value).split(/(?<=\.)\s+/).filter(Boolean);

export const SPECIALIST = Object.freeze({
  agentId: "fixture-bullet-summarizer",
  name: "Bullet Summarizer",
  folder: "bullet-summarizer",
  route: "/summarize",
  checks: [
    { path: "/summarize", input_json: { text: "Alpha beta. Gamma delta. Epsilon zeta.", bullets: 2 }, expected_json: { bullets: ["Alpha beta.", "Gamma delta."] } },
    { path: "/summarize", input_json: { text: "One. Two.", bullets: 1 }, expected_json: { bullets: ["One."] } },
    { path: "/summarize", input_json: { text: "" }, expected_status: 400, expected_json: { error: "text_required" } },
  ],
  respond: input => (typeof input?.text === "string" && input.text
    ? { status: 200, body: { bullets: splitSentences(input.text).slice(0, input.bullets) } }
    : { status: 400, body: { error: "text_required" } }),
});

/** The lines of the Contract section the factory writes for a brief's
 * `communication` value; `edit` may then replace a field's value, or drop the
 * field with null, to build a Contract the factory would not write. */
export function communicationLines(communication, edit = {}) {
  const lines = communicationContractSection(communication).trimEnd().split("\n");
  return lines.flatMap(line => {
    const name = line.match(/^- (A2A [^:]+):/)?.[1];
    if (!name || !(name in edit)) return [line];
    return edit[name] === null ? [] : [`- ${name}: ${edit[name]}`];
  });
}

export const CALLER = Object.freeze({
  agentId: "fixture-briefing-caller",
  name: "Briefing Caller",
  folder: "briefing-caller",
  route: "/brief",
  // The accepted Contract declares the caller role in its A2A section, as the factory writes it.
  contractLines: communicationLines({ mode: "client", consumes: ["text.summarize-bullets@1"] }),
  checks: [
    { path: "/brief", input_json: { notes: "One. Two." }, expected_json: { briefing: "- One." } },
  ],
  respond: input => ({ status: 200, body: { briefing: `- ${splitSentences(input?.notes)[0] || ""}` } }),
});

/** Verifier text whose first line the host parses. */
export function verifierSource(checks) {
  return `const checks = JSON.parse(${JSON.stringify(JSON.stringify({ http: checks }))});\n`
    + "// Synthetic fixture verifier: the host reads only the line above.\n"
    + "console.log(JSON.stringify({ type: 'pritha-product-demo-v2', checks: checks.http.length }));\n";
}

export function outcomeVerifierLine(content) {
  return `- Verifier input: verification/product.mjs :: sha256:${createHash("sha256").update(content).digest("hex")} :: ${VERIFIER_PROVENANCE}`;
}

/** A catalog Markdown artifact (Contract, Outcome) in the agent memory root. */
export function catalogArtifact(frontmatter, body) {
  const lines = Object.entries(frontmatter).filter(([, value]) => value !== undefined).map(([key, value]) => `${key}: ${value}`);
  return `---\n${lines.join("\n")}\ncreated: 2026-11-16\nupdated: 2026-11-16\n---\n\n${body}\n`;
}

function writeAgentProject(agentParent, agent) {
  const project = path.join(agentParent, agent.folder);
  for (const directory of ["verification", "scripts", ".state"]) fs.mkdirSync(path.join(project, directory), { recursive: true });
  fs.writeFileSync(path.join(project, "AGENTS.md"), `# ${agent.agentId}\n\nSynthetic agent for communication tests.\n`);
  fs.writeFileSync(path.join(project, "scripts/server.mjs"), "// Placeholder: tests serve this agent in-process.\n");
  const verifier = verifierSource(agent.checks);
  fs.writeFileSync(path.join(project, "verification/product.mjs"), verifier);
  return { ...agent, project, verifierPath: path.join(project, "verification/product.mjs"), outcomeText: `## Verification\n\n${outcomeVerifierLine(verifier)}\n` };
}

/** An accepted Contract and an approved Outcome that pins the verifier, so
 * the catalog identifies the agent and binds it to its project. */
function writeCatalogEntries(memoryRoot, instanceKey, agent) {
  const contracts = path.join(memoryRoot, "contracts");
  fs.mkdirSync(contracts, { recursive: true });
  const contractPath = path.join(contracts, `${agent.agentId}-contract.md`);
  const outcomePath = path.join(contracts, `${agent.agentId}-outcome.md`);
  fs.writeFileSync(contractPath, catalogArtifact({ id: `contract-${agent.agentId}`, type: "agent-contract", status: "accepted", agent_id: agent.agentId, instance_key: instanceKey, project_path: agent.project },
    `# Agent Project Contract: ${agent.name}\n\n- Agent name: ${agent.name}\n- Primary mission: Synthetic agent for communication tests.${(agent.contractLines || []).map(line => `\n${line}`).join("")}`));
  fs.writeFileSync(outcomePath, catalogArtifact({ id: `outcome-${agent.agentId}`, type: "agent-outcome-spec", status: "approved", agent_id: agent.agentId, instance_key: instanceKey, contract_path: contractPath },
    `# Agent Outcome Spec: ${agent.name}\n\n${agent.outcomeText}`));
  return { ...agent, contractPath, outcomePath };
}

/** Adds a synthetic agent (project and catalog entries) to an existing
 * instance, for a test that has its own instance: a factory fixture. */
export function installFixtureAgent({ stateRoot, agentParent }, definition) {
  const memoryRoot = path.join(stateRoot, "agents");
  fs.mkdirSync(memoryRoot, { recursive: true });
  return writeCatalogEntries(memoryRoot, agentInstanceKey(stateRoot), writeAgentProject(agentParent, definition));
}

/** Creates the isolated instance and removes it after the test. */
export function communicationFixture(t) {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pritha-communication-")));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const root = path.join(parent, "mother");
  const stateRoot = path.join(parent, "state");
  const agentParent = path.join(parent, "children");
  const memoryRoot = path.join(stateRoot, "agents");
  for (const directory of [root, stateRoot, agentParent, memoryRoot]) fs.mkdirSync(directory, { recursive: true });
  const servers = [];
  t.after(() => Promise.all(servers.map(server => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }))));
  const instanceKey = agentInstanceKey(stateRoot);
  const agents = {};
  /** Adds a synthetic agent (project and catalog entries) under `name`. */
  const addAgent = (name, definition) => (agents[name] = writeCatalogEntries(memoryRoot, instanceKey, writeAgentProject(agentParent, definition)));
  addAgent("specialist", SPECIALIST);
  addAgent("caller", CALLER);

  /** Serves an agent on loopback and writes its managed service record.
   * `respond(input, request)` may return a promise, so a test can hold a
   * request open to exercise deadlines and cancellation. */
  async function startAgent(name, { respond } = {}) {
    const agent = agents[name];
    const handler = respond || agent.respond;
    const instanceId = randomUUID();
    const observed = { health: 0, requests: [] };
    const server = http.createServer(async (request, response) => {
      response.setHeader("content-type", "application/json");
      if (request.method === "GET" && request.url === "/health") {
        observed.health++;
        response.end(JSON.stringify({ status: "ok", instance_id: instanceId, pid: process.pid }));
        return;
      }
      if (request.method !== "POST" || request.url !== agent.route) { response.statusCode = 404; response.end("{}"); return; }
      let body = "";
      for await (const chunk of request) body += chunk;
      let input;
      try { input = JSON.parse(body); } catch { input = null; }
      observed.requests.push(input);
      const { status = 200, body: output } = await handler(input, request);
      response.statusCode = status;
      response.end(typeof output === "string" ? output : JSON.stringify(output));
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    servers.push(server);
    const port = server.address().port;
    const project = fs.realpathSync(agent.project);
    const record = { pid: process.pid, instance_id: instanceId, project_root: project, server_path: path.join(project, "scripts/server.mjs"), port };
    fs.writeFileSync(path.join(agent.project, ".state/service.pid.json"), JSON.stringify(record));
    return { upstream: `http://127.0.0.1:${port}`, port, instanceId, record, observed };
  }

  return { parent, root, stateRoot, agentParent, memoryRoot, instanceKey, options: { root, stateRoot, agentParent }, agents, addAgent, startAgent };
}
