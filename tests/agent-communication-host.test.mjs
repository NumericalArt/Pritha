import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "../interfaces/control-center/node_modules/typescript/lib/typescript.js";
import { TASK_CONTEXT_HEADER, requestChildProduct } from "../scripts/lib/child-interaction.mjs";
import { readChildModelUsage } from "../scripts/lib/child-model-usage.mjs";
import { contractCommunicationMode, enrollCapability, listCapabilities } from "../scripts/agent-communication/directory.mjs";
import { CONTEXT_HEADER, createGrant, revokeGrant, rootKey, setHostSwitch, verifyPeerToken, verifyTaskContext } from "../scripts/agent-communication/policy.mjs";
import {
  INTERACTION_CONTEXT_TTL_MS, PEER_ROUTE, brokerUsageMeter, callerEligibility, closeCommunicationHost, communicationHost, interactionTaskContext,
  peerStartEnvironment, revokePeerAccess, servePeerHttpRequest, trackInteraction,
} from "../scripts/agent-communication/host.mjs";
import { CALLER, SPECIALIST, communicationFixture, communicationLines, readFixtureDocuments } from "./helpers/agent-communication-fixture.mjs";

const PORT = 3420;
const URL_ = `http://127.0.0.1:${PORT}${PEER_ROUTE}`;
const verified = () => ({ verification: { status: "verified", head: "a".repeat(40) }, run: { updatedAt: "2026-11-16T08:00:00.000Z" } });
const hosts = () => globalThis.__prithaCommunicationHosts || new Map();

async function setup(t, { enable = true } = {}) {
  const fixture = communicationFixture(t);
  const options = { ...fixture.options, readiness: verified };
  t.after(() => closeCommunicationHost(options));
  enrollCapability(readFixtureDocuments().descriptor.portable, options);
  const pin = (await listCapabilities(options)).rows[0].descriptor_revision;
  const terms = (changes = {}) => ({
    caller_agent_id: CALLER.agentId, provider_agent_id: SPECIALIST.agentId, capability_id: "text.summarize-bullets", version_major: 1,
    pinned_descriptor_revision: pin, data_categories: ["user-supplied-text"], quota: { max_calls: 100, window_ms: 600000 },
    deadline_ms: 60000, root_budget: { max_subtasks: 3, max_reserved_tokens: 30000 }, valid_for_ms: 30 * 86400000, ...changes,
  });
  const grant = await createGrant(terms(), { ...options, actor: "user" });
  if (enable) setHostSwitch(true, { ...options, actor: "user" });
  /** A request as a child process sends it to the host route. */
  const peerRequest = (token, body, { context, headers = {}, url = URL_, method = "POST" } = {}) => new Request(url, {
    method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json", ...(context ? { [CONTEXT_HEADER]: context } : {}), ...headers },
    ...(method === "POST" ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  });
  const call = async (token, body, extra) => {
    const response = await servePeerHttpRequest(peerRequest(token, body, extra), options);
    return { status: response.status, body: await response.json(), headers: response.headers };
  };
  let counter = 0;
  const delegation = (data = { text: "Alpha beta. Gamma delta.", bullets: 1 }) => ({
    operation: "delegate",
    request: { ...structuredClone(readFixtureDocuments().delegationRequest), idempotency_key: `host-key-${++counter}`, inputs: [{ media_type: "application/json", data_category: "user-supplied-text", data }] },
  });
  return { fixture, options, pin, terms, grant, peerRequest, call, delegation };
}

test("Start gives a peer token only to an agent that may delegate, Stop revokes it, and other agents leave no trace", async t => {
  // An instance where nothing was ever set up: every entry point is inert.
  const untouched = communicationFixture(t);
  assert.deepEqual(peerStartEnvironment({ agentId: CALLER.agentId, port: PORT }, untouched.options), {});
  assert.equal(revokePeerAccess(CALLER.agentId, untouched.options), false);
  assert.equal(interactionTaskContext(CALLER.agentId, untouched.options), null);
  for (const agentId of [null, undefined, "", "../x"]) {
    assert.deepEqual(peerStartEnvironment({ agentId, port: PORT }, untouched.options), {});
    assert.equal(revokePeerAccess(agentId, untouched.options), false);
  }
  assert.deepEqual(fs.readdirSync(untouched.stateRoot), ["agents"], "no private state and no execution database were created");
  assert.equal(hosts().has(untouched.stateRoot), false, "no communicator was created");

  const { fixture, options, terms, grant } = await setup(t, { enable: false });
  const start = agentId => peerStartEnvironment({ agentId, port: PORT }, options);
  // Enrollment and a grant exist, but the user has not turned delegation on.
  assert.deepEqual([start(CALLER.agentId), callerEligibility(CALLER.agentId, options)], [{}, { eligible: false, reason: "switch_off" }]);
  setHostSwitch(true, { ...options, actor: "user" });
  assert.deepEqual(callerEligibility(CALLER.agentId, options), { eligible: true, reason: null });

  const environment = start(CALLER.agentId);
  assert.deepEqual(Object.keys(environment).sort(), ["PRITHA_PEER_TOKEN", "PRITHA_PEER_URL"]);
  assert.equal(environment.PRITHA_PEER_URL, `http://127.0.0.1:${PORT}/api/agent-communication`);
  assert.match(environment.PRITHA_PEER_TOKEN, /^[a-f0-9]{64}$/);
  assert.deepEqual(verifyPeerToken(environment.PRITHA_PEER_TOKEN, options), { caller_agent_id: CALLER.agentId });
  assert.throws(() => peerStartEnvironment({ agentId: CALLER.agentId, port: 70000 }, options), { message: "communication_port_invalid" });

  // The Contract decides the role: no A2A section (a legacy agent), a provider, a discovery-only agent, or
  // anything not plainly and validly enabled gets nothing.
  assert.deepEqual([contractCommunicationMode(CALLER.agentId, options), contractCommunicationMode(SPECIALIST.agentId, options)], ["client", null]);
  const client = { mode: "client", consumes: ["text.summarize-bullets@1"] };
  const variants = [
    ["provider", communicationLines({ mode: "provider", provides: "text.summarize-bullets" }), "provider"],
    ["both", communicationLines({ mode: "both", consumes: ["text.summarize-bullets@1"], provides: "notes.brief" }), "both"],
    ["discovery", communicationLines({ mode: "discovery-only", consumes: ["text.summarize-bullets@1"] }), "discovery-only"],
    ["later", communicationLines(client, { "A2A enabled": "later" }), null],
    ["off", communicationLines(client, { "A2A enabled": "false" }), null],
    ["norole", communicationLines(client, { "A2A role": "none" }), null],
    ["twice", [...communicationLines(client), "- A2A enabled: false"], null],
    ["tworoles", [...communicationLines(client), "- A2A role: none"], null],
    // Field lines outside the section declare nothing.
    ["bare", ["- A2A enabled: true", "- A2A role: client"], null],
    ["quoted", ["Some text - A2A enabled: true", "> - A2A role: client"], null],
    // An enabled section with a field that Contract validation refuses activates nothing.
    ["invalid", communicationLines(client, { "A2A auth": "none-local-only" }), null],
    ["nocapability", communicationLines(client, { "A2A consumed peer agents": "none" }), null],
    ["twosections", [...communicationLines(client), ...communicationLines(client)], null],
    // Prose that mentions a field is not a second field.
    ["mentioned", [...communicationLines(client), "Note: the line `- A2A role: client` and `- A2A enabled: true` above declare the role."], "client"],
  ];
  for (const [name, contractLines, mode] of variants) {
    const agentId = `fixture-variant-${name}`;
    fixture.addAgent(name, { ...CALLER, agentId, folder: `variant-${name}`, contractLines });
    assert.equal(contractCommunicationMode(agentId, options), mode, name);
    await createGrant(terms({ caller_agent_id: agentId }), { ...options, actor: "user" });
    const mayDelegate = mode === "both" || mode === "client";
    assert.equal(Object.keys(start(agentId)).length, mayDelegate ? 2 : 0, name);
    if (!mayDelegate) assert.deepEqual(callerEligibility(agentId, options), { eligible: false, reason: "contract_mode" });
  }
  assert.deepEqual([start(SPECIALIST.agentId), callerEligibility(SPECIALIST.agentId, options).reason], [{}, "contract_mode"]);
  assert.equal(contractCommunicationMode("fixture-missing", options), null);

  // A restart replaces the token; Stop revokes it.
  const second = start(CALLER.agentId);
  assert.notEqual(second.PRITHA_PEER_TOKEN, environment.PRITHA_PEER_TOKEN);
  assert.throws(() => verifyPeerToken(environment.PRITHA_PEER_TOKEN, options), { reason: "token_invalid" });
  assert.equal(revokePeerAccess(CALLER.agentId, options), true);
  assert.throws(() => verifyPeerToken(second.PRITHA_PEER_TOKEN, options), { reason: "token_revoked" });

  // Without an active grant a Start gives nothing and ends the earlier token.
  const third = start(CALLER.agentId);
  revokeGrant(grant.grant_id, options);
  assert.deepEqual([start(CALLER.agentId), callerEligibility(CALLER.agentId, options)], [{}, { eligible: false, reason: "no_active_grant" }]);
  assert.throws(() => verifyPeerToken(third.PRITHA_PEER_TOKEN, options), { reason: "token_revoked" });
});

test("a host-routed request carries a task context only for an agent that may delegate", async t => {
  const { fixture, options } = await setup(t);
  const header = interactionTaskContext(CALLER.agentId, options);
  assert.match(header, /^ctx_[A-Za-z0-9_-]{16,96}\.[a-f0-9]{64}$/);
  const host = communicationHost(options);
  const context = verifyTaskContext(header, CALLER.agentId, host.ctx);
  assert.deepEqual([context.caller_agent_id, context.depth, Date.parse(context.expires_at) - Date.parse(context.issued_at), context.root_budget], [CALLER.agentId, 0, INTERACTION_CONTEXT_TTL_MS, { max_subtasks: 3, max_reserved_tokens: 30000 }]);
  assert.equal(host.coordinator.getIntent(rootKey(context.root_ref)).kind, "peer-root");
  assert.notEqual(interactionTaskContext(CALLER.agentId, options), header, "every request gets its own context");
  assert.deepEqual([interactionTaskContext(SPECIALIST.agentId, options), interactionTaskContext(null, options)], [null, null]);
  assert.equal(TASK_CONTEXT_HEADER, CONTEXT_HEADER);

  // The product request, and only it, carries the header; without a context the request is as before.
  const served = await fixture.startAgent("caller");
  const sent = [];
  const fetchImpl = (url, init) => { sent.push({ url: String(url), headers: { ...(init?.headers || {}) } }); return fetch(url, init); };
  const request = extra => requestChildProduct({ projectPath: fixture.agents.caller.project, upstream: served.upstream, definition: { path: CALLER.route }, input: { notes: "One. Two." }, fetchImpl, ...extra });
  assert.deepEqual((await request({ taskContext: header })).output, { briefing: "- One." });
  assert.deepEqual(sent.map(item => [new URL(item.url).pathname, item.headers[CONTEXT_HEADER]]), [["/health", undefined], ["/brief", header]]);
  sent.length = 0;
  await request({});
  assert.deepEqual(sent.map(item => [new URL(item.url).pathname, item.headers]), [["/health", {}], ["/brief", { "content-type": "application/json" }]]);
  for (const taskContext of ["", "ctx_short.0", `${header} extra`, 42, null]) await assert.rejects(request({ taskContext }), { code: "agent_input_invalid" });

  // With the switch off, or after the grant is gone, no context is minted.
  setHostSwitch(false, options);
  assert.equal(interactionTaskContext(CALLER.agentId, options), null);
});

test("the whole chain: a host-routed request lets the caller delegate over the route and answer with the specialist's result", async t => {
  const { fixture, options, call, delegation } = await setup(t);
  const specialist = await fixture.startAgent("specialist");
  const { PRITHA_PEER_TOKEN: token } = peerStartEnvironment({ agentId: CALLER.agentId, port: PORT }, options);
  // The caller agent: forwards the context it was given, delegates the summary, waits for the result, answers itself.
  const caller = await fixture.startAgent("caller", {
    respond: async (input, request) => {
      const context = request.headers[CONTEXT_HEADER];
      const admitted = await call(token, delegation({ text: input.notes, bullets: 1 }), { context });
      if (!admitted.body.ok) return { status: 200, body: { briefing: "", unavailable: admitted.body.error.code } };
      for (;;) {
        const { body } = await call(token, { operation: "get", task_ref: admitted.body.receipt.task_ref });
        if (body.result.state === "completed") return { status: 200, body: { briefing: `- ${body.result.result.bullets[0]}` } };
        if (!["admitted", "dispatching"].includes(body.result.state)) return { status: 200, body: { briefing: "", unavailable: body.result.error?.code || body.result.state } };
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    },
  });
  // The host side of a card interaction.
  const interact = async (input, taskContext) => {
    const ended = trackInteraction(CALLER.agentId, options);
    try { return await requestChildProduct({ projectPath: fixture.agents.caller.project, upstream: caller.upstream, definition: { path: CALLER.route }, input, ...(taskContext ? { taskContext } : {}) }); }
    finally { ended(); }
  };
  const answer = await interact({ notes: "Zebra first. Apple second." }, interactionTaskContext(CALLER.agentId, options));
  assert.deepEqual([answer.ok, answer.output], [true, { briefing: "- Zebra first." }]);
  assert.deepEqual(specialist.observed.requests, [{ text: "Zebra first. Apple second.", bullets: 1 }]);
  const host = communicationHost(options);
  await host.communicator.idle();
  const [task] = host.coordinator.listIntents({ kind: "peer-task" });
  assert.deepEqual([task.state, task.caller_agent_id, task.provider_agent_id, task.settlement], ["completed", CALLER.agentId, SPECIALIST.agentId, "unknown"], "the fixture specialist has no broker connection, so its use is unknown");
  assert.deepEqual(host.coordinator.claims(), []);

  // The same caller invoked without a host-minted context cannot delegate and reports that itself.
  const direct = await interact({ notes: "Zebra first. Apple second." });
  assert.deepEqual(direct.output, { briefing: "", unavailable: "peer_authorization_denied" });
  assert.equal(specialist.observed.requests.length, 1);
  // A context minted for another agent does not work with this caller's token.
  fixture.addAgent("other", { ...CALLER, agentId: "fixture-other-caller", folder: "other-caller" });
  await createGrant({ ...(await setupTerms(options)), caller_agent_id: "fixture-other-caller" }, { ...options, actor: "user" });
  const foreign = await interact({ notes: "Zebra first. Apple second." }, interactionTaskContext("fixture-other-caller", options));
  assert.deepEqual(foreign.output, { briefing: "", unavailable: "peer_authorization_denied" });
  assert.equal(host.coordinator.listIntents({ kind: "peer-task" }).length, 1);
});
/** Grant terms for the fixture pair with the current pin. */
async function setupTerms(options) {
  const pin = (await listCapabilities(options)).rows[0].descriptor_revision;
  return {
    provider_agent_id: SPECIALIST.agentId, capability_id: "text.summarize-bullets", version_major: 1, pinned_descriptor_revision: pin,
    data_categories: ["user-supplied-text"], quota: { max_calls: 100, window_ms: 600000 }, deadline_ms: 60000,
    root_budget: { max_subtasks: 3, max_reserved_tokens: 30000 }, valid_for_ms: 30 * 86400000,
  };
}

test("the route serves only a direct child request and answers every failure with a typed error", async t => {
  const { fixture, options, peerRequest, call, delegation } = await setup(t);
  await fixture.startAgent("specialist");
  const { PRITHA_PEER_TOKEN: token } = peerStartEnvironment({ agentId: CALLER.agentId, port: PORT }, options);
  const refused = async (request, status, code, reason) => {
    const response = await servePeerHttpRequest(request, options);
    const body = await response.json();
    assert.deepEqual([response.status, body.ok, body.error.code, body.error.reason, Object.keys(body).sort(), response.headers.get("cache-control")], [status, false, code, reason, ["error", "ok"], "no-store"]);
  };
  const get = { operation: "get", task_ref: "f".repeat(64) };

  // Through a proxy, Tailscale serve or a browser page: refused before the token is even looked at.
  for (const headers of [
    { "x-forwarded-for": "100.64.0.7" }, { "X-Forwarded-Host": "pritha.example.ts.net" }, { "x-forwarded-proto": "https" }, { forwarded: "for=100.64.0.7" },
    { "x-real-ip": "100.64.0.7" }, { via: "1.1 proxy" }, { "tailscale-user-login": "user@example.com" }, { "Tailscale-User-Name": "User" },
    { origin: "http://127.0.0.1:3420" }, { host: "pritha.example.ts.net" }, { host: "evil.example:3420" },
  ]) await refused(peerRequest(token, get, { headers }), 403, "peer_authorization_denied", "proxied_request");
  for (const url of ["http://pritha.example.ts.net/api/agent-communication", "http://192.168.1.20:3420/api/agent-communication"]) await refused(peerRequest(token, get, { url }), 403, "peer_authorization_denied", "proxied_request");
  // A forwarder adds the address it forwards for, wherever a loopback address stands in the list, and
  // names the host and the scheme it was asked for.
  for (const headers of [
    { "x-forwarded-for": "127.0.0.1, 100.64.0.7" }, { "x-forwarded-for": "100.64.0.7, 127.0.0.1" }, { "x-forwarded-for": "" }, { "x-forwarded-for": "127.0.0.2" }, { "x-forwarded-for": "localhost" },
    { "x-forwarded-for": "127.0.0.1", "x-forwarded-host": "pritha.example.ts.net" }, { "x-forwarded-for": "127.0.0.1", "x-forwarded-proto": "https" }, { "x-forwarded-host": "" }, { "x-forwarded-proto": "" },
    { "x-forwarded-for": "127.0.0.1", "x-forwarded-host": "127.0.0.1:3420", "x-forwarded-proto": "http", "x-real-ip": "127.0.0.1" },
  ]) await refused(peerRequest(token, get, { headers }), 403, "peer_authorization_denied", "proxied_request");
  // The web server itself notes on every request where it came from. For a child on loopback the note
  // says so, and the request is a direct one: it reaches the task lookup.
  for (const address of ["127.0.0.1", "::1", "::ffff:127.0.0.1", "127.0.0.1, ::1"]) {
    for (const host of ["127.0.0.1:3420", "localhost:3420", "[::1]:3420"]) {
      const headers = { host, "x-forwarded-for": address, "x-forwarded-host": host, "x-forwarded-port": "3420", "x-forwarded-proto": "http" };
      await refused(peerRequest(token, get, { headers }), 403, "peer_authorization_denied", "task_not_found");
    }
  }
  // The port names no party and is not judged.
  await refused(peerRequest(token, get, { headers: { "x-forwarded-port": "443" } }), 403, "peer_authorization_denied", "task_not_found");
  // A loopback name in any of its forms is a direct request.
  for (const [url, headers] of [["http://localhost:3420/api/agent-communication", {}], ["http://[::1]:3420/api/agent-communication", {}], [URL_, { host: "127.0.0.1:3420" }], [URL_, { host: "localhost:3420" }]]) {
    await refused(peerRequest(token, get, { url, headers }), 403, "peer_authorization_denied", "task_not_found");
  }

  await refused(peerRequest(token, null, { method: "GET" }), 405, "peer_input_invalid", "method");
  await refused(peerRequest(null, get), 401, "peer_authorization_denied", "token_invalid");
  await refused(new Request(URL_, { method: "POST", headers: { authorization: "Basic abc" }, body: "{}" }), 401, "peer_authorization_denied", "token_invalid");
  await refused(new Request(URL_, { method: "POST", headers: { authorization: `Bearer ${token.toUpperCase()}` }, body: "{}" }), 401, "peer_authorization_denied", "token_invalid");
  await refused(peerRequest(token, JSON.stringify({ ...get, pad: "x".repeat(41000) })), 413, "peer_input_invalid", "request_too_large");
  await refused(peerRequest(token, "{not json"), 400, "peer_input_invalid", "request_not_json");
  await refused(peerRequest(token, { operation: "shell" }), 400, "peer_input_invalid", "operation_unknown");
  await refused(peerRequest(token, delegation()), 403, "peer_authorization_denied", "context_missing");

  // An unknown token never creates the communicator of an instance.
  const fresh = communicationFixture(t);
  const unknown = await servePeerHttpRequest(peerRequest("0".repeat(64), get), fresh.options);
  assert.deepEqual([unknown.status, (await unknown.json()).error.reason, hosts().has(fresh.stateRoot)], [401, "token_invalid", false]);

  // The happy path over the route, then the two host-wide refusals.
  const context = interactionTaskContext(CALLER.agentId, options);
  const admitted = await call(token, delegation(), { context });
  assert.deepEqual([admitted.status, admitted.body.ok, admitted.body.receipt.state, admitted.headers.get("cache-control")], [200, true, "admitted", "no-store"]);
  const host = communicationHost(options);
  await host.communicator.idle();
  const result = await call(token, { operation: "get", task_ref: admitted.body.receipt.task_ref });
  assert.deepEqual([result.status, result.body.result.state, result.body.result.result], [200, "completed", { bullets: ["Alpha beta."] }]);
  const discovered = await call(token, { operation: "discover", query: { capability_id: "text.summarize-bullets", version_major: 1 } });
  assert.deepEqual([discovered.status, discovered.body.candidates.length, JSON.stringify(discovered.body).includes(fixture.parent)], [200, 1, false]);

  host.coordinator.setAdmission(false);
  await refused(peerRequest(token, delegation(), { context: interactionTaskContext(CALLER.agentId, options) }), 503, "peer_unavailable", "host_draining");
  host.coordinator.setAdmission(true);
  const live = interactionTaskContext(CALLER.agentId, options);
  setHostSwitch(false, options);
  await refused(peerRequest(token, delegation(), { context: live }), 503, "peer_unavailable", "disabled");
  // Existing tasks stay readable while delegation is off.
  assert.equal((await call(token, { operation: "get", task_ref: admitted.body.receipt.task_ref })).body.result.state, "completed");
  // After Stop the token is refused.
  revokePeerAccess(CALLER.agentId, options);
  await refused(peerRequest(token, get), 401, "peer_authorization_denied", "token_revoked");
});

test("usage counts as known only when the broker totals can belong to the delegation alone", t => {
  const state = { usage: { createdAt: "c1", requests: 4, tokens: 1000, unknown: 0, active: false }, counter: { active: 0, started: 0 } };
  const meter = brokerUsageMeter({ readUsage: () => (state.usage ? { ...state.usage } : null), interactions: () => state.counter });
  const measure = change => {
    state.usage = { createdAt: "c1", requests: 4, tokens: 1000, unknown: 0, active: false }; state.counter = { active: 0, started: 0 };
    const handle = meter.begin("agent-provider");
    change(state);
    return handle === null ? null : meter.end(handle);
  };
  assert.deepEqual(measure(s => { s.usage.tokens = 1412; s.usage.requests = 5; }), { tokens: 412, known: true });
  assert.deepEqual(measure(() => {}), { tokens: 0, known: true }, "a measured zero is known");
  const unknown = { tokens: 0, known: false };
  assert.deepEqual(measure(s => { s.usage.tokens = 1412; s.usage.unknown = 1; }), unknown, "the broker could not measure a request");
  assert.deepEqual(measure(s => { s.usage.createdAt = "c2"; s.usage.tokens = 50; }), unknown, "the connection was reissued");
  assert.deepEqual(measure(s => { s.usage.createdAt = "c2"; s.usage.tokens = 1500; }), unknown, "a reissued connection with higher totals is still another connection");
  assert.deepEqual(measure(s => { s.usage.tokens = 900; }), unknown, "totals went backwards");
  assert.deepEqual(measure(s => { s.usage.tokens = 1412; s.usage.active = true; }), unknown, "a model request is still in flight");
  assert.deepEqual(measure(s => { s.usage.tokens = 1412; s.counter.started = 1; }), unknown, "a host-proxied request to the same agent overlapped");
  assert.deepEqual(measure(s => { s.usage.tokens = 1412; s.counter.active = 1; s.counter.started = 0; }), unknown, "a host-proxied request is still running");
  assert.deepEqual(measure(s => { s.usage = null; }), unknown, "the connection is gone");
  // Not measurable from the start.
  for (const before of [s => { s.usage = null; }, s => { s.usage.active = true; }, s => { s.counter.active = 1; }]) {
    state.usage = { createdAt: "c1", requests: 4, tokens: 1000, unknown: 0, active: false }; state.counter = { active: 0, started: 0 };
    before(state);
    assert.equal(meter.begin("agent-provider"), null);
  }

  // The interaction counter the host keeps per agent.
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pritha-usage-")));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const root = path.join(parent, "root"), stateRoot = path.join(parent, "state");
  for (const directory of [root, stateRoot]) fs.mkdirSync(directory);
  const real = brokerUsageMeter({
    readUsage: () => ({ createdAt: "c1", requests: 0, tokens: 10, unknown: 0, active: false }),
    interactions: agentId => globalThis.__prithaCommunicationInteractions?.get(`${stateRoot}\n${agentId}`) || { active: 0, started: 0 },
  });
  const quiet = real.begin("agent-a");
  assert.deepEqual(real.end(quiet), { tokens: 0, known: true });
  const overlapped = real.begin("agent-a");
  const ended = trackInteraction("agent-a", { root, stateRoot });
  assert.deepEqual(real.end(overlapped), unknown, "while the other request runs");
  ended(); ended();
  assert.deepEqual(real.end(overlapped), unknown, "and after it ended");
  assert.deepEqual(real.end(real.begin("agent-a")), { tokens: 0, known: true });
  assert.equal(typeof trackInteraction(null, { root, stateRoot }), "function");

  // The broker's own totals, read without changing its file.
  const agentId = `agent-${"a".repeat(24)}`;
  const file = path.join(stateRoot, "private", "child-model", `${agentId}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const record = { version: 1, agentId, tokenHash: "h".repeat(64), createdAt: "2026-11-30T10:00:00.000Z", requests: { r1: { state: "completed" } }, usage: { requests: 3, tokens: 777, unknown: 1 } };
  const write = value => fs.writeFileSync(file, JSON.stringify(value));
  write(record);
  const before = fs.readFileSync(file, "utf8");
  assert.deepEqual(readChildModelUsage({ root, stateRoot, agentId }), { createdAt: record.createdAt, requests: 3, tokens: 777, unknown: 1, active: false });
  assert.equal(fs.readFileSync(file, "utf8"), before);
  write({ ...record, requests: { r1: { state: "started" } } });
  assert.equal(readChildModelUsage({ root, stateRoot, agentId }).active, true);
  for (const broken of [{ ...record, revokedAt: "2026-11-30T11:00:00.000Z" }, { ...record, usage: { requests: 3, tokens: -1, unknown: 0 } }, { ...record, usage: undefined }, { ...record, createdAt: 5 }]) {
    write(broken);
    assert.equal(readChildModelUsage({ root, stateRoot, agentId }), null);
  }
  fs.writeFileSync(file, "{broken");
  assert.equal(readChildModelUsage({ root, stateRoot, agentId }), null);
  assert.equal(readChildModelUsage({ root, stateRoot, agentId: `agent-${"b".repeat(24)}` }), null);
  assert.equal(readChildModelUsage({ root, stateRoot, agentId: "fixture-bullet-summarizer" }), null);
});

test("the Control Center wires the route, Start, Stop and the interaction to the host module", async t => {
  // The route file is a pass-through: transpile it and give it the real handler.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pritha-peer-route-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const source = fs.readFileSync("interfaces/control-center/src/app/api/agent-communication/route.ts", "utf8");
  assert.match(source, /import \{runPeerRequest\} from '@\/lib\/control-center\/server';/);
  const stub = path.join(tmp, "server.mjs");
  fs.writeFileSync(stub, "export const seen=[];export async function runPeerRequest(request){seen.push(request);return Response.json({ok:true},{status:299});}\n");
  const output = ts.transpileModule(source.replace("'@/lib/control-center/server'", JSON.stringify(pathToFileURL(stub).href)), { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022, isolatedModules: true } }).outputText;
  fs.writeFileSync(path.join(tmp, "route.mjs"), output);
  const route = await import(pathToFileURL(path.join(tmp, "route.mjs")).href);
  const request = new Request(URL_, { method: "POST", body: "{}" });
  assert.deepEqual([Object.keys(route).sort(), (await route.POST(request)).status, (await import(pathToFileURL(stub).href)).seen[0] === request], [["POST", "dynamic"], 299, true]);
  assert.equal(route.dynamic, "force-dynamic");

  // What the route pulls into the server process: the communication modules and
  // light libraries only. The factory's verification code (the synchronous
  // readiness reader, Trials, scaffolding) must stay out of the server bundle.
  const closure = new Set();
  (function walk(file) {
    if (closure.has(file)) return;
    closure.add(file);
    for (const match of fs.readFileSync(file, "utf8").matchAll(/(?:import|export)[^'"]*?from\s*['"](\.{1,2}\/[^'"]+)['"]|import\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) {
      const target = path.resolve(path.dirname(file), match[1] || match[2]);
      if (fs.existsSync(target)) walk(target);
    }
  })(path.resolve("scripts/agent-communication/host.mjs"));
  const loaded = [...closure].map(file => path.relative(process.cwd(), file));
  for (const forbidden of ["scripts/agents-mother/result-readiness.mjs", "scripts/agents-mother/trial-runner.mjs", "scripts/agents-mother/delivery-loop.mjs", "scripts/agents-mother/index.mjs", "scripts/agent-communication/cli.mjs"]) assert.equal(loaded.includes(forbidden), false, forbidden);
  assert.equal(loaded.some(file => file.startsWith("scripts/agents-mother/scaffold/")), false);
  assert.ok(loaded.includes("scripts/agents-mother/result-readiness-async.mjs"));
  for (const file of loaded.filter(name => name.startsWith("scripts/agent-communication/"))) assert.equal(/import\.meta\./.test(fs.readFileSync(file, "utf8")), false, `${file} must not depend on its own location`);

  // Start and Stop are executed in tests/control-center-action-status.test.mjs. The rest of
  // server.ts is too large to load here; these lines are the contract of its remaining wiring.
  const server = fs.readFileSync("interfaces/control-center/src/lib/control-center/server.ts", "utf8");
  const has = fragment => assert.ok(server.includes(fragment), fragment);
  has("return servePeerHttpRequest(request,{root:resolvePrithaRoot()});");
  // An interaction without a context has no extra field. The executor tests check redaction on actual output.
  has("const taskContext=interactionTaskContext(context.authoredId,{root:context.root});");
  has("input,signal,...(taskContext?{taskContext}:{})});}");
});

test("without a readiness reader nothing is verified; the server's reader runs outside the process and never invents a verification", async t => {
  const fixture = communicationFixture(t);
  enrollCapability(readFixtureDocuments().descriptor.portable, fixture.options);
  // The directory itself has no reader: a host that passes none gets `unverified`, never `verified`.
  const bare = (await listCapabilities(fixture.options)).rows[0];
  assert.deepEqual([bare.declared, bare.evidence], [true, { status: "unverified", reason: "readiness-reader-missing" }]);
  // The Control Center host supplies its own asynchronous reader. The fixture
  // agent has no verified run, so the real reader reports it as not verified.
  t.after(() => closeCommunicationHost(fixture.options));
  const host = communicationHost(fixture.options);
  const readiness = await host.ctx.readiness({ agentId: SPECIALIST.agentId }, host.ctx);
  assert.equal(readiness.schema, "pritha-result-readiness-v1");
  assert.notEqual(readiness.verification.status, "verified");
  assert.notEqual((await listCapabilities(host.ctx)).rows[0].evidence.status, "verified");

  // The reader is asked about the authored agent of the selected instance, nothing else.
  const other = communicationFixture(t);
  enrollCapability(readFixtureDocuments().descriptor.portable, other.options);
  const asked = [];
  const spied = { ...other.options, readResultReadiness: async (target, input) => { asked.push([target, input]); return verified(); } };
  t.after(() => closeCommunicationHost(spied));
  assert.equal((await listCapabilities(communicationHost(spied).ctx)).rows[0].evidence.status, "verified");
  assert.deepEqual(asked, [[SPECIALIST.agentId, { root: other.root, codeRoot: other.root, stateRoot: other.stateRoot, agentParent: other.agentParent }]]);
});
