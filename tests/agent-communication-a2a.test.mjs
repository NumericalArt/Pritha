import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import ts from "../interfaces/control-center/node_modules/typescript/lib/typescript.js";
import { AgentCard, CancelTaskRequest, GetTaskRequest, SendMessageRequest, Task, TaskState } from "../interfaces/control-center/node_modules/@a2a-js/sdk/dist/index.js";
import { ClientFactory, DefaultAgentCardResolver, JsonRpcTransportFactory, ServiceParameters, withA2AExtensions } from "../interfaces/control-center/node_modules/@a2a-js/sdk/dist/client/index.js";
import * as sdkServer from "../interfaces/control-center/node_modules/@a2a-js/sdk/dist/server/index.js";
import { PeerError, peerErrorDocument } from "../scripts/agent-communication/contracts.mjs";
import { enrollCapability, listCapabilities } from "../scripts/agent-communication/directory.mjs";
import { CONTEXT_HEADER, TASK_KIND, createGrant, issuePeerToken, revokeGrant, setHostSwitch, verifyTaskContext } from "../scripts/agent-communication/policy.mjs";
import {
  A2A_ROUTE, PEER_ROUTE, closeCommunicationHost, communicationHost, interactionTaskContext, peerStartEnvironment, serveA2aHttpRequest, servePeerHttpRequest,
} from "../scripts/agent-communication/host.mjs";
import {
  A2A_PROTOCOL, A2A_PROTOCOL_BINDING, A2A_PROTOCOL_VERSION, DELEGATION_EXTENSION as EXT, PEER_REFUSED_CODE, a2aTask, agentCard, delegationFromMessage,
} from "../scripts/agent-communication/adapters/a2a.mjs";
import { CALLER, SPECIALIST, communicationFixture, communicationLines, readFixtureDocuments } from "./helpers/agent-communication-fixture.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 3420;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const routeUrl = agentId => `${ORIGIN}${A2A_ROUTE}/${agentId}`;
const JSON_MEDIA = "application/json";
const ERROR_INFO = "type.googleapis.com/google.rpc.ErrorInfo";
const CAPABILITY = "text.summarize-bullets";
const verified = () => ({ verification: { status: "verified", head: "a".repeat(40) }, run: { updatedAt: "2026-11-16T08:00:00.000Z" } });
/** The fixture capability as a user enrolls it for A2A as well. */
const a2aPortable = (changes = {}) => ({ ...readFixtureDocuments().descriptor.portable, protocols: ["pritha-native-v1", A2A_PROTOCOL], ...changes });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(condition, label) {
  for (let attempt = 0; attempt < 400; attempt++) { if (await condition()) return; await sleep(10); }
  assert.fail(`timed out: ${label}`);
}
const a2aInfo = (reason, metadata) => ({ "@type": ERROR_INFO, reason, domain: "a2a-protocol.org", ...(metadata ? { metadata } : {}) });
const peerInfo = (code, reason) => {
  const document = peerErrorDocument({ code, reason });
  return { "@type": ERROR_INFO, reason: code.toUpperCase(), domain: EXT, metadata: { code, retryable: String(document.retryable), ...(reason ? { reason } : {}) } };
};
const invalidParams = reason => ({ code: -32602, message: "Invalid parameters", data: [a2aInfo("INVALID_PARAMS", { reason })] });
const peerRefusal = (code, reason) => ({ code: code === "peer_input_invalid" ? -32602 : PEER_REFUSED_CODE, message: code === "peer_input_invalid" ? "Invalid parameters" : "The peer request could not complete.", data: [peerInfo(code, reason)] });

async function setup(t, { portable = a2aPortable(), enable = true, reported = true } = {}) {
  const fixture = communicationFixture(t);
  /** What the host reported as an internal error: nothing, unless a test provokes one. */
  const internal = [];
  /** Set `failing` to make the reporter itself throw. */
  const reporter = { failing: false };
  const options = { ...fixture.options, readiness: verified, ...(reported ? { onInternalError: error => { internal.push(error?.code || error?.message); if (reporter.failing) throw new Error("reporter failed"); } } : {}) };
  t.after(() => closeCommunicationHost(options));
  enrollCapability(portable, options);
  const pin = (await listCapabilities(options)).rows[0].descriptor_revision;
  const terms = (changes = {}) => ({
    caller_agent_id: CALLER.agentId, provider_agent_id: SPECIALIST.agentId, capability_id: CAPABILITY, version_major: 1,
    pinned_descriptor_revision: pin, data_categories: ["user-supplied-text"], quota: { max_calls: 100, window_ms: 600000 },
    deadline_ms: 60000, root_budget: { max_subtasks: 8, max_reserved_tokens: 80000 }, valid_for_ms: 30 * 86400000, ...changes,
  });
  const grant = await createGrant(terms(), { ...options, actor: "user" });
  if (enable) setHostSwitch(true, { ...options, actor: "user" });
  const token = issuePeerToken({ agent_id: CALLER.agentId }, options);
  const context = () => interactionTaskContext(CALLER.agentId, options);
  const host = () => communicationHost(options);
  const tasks = () => host().coordinator.listIntents({ kind: TASK_KIND, limit: 1000 });

  /** A request as a child process sends it to the route. A header set to null is left out. */
  const raw = async ({ agent = SPECIALIST.agentId, method = "POST", body, token: bearer = token, context: header, headers = {}, url } = {}) => {
    const all = {
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
      ...(method === "POST" ? { "content-type": JSON_MEDIA, "a2a-version": A2A_PROTOCOL_VERSION, "a2a-extensions": EXT } : {}),
      ...(header ? { [CONTEXT_HEADER]: header } : {}), ...headers,
    };
    for (const [name, value] of Object.entries(all)) if (value === null) delete all[name];
    const response = await serveA2aHttpRequest(new Request(url ?? routeUrl(agent), {
      method, headers: all, ...(method === "POST" ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
    }), { ...options, agent });
    return { status: response.status, headers: response.headers, body: await response.json(), text: JSON.stringify(response.headers) };
  };
  let rpcId = 0;
  /** One JSON-RPC call; the answer's body. */
  const rpc = async (method, params, extra = {}) => {
    const id = ++rpcId;
    const answer = await raw({ body: { jsonrpc: "2.0", id, method, params }, ...extra });
    assert.equal(answer.status, 200, "a JSON-RPC answer is a 200");
    assert.deepEqual([answer.body.jsonrpc, answer.body.id], ["2.0", id]);
    return answer.body;
  };
  let counter = 0;
  /** A delegation message in wire JSON. */
  const message = ({ data = { text: "Alpha beta. Gamma delta.", bullets: 1 }, profile = {}, part = {}, ...changes } = {}) => ({
    messageId: `a2a-message-${++counter}`, role: "ROLE_USER",
    parts: [{ data, mediaType: JSON_MEDIA, metadata: { [EXT]: { data_category: "user-supplied-text" } }, ...part }],
    metadata: { [EXT]: { capability_id: CAPABILITY, capability_version: "1.0.0", goal: "Summarize the notes.", ...profile } },
    extensions: [EXT], ...changes,
  });
  /** SendMessage with a fresh task context unless one is given. */
  const send = (changes = {}, { configuration, ...extra } = {}) => rpc("SendMessage", { message: message(changes), ...(configuration ? { configuration } : {}) }, { context: context(), ...extra });

  /** The SDK's client, with this test's handler in place of the network. */
  const sdkFetch = (input, init = {}) => serveA2aHttpRequest(new Request(input, { ...init, headers: { ...init.headers, authorization: `Bearer ${token}` } }),
    { ...options, agent: new URL(String(input)).pathname.split("/").pop() });
  const sdkClient = (agentId = SPECIALIST.agentId, clientConfig = {}, fetchImpl = sdkFetch) => new ClientFactory({
    transports: [new JsonRpcTransportFactory({ fetchImpl })], cardResolver: new DefaultAgentCardResolver({ fetchImpl }), clientConfig,
  }).createFromUrl(routeUrl(agentId), "");
  const sdkCall = header => ({ serviceParameters: ServiceParameters.create(withA2AExtensions(EXT), parameters => { parameters[CONTEXT_HEADER] = header; }) });
  const sdkSend = (client, changes = {}, header = context()) => client.sendMessage(SendMessageRequest.fromJSON({ message: message(changes) }), sdkCall(header));

  return { fixture, options, internal, reporter, pin, terms, grant, token, context, host, tasks, raw, rpc, message, send, sdkFetch, sdkClient, sdkCall, sdkSend };
}

/** What `describe` shows, without the moment of the observation. */
const settledDescriptor = descriptor => ({ ...descriptor, availability: { ...descriptor.availability, observed_at: "" } });

test("a provider's Agent Card is private, complete and readable by the SDK", async t => {
  const { fixture, options, token, pin, grant, terms, raw, sdkClient, host } = await setup(t);
  const card = await raw({ method: "GET" });
  assert.deepEqual([card.status, card.headers.get("cache-control")], [200, "no-store"]);
  const described = await host().communicator.describe({ token, query: { agent_id: SPECIALIST.agentId, capability_id: CAPABILITY, version_major: 1 } });
  const { portable } = described.descriptor;
  const shown = structuredClone(card.body);
  shown.capabilities.extensions[0].params.descriptor = settledDescriptor(shown.capabilities.extensions[0].params.descriptor);
  assert.deepEqual(shown, {
    name: SPECIALIST.agentId,
    description: portable.summary,
    version: "1.0.0",
    supportedInterfaces: [{ url: routeUrl(SPECIALIST.agentId), protocolBinding: "JSONRPC", protocolVersion: "1.0" }],
    capabilities: {
      streaming: false, pushNotifications: false,
      extensions: [{ uri: EXT, description: shown.capabilities.extensions[0].description, required: true, params: { task_context_header: "x-pritha-task-context", pinned: true, descriptor: settledDescriptor(described.descriptor) } }],
    },
    securitySchemes: { peerToken: { httpAuthSecurityScheme: { scheme: "Bearer", description: "The peer token the host gives a caller agent at Start." } } },
    securityRequirements: [{ schemes: { peerToken: {} } }],
    defaultInputModes: [JSON_MEDIA], defaultOutputModes: [JSON_MEDIA],
    skills: [{ id: CAPABILITY, name: CAPABILITY, description: portable.summary, tags: ["text", "summarize-bullets"], examples: [JSON.stringify(portable.example.input)], inputModes: [JSON_MEDIA], outputModes: [JSON_MEDIA] }],
  });
  assert.deepEqual([A2A_PROTOCOL, A2A_PROTOCOL_BINDING, A2A_PROTOCOL_VERSION, EXT, A2A_ROUTE, PEER_REFUSED_CODE], ["a2a-jsonrpc-1.0", "JSONRPC", "1.0", "urn:pritha:a2a:ext:delegation:v1", "/api/a2a", -32000]);
  assert.match(shown.capabilities.extensions[0].description, /bearer token and the task-context header, never from a message/);
  assert.equal(described.descriptor.descriptor_revision, pin);
  assert.equal(Object.hasOwn(shown.capabilities.extensions[0].params.descriptor, "binding_ref"), false, "the binding reference stays on the host");
  // The card is in the SDK's own canonical JSON: its codec reads every field and writes the same document.
  assert.deepEqual(AgentCard.toJSON(AgentCard.fromJSON(card.body)), card.body);
  assert.deepEqual(agentCard(described.descriptor, { url: "http://127.0.0.1:1/x", pinned: false }).capabilities.extensions[0].params.pinned, false);
  // The interface is this route as it was asked for, on any loopback name, without a query.
  const byName = await raw({ method: "GET", url: `http://localhost:${PORT}${A2A_ROUTE}/${SPECIALIST.agentId}?x=1#y` });
  assert.deepEqual(byName.body.supportedInterfaces, [{ url: `http://localhost:${PORT}${A2A_ROUTE}/${SPECIALIST.agentId}`, protocolBinding: "JSONRPC", protocolVersion: "1.0" }]);
  // The web server may name itself differently than the caller did: the card keeps the caller's name.
  const asCalled = await raw({ method: "GET", url: `http://localhost:${PORT}${A2A_ROUTE}/${SPECIALIST.agentId}`, headers: { host: "127.0.0.1:4100" } });
  assert.equal(asCalled.body.supportedInterfaces[0].url, `http://127.0.0.1:4100${A2A_ROUTE}/${SPECIALIST.agentId}`);
  for (const host of ["127.0.0.1:4100/elsewhere", "user@127.0.0.1:4100", "127.0.0.1:4100?x=1"]) {
    assert.equal((await raw({ method: "GET", headers: { host } })).body.supportedInterfaces[0].url, `http://127.0.0.1:4100${A2A_ROUTE}/${SPECIALIST.agentId}`, host);
  }
  const secure = await raw({ method: "GET", url: `https://127.0.0.1:${PORT}${A2A_ROUTE}/${SPECIALIST.agentId}` });
  assert.equal(secure.body.supportedInterfaces[0].url, `https://127.0.0.1:${PORT}${A2A_ROUTE}/${SPECIALIST.agentId}`, "the scheme is the request's");

  // The SDK resolves it and picks the JSON-RPC interface at version 1.0.
  const client = await sdkClient();
  assert.equal(client.protocolVersion, "1.0");
  assert.deepEqual([client.transport.protocolName, (await client.getAgentCard()).skills[0].id], ["JSONRPC", CAPABILITY]);

  // Without a token there is no card, and the answer names the scheme.
  const refused = (answer, status, reason, code = "peer_authorization_denied") => {
    assert.equal(answer.status, status);
    assert.deepEqual(answer.body, { ok: false, error: peerErrorDocument({ code, reason }) });
    assert.equal(answer.headers.get("cache-control"), "no-store");
    assert.equal(answer.headers.get("www-authenticate"), status === 401 ? "Bearer" : null);
  };
  refused(await raw({ method: "GET", token: null }), 401, "token_invalid");
  refused(await raw({ method: "POST", token: null, body: {} }), 401, "token_invalid");
  refused(await raw({ method: "GET", token: "f".repeat(64) }), 401, "token_invalid");
  refused(await raw({ method: "GET", headers: { authorization: `Basic ${token}` } }), 401, "token_invalid");
  // Not a child on loopback: a proxy, Tailscale serve, a browser page or another host.
  for (const headers of [{ "x-forwarded-for": "10.0.0.1" }, { forwarded: "for=10.0.0.1" }, { origin: ORIGIN }, { "tailscale-user-login": "user@example.com" }, { host: "pritha.example:3420" }]) {
    refused(await raw({ method: "GET", headers }), 403, "proxied_request");
    refused(await raw({ method: "POST", headers, body: {} }), 403, "proxied_request");
  }
  refused(await raw({ method: "GET", url: `http://pritha.example:${PORT}${A2A_ROUTE}/${SPECIALIST.agentId}` }), 403, "proxied_request");
  // The web server's own note on a request from loopback does not make it a forwarded one.
  const served = { host: `127.0.0.1:${PORT}`, "x-forwarded-for": "::ffff:127.0.0.1", "x-forwarded-host": `127.0.0.1:${PORT}`, "x-forwarded-port": String(PORT), "x-forwarded-proto": "http" };
  assert.deepEqual([(await raw({ method: "GET", headers: served })).status, (await raw({ headers: served, body: { jsonrpc: "2.0", id: 1, method: "GetTask", params: { id: "x" } } })).body.error.code], [200, -32001]);
  refused(await raw({ method: "GET", headers: { ...served, "x-forwarded-for": "127.0.0.1, 100.64.0.7" } }), 403, "proxied_request");
  for (const method of ["PUT", "DELETE", "PATCH"]) refused(await raw({ method }), 405, "method", "peer_input_invalid");
  refused(await raw({ body: "x".repeat(40961) }), 413, "request_too_large", "peer_input_invalid");

  // An agent the user never granted to the caller, an agent that is not enrolled and one that does
  // not exist are the same answer, for the card and for a request.
  fixture.addAgent("stranger", { ...CALLER, agentId: "fixture-stranger", folder: "stranger" });
  const stranger = issuePeerToken({ agent_id: "fixture-stranger" }, options);
  const hidden = [
    await raw({ method: "GET", token: stranger }), await raw({ method: "POST", token: stranger, body: { jsonrpc: "2.0", id: 1, method: "GetTask", params: { id: "x" } } }),
    await raw({ method: "GET", agent: CALLER.agentId }), await raw({ method: "GET", agent: "fixture-missing" }), await raw({ method: "GET", agent: "../x" }),
    await raw({ method: "POST", agent: "fixture-missing", body: { jsonrpc: "2.0", id: 1, method: "GetTask", params: { id: "x" } } }),
  ];
  for (const answer of hidden) refused(answer, 404, undefined, "peer_no_match");

  // The provider changed after the grant was reviewed: the card shows the new declaration and says that
  // the grant no longer pins it. A new major version is not what the grant is for.
  const replacing = { ...options, replace: true };
  enrollCapability(a2aPortable({ summary: "Summarizes text, with a changed declaration.", capability_version: "1.4.2" }), replacing);
  const changed = (await raw({ method: "GET" })).body;
  assert.deepEqual([changed.description, changed.skills[0].description, changed.version, changed.capabilities.extensions[0].params.pinned], ["Summarizes text, with a changed declaration.", "Summarizes text, with a changed declaration.", "1.4.2", false]);
  assert.notEqual(changed.capabilities.extensions[0].params.descriptor.descriptor_revision, pin);
  enrollCapability(a2aPortable({ capability_version: "2.1.0" }), replacing);
  refused(await raw({ method: "GET" }), 409, undefined, "peer_version_mismatch");
  // Granted for the new major, the card is that version's.
  const secondPin = (await listCapabilities(options)).rows[0].descriptor_revision;
  const second = await createGrant(terms({ version_major: 2, pinned_descriptor_revision: secondPin }), { ...options, actor: "user" });
  const major2 = (await raw({ method: "GET" })).body;
  assert.deepEqual([major2.version, major2.capabilities.extensions[0].params.pinned], ["2.1.0", true]);
  revokeGrant(second.grant_id, options);
  enrollCapability(a2aPortable(), replacing);
  assert.equal((await raw({ method: "GET" })).body.capabilities.extensions[0].params.pinned, true);

  // A grant that has ended: no card, as `describe` shows nothing.
  revokeGrant(grant.grant_id, options);
  refused(await raw({ method: "GET" }), 404, undefined, "peer_no_match");
});

test("a provider that is not enrolled for A2A has no route, and an instance without communication is untouched", async t => {
  // The fixture capability as S3 enrolls it: the native protocol only.
  const { raw, rpc, token, context, options } = await setup(t, { portable: readFixtureDocuments().descriptor.portable });
  const missing = { ok: false, error: peerErrorDocument("peer_no_match") };
  assert.deepEqual([(await raw({ method: "GET" })).status, (await raw({ method: "GET" })).body], [404, missing]);
  const sent = await raw({ body: { jsonrpc: "2.0", id: 1, method: "SendMessage", params: {} }, context: context() });
  assert.deepEqual([sent.status, sent.body], [404, missing]);
  await assert.rejects(rpc("GetTask", { id: "x" }));
  // The same caller still delegates natively.
  const native = await servePeerHttpRequest(new Request(`${ORIGIN}${PEER_ROUTE}`, {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": JSON_MEDIA },
    body: JSON.stringify({ operation: "describe", query: { agent_id: SPECIALIST.agentId, capability_id: CAPABILITY, version_major: 1 } }),
  }), options);
  assert.equal(native.status, 200);

  // Nothing was ever set up: both methods refuse, and no state appears.
  const untouched = communicationFixture(t);
  for (const [method, bearer] of [["GET", null], ["POST", null], ["GET", "a".repeat(64)], ["POST", "a".repeat(64)]]) {
    const response = await serveA2aHttpRequest(new Request(routeUrl(SPECIALIST.agentId), {
      method, headers: bearer ? { authorization: `Bearer ${bearer}` } : {}, ...(method === "POST" ? { body: "{}" } : {}),
    }), { ...untouched.options, agent: SPECIALIST.agentId });
    assert.equal(response.status, 401);
  }
  assert.deepEqual(fs.readdirSync(untouched.stateRoot), ["agents"], "no private state and no execution database were created");
  assert.equal((globalThis.__prithaCommunicationHosts || new Map()).has(untouched.stateRoot), false, "no communicator was created");
});

test("the SDK client delegates, reads and repeats a task that the coordinator owns", async t => {
  const { fixture, options, token, context, host, tasks, raw, message, sdkClient, sdkCall, sdkSend } = await setup(t);
  const specialist = await fixture.startAgent("specialist");
  const client = await sdkClient();
  const header = context();
  const wire = message({ data: { text: "Alpha beta. Gamma delta. Epsilon zeta.", bullets: 2 }, profile: { constraints: ["Keep the original wording."], non_goals: ["Do not translate."], deadline_ms: 30000 } });
  // Blocking is the client's default: the answer is the finished task.
  const sent = await client.sendMessage(SendMessageRequest.fromJSON({ message: wire }), sdkCall(header));
  assert.equal(sent.status.state, TaskState.TASK_STATE_COMPLETED);
  assert.deepEqual(sent.artifacts.map(artifact => [artifact.artifactId, artifact.parts.map(part => [part.content, part.mediaType]), artifact.extensions]),
    [["result", [[{ $case: "data", value: { bullets: ["Alpha beta.", "Gamma delta."] } }, JSON_MEDIA]], [EXT]]]);
  assert.deepEqual(specialist.observed.requests, [{ text: "Alpha beta. Gamma delta. Epsilon zeta.", bullets: 2 }]);

  // The task is the host's own record under the host's own names.
  const [stored] = tasks();
  const native = await host().communicator.get({ token, task_ref: sent.id });
  const { result, ...record } = native;
  assert.deepEqual([sent.id, sent.contextId], [stored.id, verifyTaskContext(header, CALLER.agentId, options).root_ref]);
  assert.deepEqual([stored.envelope.idempotency_key, stored.envelope.goal, stored.envelope.constraints, stored.envelope.non_goals, stored.envelope.deadline_ms, stored.provider_agent_id],
    [wire.messageId, "Summarize the notes.", ["Keep the original wording."], ["Do not translate."], 30000, SPECIALIST.agentId]);
  assert.deepEqual(result, { bullets: ["Alpha beta.", "Gamma delta."] });
  assert.deepEqual(sent.metadata, { [EXT]: record });
  assert.deepEqual(sent.artifacts[0].metadata, { [EXT]: { provenance: native.provenance, validation: { output_schema: "passed" }, usage: native.usage } });
  assert.deepEqual([sent.status.timestamp, sent.status.message, sent.history], [native.timing.finished_at, undefined, []]);

  // GetTask is the same task, and the SDK's codec writes back exactly what the host sent.
  assert.deepEqual(await client.getTask(GetTaskRequest.fromJSON({ id: sent.id })), sent);
  const got = await raw({ body: { jsonrpc: "2.0", id: "read-1", method: "GetTask", params: { id: sent.id, historyLength: 0 } } });
  assert.deepEqual([got.status, got.body.id, got.headers.get("a2a-extensions"), got.headers.get("cache-control")], [200, "read-1", null, "no-store"]);
  assert.deepEqual(Task.toJSON(Task.fromJSON(got.body.result)), got.body.result);
  assert.deepEqual(got.body.result, a2aTask(native, sent.contextId));

  // The same message again is the same task: nothing is sent twice.
  const again = await client.sendMessage(SendMessageRequest.fromJSON({ message: wire }), sdkCall(header));
  assert.deepEqual(again, sent);
  const repeated = await raw({ body: { jsonrpc: "2.0", id: 7, method: "SendMessage", params: { message: wire } }, context: header });
  assert.deepEqual([repeated.body.result.task.id, repeated.headers.get("a2a-extensions")], [sent.id, EXT]);
  assert.deepEqual([tasks().length, specialist.observed.requests.length], [1, 1]);
  // The same message ID with other content is refused, and the SDK hands the host's code to its caller.
  await assert.rejects(client.sendMessage(SendMessageRequest.fromJSON({ message: { ...wire, parts: [{ ...wire.parts[0], data: { text: "Other.", bullets: 1 } }] } }), sdkCall(header)), error => {
    assert.deepEqual([error.name, error.envelopeCode, error.data], ["JsonRpcTransportError", PEER_REFUSED_CODE, [peerInfo("peer_idempotency_conflict")]]);
    return true;
  });

  // The context of an earlier task may be named, and so may the revision the card showed.
  const next = await sdkSend(client, { contextId: sent.contextId, profile: { descriptor_revision: native.provenance.descriptor_revision } }, header);
  assert.deepEqual([next.status.state, next.contextId, next.id === sent.id], [TaskState.TASK_STATE_COMPLETED, sent.contextId, false]);
  assert.deepEqual([tasks().length, specialist.observed.requests.length], [2, 2]);
});

test("a blocking send waits for the task, a non-blocking one returns at once, and a cancellation is honest", async t => {
  const { fixture, token, host, rpc, send, sdkClient, sdkSend } = await setup(t);
  let release = null;
  const specialist = await fixture.startAgent("specialist", { respond: input => new Promise(resolve => { release = () => resolve(SPECIALIST.respond(input)); }) });
  const observed = count => until(() => specialist.observed.requests.length === count, `request ${count}`);

  // Non-blocking: the answer does not wait for the specialist.
  const polling = await sdkClient(SPECIALIST.agentId, { polling: true });
  const started = await sdkSend(polling);
  assert.ok([TaskState.TASK_STATE_SUBMITTED, TaskState.TASK_STATE_WORKING].includes(started.status.state));
  assert.deepEqual([started.artifacts, started.status.message], [[], undefined]);
  await observed(1);
  const working = await polling.getTask(GetTaskRequest.fromJSON({ id: started.id }));
  assert.deepEqual([working.status.state, working.status.timestamp, working.metadata[EXT].state], [TaskState.TASK_STATE_WORKING, working.metadata[EXT].timing.dispatched_at, "dispatching"]);

  // The cancellation is asked for, not done: the task is still working and says so.
  const canceling = await polling.cancelTask(CancelTaskRequest.fromJSON({ id: started.id }));
  assert.deepEqual([canceling.status.state, canceling.metadata[EXT].cancel_requested], [TaskState.TASK_STATE_WORKING, true]);
  assert.deepEqual([canceling.status.message.messageId, canceling.status.message.taskId, canceling.status.message.contextId, canceling.status.message.metadata, canceling.status.message.extensions],
    [`${started.id}:peer_cancellation_pending`, started.id, started.contextId, { [EXT]: { code: "peer_cancellation_pending" } }, [EXT]]);
  assert.deepEqual(canceling.status.message.parts.map(part => part.content), [{ $case: "data", value: peerErrorDocument("peer_cancellation_pending") }]);
  await host().communicator.idle();
  const canceled = await polling.getTask(GetTaskRequest.fromJSON({ id: started.id }));
  assert.deepEqual([canceled.status.state, canceled.status.message, canceled.artifacts, canceled.metadata[EXT].state], [TaskState.TASK_STATE_CANCELED, undefined, [], "canceled"]);
  // Canceling a canceled task again is the same task.
  assert.deepEqual(await polling.cancelTask(CancelTaskRequest.fromJSON({ id: started.id })), canceled);

  // Blocking: the same specialist holds its answer, and so does the host.
  const blocking = await sdkClient();
  let settled = false;
  const pending = sdkSend(blocking).finally(() => { settled = true; });
  await observed(2);
  await sleep(150);
  assert.equal(settled, false, "the answer waits for the task");
  release();
  const finished = await pending;
  assert.deepEqual([finished.status.state, finished.artifacts[0].parts[0].content.value], [TaskState.TASK_STATE_COMPLETED, { bullets: ["Alpha beta."] }]);
  // A finished task cannot be canceled, and the SDK names the error.
  await assert.rejects(blocking.cancelTask(CancelTaskRequest.fromJSON({ id: finished.id })), error => {
    assert.deepEqual([error.name, error.envelopeCode, error.data], ["TaskNotCancelableError", -32002, [a2aInfo("TASK_NOT_CANCELABLE")]]);
    return true;
  });
  assert.equal((await host().communicator.get({ token, task_ref: finished.id })).state, "completed", "the refused cancellation changed nothing");

  // `returnImmediately` on the wire; a task before its dispatch is canceled for good at once.
  const hold = new Promise(() => {});
  host().communicator.settled = () => assert.fail("a non-blocking send does not wait");
  const immediate = await send({}, { configuration: { returnImmediately: true } });
  delete host().communicator.settled;
  assert.ok(["TASK_STATE_SUBMITTED", "TASK_STATE_WORKING"].includes(immediate.result.task.status.state));
  await observed(3);
  const asked = await rpc("CancelTask", { id: immediate.result.task.id });
  assert.equal(asked.result.status.state, "TASK_STATE_WORKING");
  await Promise.race([host().communicator.idle(), hold]);
  assert.equal((await rpc("GetTask", { id: immediate.result.task.id })).result.status.state, "TASK_STATE_CANCELED");
});

test("a refusal before a task exists is a JSON-RPC error with the host's code, and nothing is created", async t => {
  const { fixture, options, pin, grant, context, tasks, rpc, send, message } = await setup(t);
  const specialist = await fixture.startAgent("specialist");
  const header = context();
  const root = verifyTaskContext(header, CALLER.agentId, options).root_ref;
  const refusals = [
    ["no task context", {}, { context: null }, peerRefusal("peer_authorization_denied", "context_missing")],
    ["a context that is not the host's", {}, { context: `ctx_${"a".repeat(20)}.${"b".repeat(64)}` }, peerRefusal("peer_authorization_denied", "context_invalid")],
    ["another context ID", { contextId: `root_${"x".repeat(24)}` }, {}, peerRefusal("peer_input_invalid", "invalid:context_id")],
    ["another descriptor revision", { profile: { descriptor_revision: `sha256:${"0".repeat(64)}` } }, {}, peerRefusal("peer_evidence_stale", "descriptor_changed")],
    ["a capability without a grant", { profile: { capability_id: "text.translate" } }, {}, peerRefusal("peer_authorization_denied", "no_grant")],
    ["another major version", { profile: { capability_version: "2.0.0" } }, {}, peerRefusal("peer_version_mismatch")],
    ["an input outside the schema", { data: { text: "", bullets: 1 } }, {}, peerRefusal("peer_input_invalid", "input_schema")],
    ["a data category outside the grant", { part: { metadata: { [EXT]: { data_category: "customer-records" } } } }, {}, peerRefusal("peer_authorization_denied", "data_category")],
    ["no goal", { profile: { goal: undefined } }, {}, peerRefusal("peer_input_invalid", "invalid:goal")],
    ["a message ID that is no key", { messageId: "short" }, {}, peerRefusal("peer_input_invalid", "invalid:idempotency_key")],
    ["a deadline outside the contract", { profile: { deadline_ms: 5 } }, {}, peerRefusal("peer_input_invalid", "invalid:deadline_ms")],
    // Identity, grant and budget cannot travel in a message.
    ["a caller in the profile", { profile: { caller_agent_id: SPECIALIST.agentId } }, {}, invalidParams("unknown_field")],
    ["a grant in the profile", { profile: { grant_id: grant.grant_id } }, {}, invalidParams("unknown_field")],
    ["a budget in the profile", { profile: { root_budget: { max_subtasks: 99, max_reserved_tokens: 9 } } }, {}, invalidParams("unknown_field")],
    ["a provider in the profile", { profile: { provider_agent_id: SPECIALIST.agentId } }, {}, invalidParams("unknown_field")],
    ["a major version in the profile", { profile: { version_major: 1 } }, {}, invalidParams("unknown_field")],
    ["a second field beside the data category", { part: { metadata: { [EXT]: { data_category: "user-supplied-text", grant_id: grant.grant_id } } } }, {}, invalidParams("invalid:message.parts.0.metadata")],
    ["no data category", { part: { metadata: {} } }, {}, invalidParams("invalid:message.parts.0.metadata")],
    ["no profile", { metadata: {} }, {}, invalidParams("invalid:message.metadata")],
    ["a profile that is a list", { metadata: { [EXT]: [] } }, {}, invalidParams("invalid:message.metadata")],
    ["a version that is no version", { profile: { capability_version: "1" } }, {}, invalidParams("invalid:capability_version")],
    ["a version that is a list", { profile: { capability_version: ["1.0.0"] } }, {}, invalidParams("invalid:capability_version")],
    ...["01.0.0", "1.0", "1.0.0-beta", "v1.0.0", " 1.0.0", "1.0.0 ", "1.00.0", "1.0.0.0", "1..0", ""].map(version => [`version ${JSON.stringify(version)}`, { profile: { capability_version: version } }, {}, invalidParams("invalid:capability_version")]),
    ["no version", { profile: { capability_version: undefined } }, {}, invalidParams("invalid:capability_version")],
    ["a revision that is no text", { profile: { descriptor_revision: 7 } }, {}, invalidParams("invalid:descriptor_revision")],
  ];
  for (const [name, changes, extra, error] of refusals) {
    const answer = await rpc("SendMessage", { message: message(changes) }, { context: header, ...extra });
    assert.deepEqual(answer.error, error, name);
    assert.equal(Object.hasOwn(answer, "result"), false, name);
  }
  // The host's own switch and the grant's end, as on the native route.
  setHostSwitch(false, options);
  assert.deepEqual((await send()).error, peerRefusal("peer_unavailable", "disabled"));
  setHostSwitch(true, { ...options, actor: "user" });
  assert.deepEqual([tasks().length, specialist.observed.requests.length], [0, 0], "no refusal left a task or reached the specialist");

  // What the host derived may be repeated: its own context ID and the current revision.
  const accepted = await rpc("SendMessage", { message: message({ contextId: root, profile: { descriptor_revision: pin } }) }, { context: header });
  assert.deepEqual([accepted.result.task.status.state, accepted.result.task.contextId], ["TASK_STATE_COMPLETED", root]);
  // An empty revision is none, as an empty context ID is none.
  assert.equal((await rpc("SendMessage", { message: message({ contextId: "", profile: { descriptor_revision: "" } }) }, { context: header })).result.task.contextId, root);
  // The root of a task is asked of the host only for a task.
  const { communicator, coordinator } = communicationHost(options);
  const rootIntent = coordinator.listIntents({ kind: "peer-root", limit: 10 })[0];
  assert.deepEqual([communicator.rootRef(accepted.result.task.id), rootIntent.root_ref, communicator.rootRef(rootIntent.id), communicator.rootRef("f".repeat(64))], [root, root, null, null]);
  revokeGrant(grant.grant_id, options);
  assert.deepEqual((await rpc("SendMessage", { message: message() }, { context: header })).error, peerRefusal("peer_authorization_denied", "grant_revoked"));
  // The grant has ended, the earlier task is still the caller's to read.
  assert.equal((await rpc("GetTask", { id: accepted.result.task.id })).result.status.state, "TASK_STATE_COMPLETED");
  assert.deepEqual([tasks().length, specialist.observed.requests.length], [2, 2]);
});

test("a task that was refused or failed is a task, not an error, and no state is invented", async t => {
  const { fixture, token, host, rpc, send } = await setup(t);
  // The specialist is not running: the task exists and is rejected.
  const rejected = (await send()).result.task;
  const offline = { schema: "pritha-peer-error-v1", code: "peer_unavailable", retryable: true, reason: "not_running" };
  assert.deepEqual([rejected.status.state, rejected.artifacts, rejected.metadata[EXT].state, rejected.metadata[EXT].usage.reserved_charged], ["TASK_STATE_REJECTED", undefined, "rejected", 0]);
  assert.deepEqual(rejected.status.message, {
    messageId: `${rejected.id}:peer_unavailable`, role: "ROLE_AGENT", taskId: rejected.id, contextId: rejected.contextId,
    parts: [{ data: offline, mediaType: JSON_MEDIA }], metadata: { [EXT]: { code: "peer_unavailable" } }, extensions: [EXT],
  });
  assert.equal(rejected.status.timestamp, rejected.metadata[EXT].timing.finished_at);
  assert.deepEqual((await rpc("GetTask", { id: rejected.id })).result, rejected);
  assert.deepEqual(Task.toJSON(Task.fromJSON(rejected)), rejected);
  assert.deepEqual((await rpc("CancelTask", { id: rejected.id })).error, { code: -32002, message: "Task cannot be canceled", data: [a2aInfo("TASK_NOT_CANCELABLE")] });

  // An answer outside the output schema: a failed task without an artifact.
  await fixture.startAgent("specialist", { respond: () => ({ status: 200, body: { bullets: "none" } }) });
  const failed = (await send()).result.task;
  assert.deepEqual([failed.status.state, failed.artifacts, failed.status.message.metadata, failed.metadata[EXT].validation], ["TASK_STATE_FAILED", undefined, { [EXT]: { code: "peer_result_invalid" } }, { output_schema: "failed" }]);
  assert.deepEqual(failed.status.message.parts[0].data, (await host().communicator.get({ token, task_ref: failed.id })).error);

  // Every host state has one A2A state. An unknown outcome is a failed task that says so.
  const base = readFixtureDocuments().result;
  const { result: _output, ...unfinished } = base;
  const at = "2026-11-16T08:00:01.000Z";
  const timing = (dispatched, finished) => ({ admitted_at: "2026-11-16T08:00:00.000Z", dispatched_at: dispatched ? at : null, finished_at: finished ? "2026-11-16T08:00:02.000Z" : null });
  const unknown = peerErrorDocument("peer_outcome_unknown");
  const cases = [
    [{ ...unfinished, state: "admitted", timing: timing(false, false) }, "TASK_STATE_SUBMITTED", "2026-11-16T08:00:00.000Z", null],
    [{ ...unfinished, state: "dispatching", timing: timing(true, false) }, "TASK_STATE_WORKING", at, null],
    [{ ...unfinished, state: "dispatching", cancel_requested: true, timing: timing(true, false) }, "TASK_STATE_WORKING", at, peerErrorDocument("peer_cancellation_pending")],
    [{ ...base, timing: timing(true, true) }, "TASK_STATE_COMPLETED", "2026-11-16T08:00:02.000Z", null],
    // A response that arrived although a cancellation was asked for stays flagged and names no error.
    [{ ...base, cancel_requested: true, timing: timing(true, true) }, "TASK_STATE_COMPLETED", "2026-11-16T08:00:02.000Z", null],
    [{ ...unfinished, state: "canceled", timing: timing(true, true) }, "TASK_STATE_CANCELED", "2026-11-16T08:00:02.000Z", null],
    [{ ...unfinished, state: "outcome_unknown", error: unknown, timing: timing(true, true) }, "TASK_STATE_FAILED", "2026-11-16T08:00:02.000Z", unknown],
    [{ ...unfinished, state: "rejected", error: offline, timing: { admitted_at: null, dispatched_at: null, finished_at: at } }, "TASK_STATE_REJECTED", at, offline],
  ];
  for (const [document, state, timestamp, error] of cases) {
    const task = a2aTask(document, "root_fixture");
    assert.deepEqual([task.id, task.contextId, task.status.state, task.status.timestamp], [document.task_ref, "root_fixture", state, timestamp], document.state);
    assert.deepEqual(task.status.message?.parts, error ? [{ data: error, mediaType: JSON_MEDIA }] : undefined, document.state);
    assert.deepEqual(task.status.message?.metadata, error ? { [EXT]: { code: error.code } } : undefined, document.state);
    assert.deepEqual(task.artifacts?.map(artifact => artifact.parts), document.state === "completed" ? [[{ data: base.result, mediaType: JSON_MEDIA }]] : undefined, document.state);
    const { result: _payload, ...record } = document;
    assert.deepEqual(task.metadata, { [EXT]: record });
    assert.deepEqual(Task.toJSON(Task.fromJSON(task)), task, "the SDK's canonical JSON");
  }
});

test("JSON-RPC conformance: versions, extensions, methods, parameters and task IDs", async t => {
  const { fixture, options, terms, token, context, tasks, raw, rpc, send, message } = await setup(t);
  const specialist = await fixture.startAgent("specialist");
  const done = (await send()).result.task;
  const call = (method, params) => ({ jsonrpc: "2.0", id: 1, method, params });
  const fault = (code, text, reason, metadata) => ({ code, message: text, ...(reason ? { data: [a2aInfo(reason, metadata)] } : {}) });

  // The version: exactly 1.0, in the header or as the query parameter; a missing one means 0.3.
  const unsupported = fault(-32009, "Version not supported", "VERSION_NOT_SUPPORTED", { supported: "1.0" });
  for (const version of [null, "0.3", "2.0", "1.0.1", "1"]) {
    const answer = await raw({ body: call("GetTask", { id: done.id }), headers: { "a2a-version": version } });
    assert.deepEqual([answer.status, answer.body], [200, { jsonrpc: "2.0", id: 1, error: unsupported }], String(version));
  }
  assert.deepEqual((await raw({ body: call("SendMessage", { message: message() }), headers: { "a2a-version": "0.3" }, context: context() })).body.error, unsupported);
  const byQuery = await raw({ url: `${routeUrl(SPECIALIST.agentId)}?A2A-Version=1.0`, body: call("GetTask", { id: done.id }), headers: { "a2a-version": null } });
  assert.equal(byQuery.body.result.id, done.id);

  // The profile extension is required for a message and for nothing else.
  const required = fault(-32008, "Extension support required", "EXTENSION_SUPPORT_REQUIRED", { extension: EXT });
  for (const extensions of [null, "", "urn:example:other:v1", `${EXT}x`]) {
    assert.deepEqual((await rpc("SendMessage", { message: message() }, { context: context(), headers: { "a2a-extensions": extensions } })).error, required, String(extensions));
  }
  assert.equal((await rpc("SendMessage", { message: message() }, { context: context(), headers: { "a2a-extensions": `urn:example:other:v1 , ${EXT}` } })).result.task.status.state, "TASK_STATE_COMPLETED");
  assert.equal((await rpc("GetTask", { id: done.id }, { headers: { "a2a-extensions": null } })).result.id, done.id);

  // Requests that are not JSON-RPC.
  const envelope = async body => (await raw({ body })).body;
  assert.deepEqual(await envelope("{not json"), { jsonrpc: "2.0", id: null, error: fault(-32700, "Invalid JSON payload") });
  assert.deepEqual(await envelope(""), { jsonrpc: "2.0", id: null, error: fault(-32700, "Invalid JSON payload") });
  const notRequest = fault(-32600, "Request payload validation error");
  assert.deepEqual(await envelope([call("GetTask", { id: done.id })]), { jsonrpc: "2.0", id: null, error: notRequest }, "a batch");
  assert.deepEqual(await envelope('{"jsonrpc":"2.0","id":1,"method":"GetTask","params":{"__proto__":{}}}'), { jsonrpc: "2.0", id: null, error: notRequest }, "a forbidden key");
  assert.deepEqual(await envelope({ id: 4, method: "GetTask", params: {} }), { jsonrpc: "2.0", id: 4, error: notRequest });
  assert.deepEqual(await envelope({ jsonrpc: "1.0", id: 4, method: "GetTask", params: {} }), { jsonrpc: "2.0", id: 4, error: notRequest });
  assert.deepEqual(await envelope({ jsonrpc: "2.0", id: "four", method: "", params: {} }), { jsonrpc: "2.0", id: "four", error: notRequest });
  assert.deepEqual(await envelope({ jsonrpc: "2.0", id: 4, method: 7 }), { jsonrpc: "2.0", id: 4, error: notRequest });
  for (const id of [{ a: 1 }, [1], 1.5, true]) assert.deepEqual(await envelope({ jsonrpc: "2.0", id, method: "GetTask", params: { id: done.id } }), { jsonrpc: "2.0", id: null, error: notRequest });
  // An ID may be text, a whole number or null, and a request without one is answered with null.
  for (const id of ["a", "", 0, -3, null]) {
    const answer = await envelope({ jsonrpc: "2.0", id, method: "GetTask", params: { id: done.id } });
    assert.deepEqual([answer.id, answer.result?.id], [id, done.id]);
  }
  for (const body of ["null", "5", '"GetTask"', "true", "[]", "{}"]) assert.deepEqual(await envelope(body), { jsonrpc: "2.0", id: null, error: notRequest }, body);
  assert.deepEqual(Object.keys(await envelope({ jsonrpc: "2.0", method: "GetTask", params: { id: done.id } })), ["jsonrpc", "id", "result"]);

  // Methods: unknown, and the ones the card says this binding does not serve.
  assert.deepEqual((await rpc("ZZMARKERZZ", {})).error, fault(-32601, "Method not found"));
  for (const method of ["message/send", "tasks/get", "sendMessage", "toString", "constructor"]) assert.deepEqual((await rpc(method, {})).error, fault(-32601, "Method not found"), method);
  const notServed = fault(-32004, "This operation is not supported", "UNSUPPORTED_OPERATION");
  for (const method of ["SendStreamingMessage", "SubscribeToTask", "ListTasks", "GetExtendedAgentCard"]) assert.deepEqual((await rpc(method, { id: done.id })).error, notServed, method);
  const noPush = fault(-32003, "Push Notification is not supported", "PUSH_NOTIFICATION_NOT_SUPPORTED");
  for (const method of ["CreateTaskPushNotificationConfig", "GetTaskPushNotificationConfig", "ListTaskPushNotificationConfigs", "DeleteTaskPushNotificationConfig"]) assert.deepEqual((await rpc(method, { taskId: done.id })).error, noPush, method);

  // Parameters of a message that the binding itself refuses.
  const before = tasks().length;
  const sendWith = (changes, extra = {}) => rpc("SendMessage", { message: message(changes), ...extra }, { context: context() });
  const contentType = fault(-32005, "Incompatible content types", "CONTENT_TYPE_NOT_SUPPORTED", { supported: JSON_MEDIA });
  const data = { text: "One. Two.", bullets: 1 };
  const refused = [
    [await rpc("SendMessage", undefined, { context: context() }), invalidParams("invalid:params")],
    [await rpc("SendMessage", [], { context: context() }), invalidParams("invalid:params")],
    [await rpc("SendMessage", {}, { context: context() }), invalidParams("invalid:message")],
    [await rpc("SendMessage", { message: message(), tenant: "acme" }, { context: context() }), invalidParams("invalid:tenant")],
    [await sendWith({ messageId: "" }), invalidParams("invalid:message.messageId")],
    [await sendWith({ messageId: 12345678 }), invalidParams("invalid:message.messageId")],
    [await sendWith({ role: "ROLE_AGENT" }), invalidParams("invalid:message.role")],
    [await sendWith({ role: undefined }), invalidParams("invalid:message.role")],
    [await sendWith({ contextId: 7 }), invalidParams("invalid:message.contextId")],
    [await sendWith({ taskId: 7 }), invalidParams("invalid:message.taskId")],
    [await sendWith({ parts: [] }), invalidParams("invalid:message.parts")],
    [await sendWith({ parts: "x" }), invalidParams("invalid:message.parts")],
    [await sendWith({ parts: undefined }), invalidParams("invalid:message.parts")],
    [await sendWith({ parts: { 0: { data, metadata: { [EXT]: { data_category: "user-supplied-text" } } }, length: 1 } }), invalidParams("invalid:message.parts")],
    [await sendWith({ parts: [null] }), invalidParams("invalid:message.parts")],
    [await sendWith({ parts: [{ data }, { data }] }), invalidParams("invalid:message.parts")],
    [await sendWith({ part: { data: ["x"] } }), invalidParams("invalid:message.parts.0.data")],
    [await sendWith({ part: { data: "x" } }), invalidParams("invalid:message.parts.0.data")],
    [await sendWith({ part: { data: undefined } }), invalidParams("invalid:message.parts.0.data")],
    [await sendWith({ part: { mediaType: "text/plain" } }), contentType],
    [await sendWith({ part: { data: undefined, text: "Summarize this." } }), contentType],
    [await sendWith({ part: { text: "and this" } }), contentType],
    [await sendWith({ part: { url: "https://example.com/notes.txt" } }), contentType],
    [await sendWith({ part: { raw: "QQ==" } }), contentType],
    [await sendWith({}, { configuration: { acceptedOutputModes: ["text/plain"] } }), contentType],
    [await sendWith({}, { configuration: { acceptedOutputModes: "text/plain" } }), invalidParams("invalid:configuration.acceptedOutputModes")],
    [await sendWith({}, { configuration: [] }), invalidParams("invalid:configuration")],
    [await sendWith({}, { configuration: { returnImmediately: "yes" } }), invalidParams("invalid:configuration.returnImmediately")],
    [await sendWith({}, { configuration: { taskPushNotificationConfig: { url: "https://example.com/hook" } } }), noPush],
    [await sendWith({ referenceTaskIds: [done.id] }), fault(-32004, "This operation is not supported", "UNSUPPORTED_OPERATION", { reason: "reference_tasks" })],
    [await sendWith({ referenceTaskIds: "x" }), fault(-32004, "This operation is not supported", "UNSUPPORTED_OPERATION", { reason: "reference_tasks" })],
    // A task takes one message: a further one is refused, and for any other ID there is no task.
    [await sendWith({ taskId: done.id }), fault(-32004, "This operation is not supported", "UNSUPPORTED_OPERATION", { reason: "task_continuation" })],
    [await sendWith({ taskId: "f".repeat(64) }), fault(-32001, "Task not found", "TASK_NOT_FOUND")],
    [await sendWith({ taskId: "2f6d0c0e-7c1b-4a55-9d0e-5a1e2b3c4d5e" }), fault(-32001, "Task not found", "TASK_NOT_FOUND")],
  ];
  refused.forEach(([answer, error], index) => assert.deepEqual(answer.error, error, `refusal ${index}`));
  // What is allowed beside the profile: the defaults written out, and fields this binding does not know.
  const allowed = await sendWith({ taskId: "", contextId: "", referenceTaskIds: [], part: { mediaType: "", filename: "notes.json" }, unknownField: 1 },
    { configuration: { acceptedOutputModes: ["text/plain", JSON_MEDIA], historyLength: 0, returnImmediately: false, taskPushNotificationConfig: null }, tenant: "", metadata: { note: "ignored" } });
  assert.equal(allowed.result.task.status.state, "TASK_STATE_COMPLETED");
  assert.equal((await sendWith({ part: { mediaType: undefined } }, { configuration: { acceptedOutputModes: [] } })).result.task.status.state, "TASK_STATE_COMPLETED");
  assert.equal(tasks().length, before + 2, "no refused message left a task");

  // Task IDs: only the caller's own task of this provider exists.
  const notFound = fault(-32001, "Task not found", "TASK_NOT_FOUND");
  for (const id of ["f".repeat(64), "2f6d0c0e-7c1b-4a55-9d0e-5a1e2b3c4d5e", "ZZMARKERZZ", `${done.id}0`, done.id.toUpperCase()]) {
    assert.deepEqual((await rpc("GetTask", { id })).error, notFound, id);
    assert.deepEqual((await rpc("CancelTask", { id })).error, notFound, id);
  }
  for (const params of [{}, { id: "" }, { id: "  " }, { id: 7 }, { id: null }]) {
    assert.deepEqual((await rpc("GetTask", params)).error, invalidParams("invalid:id"));
    assert.deepEqual((await rpc("CancelTask", params)).error, invalidParams("invalid:id"));
  }
  for (const method of ["GetTask", "CancelTask"]) {
    assert.deepEqual((await rpc(method, undefined)).error, invalidParams("invalid:params"));
    assert.deepEqual((await rpc(method, "x")).error, invalidParams("invalid:params"));
    assert.deepEqual((await rpc(method, { id: done.id, tenant: "acme" })).error, invalidParams("invalid:tenant"));
  }
  assert.equal((await rpc("GetTask", { id: done.id, tenant: "", historyLength: 3, unknownField: 1 })).result.id, done.id);
  // Another caller with its own grant sees its own tasks and none of this caller's.
  const other = "fixture-other-caller";
  fixture.addAgent("other", { ...CALLER, agentId: other, folder: "other-caller", contractLines: communicationLines({ mode: "client", consumes: [`${CAPABILITY}@1`] }) });
  await createGrant(terms({ caller_agent_id: other }), { ...options, actor: "user" });
  const otherToken = issuePeerToken({ agent_id: other }, options);
  assert.deepEqual((await rpc("GetTask", { id: done.id }, { token: otherToken })).error, notFound);
  assert.deepEqual((await rpc("CancelTask", { id: done.id }, { token: otherToken })).error, notFound);
  const theirs = (await rpc("SendMessage", { message: message() }, { token: otherToken, context: interactionTaskContext(other, options) })).result.task;
  assert.equal(theirs.status.state, "TASK_STATE_COMPLETED");
  assert.deepEqual((await rpc("GetTask", { id: theirs.id })).error, notFound);
  assert.equal((await rpc("GetTask", { id: theirs.id }, { token: otherToken })).result.id, theirs.id);
  // A context of one caller is no context for another.
  assert.deepEqual((await rpc("SendMessage", { message: message() }, { token: otherToken, context: context() })).error, peerRefusal("peer_authorization_denied", "context_other_caller"));

  // No answer repeats what the request said.
  const marker = "ZZMARKERZZ";
  const echoes = [
    await raw({ body: call(marker, { [marker]: marker }) }), await raw({ body: call("GetTask", { id: marker }) }), await raw({ body: `{"${marker}"` }),
    await raw({ body: call("SendMessage", { message: message({ profile: { [marker]: marker } }) }), context: context() }),
    await raw({ body: call("SendMessage", { message: message({ messageId: `${marker} ${marker}`, part: { mediaType: marker } }) }), context: context() }),
    await raw({ body: call("GetTask", { id: done.id }), headers: { "a2a-version": marker } }),
    await raw({ body: call("SendMessage", { message: message() }), headers: { "a2a-extensions": marker }, context: context() }),
  ];
  for (const answer of echoes) {
    assert.ok(answer.body.error, "refused");
    assert.equal(JSON.stringify(answer.body).includes(marker), false);
  }
  assert.equal(specialist.observed.requests.length, tasks().length, "one request for each task, none for a refusal");
});

test("an internal failure is reported on the host and answered without detail", async t => {
  const { fixture, options, internal, reporter, host, raw, rpc, send } = await setup(t);
  await fixture.startAgent("specialist");
  const done = (await send()).result.task;
  assert.deepEqual(internal, []);
  const unavailable = { "@type": ERROR_INFO, reason: "PEER_UNAVAILABLE", domain: EXT, metadata: { code: "peer_unavailable", retryable: "true", reason: "internal" } };
  const { communicator } = host();
  const broken = async (name, error, run) => {
    const original = communicator[name];
    communicator[name] = async () => { throw error; };
    try { return await run(); } finally { communicator[name] = original; }
  };
  const secret = new Error("SECRET-PATH /private/state");

  // A host refusal that is not about the task ID stays what it is.
  const expired = new PeerError("peer_artifact_rejected", "result_expired");
  assert.deepEqual((await broken("get", expired, () => rpc("GetTask", { id: done.id }))).error, peerRefusal("peer_artifact_rejected", "result_expired"));
  assert.deepEqual(internal, []);
  // Anything else is an internal error: reported, and answered with the fixed words.
  for (const [method, name] of [["GetTask", "get"], ["CancelTask", "get"]]) {
    const answer = await broken(name, secret, () => raw({ body: { jsonrpc: "2.0", id: 5, method, params: { id: done.id } } }));
    assert.deepEqual([answer.status, answer.body], [200, { jsonrpc: "2.0", id: 5, error: { code: -32603, message: "Internal error", data: [unavailable] } }]);
  }
  // A reporter that fails itself changes no answer.
  reporter.failing = true;
  const sent = await broken("delegate", secret, () => send());
  assert.deepEqual(sent.error, { code: -32603, message: "Internal error", data: [unavailable] });
  const card = await broken("describe", secret, () => raw({ method: "GET" }));
  assert.deepEqual([card.status, card.body], [500, { ok: false, error: peerErrorDocument({ code: "peer_unavailable", reason: "internal" }) }]);
  reporter.failing = false;
  assert.deepEqual(internal, Array(4).fill(secret.message));
  assert.equal(JSON.stringify([sent, card.body]).includes("SECRET"), false);

  // The enrollments cannot be read: the route cannot say whose it is.
  const enrollments = path.join(fixture.memoryRoot, "communication", "enrollments");
  fs.chmodSync(enrollments, 0o000);
  try {
    for (const method of ["GET", "POST"]) {
      const answer = await raw({ method, body: { jsonrpc: "2.0", id: 1, method: "GetTask", params: { id: done.id } } });
      assert.deepEqual([answer.status, answer.body], [500, { ok: false, error: peerErrorDocument({ code: "peer_unavailable", reason: "internal" }) }]);
    }
  } finally { fs.chmodSync(enrollments, 0o700); }
  assert.deepEqual(internal.slice(4), ["EACCES", "EACCES"]);
  assert.equal((await rpc("GetTask", { id: done.id })).result.id, done.id);

  // A host that was given no reporter writes one line to its own log: the code or the kind of the
  // error, never its text.
  const plain = await setup(t, { reported: false });
  const logged = t.mock.method(console, "error", () => {});
  const original = plain.host().communicator.describe;
  plain.host().communicator.describe = async () => { throw secret; };
  try { assert.equal((await plain.raw({ method: "GET" })).status, 500); } finally { plain.host().communicator.describe = original; }
  assert.deepEqual(logged.mock.calls.map(call => call.arguments), [["[agent-communication] internal error:", "Error"]]);
  logged.mock.restore();
});

test("the route addresses its own provider: the same capability at two agents", async t => {
  const { fixture, options, terms, token, context, tasks, raw, rpc, message } = await setup(t);
  const second = "fixture-second-summarizer";
  fixture.addAgent("second", { ...SPECIALIST, agentId: second, name: "Second Summarizer", folder: "second-summarizer" });
  enrollCapability(a2aPortable({ agent_id: second }), options);
  const secondPin = (await listCapabilities(options)).rows.find(row => row.agent_id === second).descriptor_revision;
  await createGrant(terms({ provider_agent_id: second, pinned_descriptor_revision: secondPin }), { ...options, actor: "user" });
  const first = await fixture.startAgent("specialist");
  const other = await fixture.startAgent("second");

  // The native route names a capability, and the host picks the provider.
  const native = await servePeerHttpRequest(new Request(`${ORIGIN}${PEER_ROUTE}`, {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": JSON_MEDIA, [CONTEXT_HEADER]: context() },
    body: JSON.stringify({ operation: "delegate", request: { ...readFixtureDocuments().delegationRequest, idempotency_key: "native-key-0001" } }),
  }), options);
  assert.equal(native.status, 200);
  await communicationHost(options).communicator.idle();
  assert.deepEqual([first.observed.requests.length, other.observed.requests.length], [1, 0]);

  // The A2A route names the provider.
  const viaSecond = (await rpc("SendMessage", { message: message() }, { agent: second, context: context() })).result.task;
  assert.deepEqual([viaSecond.status.state, viaSecond.metadata[EXT].provenance.provider_agent_id], ["TASK_STATE_COMPLETED", second]);
  assert.deepEqual([first.observed.requests.length, other.observed.requests.length], [1, 1]);
  const viaFirst = (await rpc("SendMessage", { message: message() }, { context: context() })).result.task;
  assert.equal(viaFirst.metadata[EXT].provenance.provider_agent_id, SPECIALIST.agentId);
  assert.deepEqual([first.observed.requests.length, other.observed.requests.length], [2, 1]);
  assert.deepEqual(tasks().map(task => task.provider_agent_id).sort(), [SPECIALIST.agentId, SPECIALIST.agentId, second]);
  assert.equal(tasks().length, 3);

  // The same message sent to the other provider is not that provider's task again: the key is in use.
  const header = context();
  const once = message();
  const atFirst = (await rpc("SendMessage", { message: once }, { context: header })).result.task;
  assert.deepEqual((await rpc("SendMessage", { message: once }, { agent: second, context: header })).error, peerRefusal("peer_idempotency_conflict"));
  assert.equal((await rpc("SendMessage", { message: once }, { context: header })).result.task.id, atFirst.id);
  assert.deepEqual([first.observed.requests.length, other.observed.requests.length, tasks().length], [3, 1, 4]);

  // A task is read and canceled at its own provider's route only.
  const notFound = { code: -32001, message: "Task not found", data: [a2aInfo("TASK_NOT_FOUND")] };
  assert.deepEqual((await rpc("GetTask", { id: viaSecond.id })).error, notFound);
  assert.deepEqual((await rpc("CancelTask", { id: viaSecond.id })).error, notFound);
  assert.deepEqual((await rpc("SendMessage", { message: message({ taskId: viaSecond.id }) }, { context: context() })).error, notFound);
  assert.equal((await rpc("GetTask", { id: viaSecond.id }, { agent: second })).result.id, viaSecond.id);
  assert.deepEqual((await rpc("GetTask", { id: viaFirst.id }, { agent: second })).error, notFound);
  // The revision of one provider is not the other's.
  assert.deepEqual((await rpc("SendMessage", { message: message({ profile: { descriptor_revision: secondPin } }) }, { context: context() })).error, peerRefusal("peer_evidence_stale", "descriptor_changed"));
  // A caller the user granted the first provider only has no route to the second.
  const narrow = "fixture-narrow-caller";
  fixture.addAgent("narrow", { ...CALLER, agentId: narrow, folder: "narrow-caller" });
  await createGrant(terms({ caller_agent_id: narrow }), { ...options, actor: "user" });
  const narrowToken = issuePeerToken({ agent_id: narrow }, options);
  assert.deepEqual([(await raw({ method: "GET", token: narrowToken })).status, (await raw({ method: "GET", token: narrowToken, agent: second })).status], [200, 404]);
  assert.equal((await raw({ token: narrowToken, agent: second, body: { jsonrpc: "2.0", id: 1, method: "GetTask", params: { id: viaSecond.id } } })).status, 404);
  const cards = [await raw({ method: "GET" }), await raw({ method: "GET", agent: second })];
  assert.deepEqual(cards.map(card => [card.body.name, card.body.supportedInterfaces[0].url, card.body.capabilities.extensions[0].params.descriptor.descriptor_revision]),
    [[SPECIALIST.agentId, routeUrl(SPECIALIST.agentId), cards[0].body.capabilities.extensions[0].params.descriptor.descriptor_revision], [second, routeUrl(second), secondPin]]);
});

test("scenario 20: the SDK client in this process, the route in another, over HTTP", async t => {
  const { fixture, options, token, context, host, message } = await setup(t);
  const specialist = await fixture.startAgent("specialist");
  const config = path.join(fixture.parent, "a2a-host.json");
  fs.writeFileSync(config, JSON.stringify({ ...fixture.options, readiness: verified() }));
  const child = spawn(process.execPath, [path.join(repo, "tests/helpers/agent-communication-a2a-host-process.mjs"), config], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(async () => { if (child.exitCode === null) { child.kill(); await once(child, "exit"); } });
  const [line] = await once(child.stdout, "data");
  const { port } = JSON.parse(String(line));
  assert.notEqual(child.pid, process.pid);
  const base = `http://127.0.0.1:${port}${A2A_ROUTE}/${SPECIALIST.agentId}`;

  const authorized = (input, init = {}) => fetch(input, { ...init, headers: { ...init.headers, authorization: `Bearer ${token}` } });
  const client = await new ClientFactory({ transports: [new JsonRpcTransportFactory({ fetchImpl: authorized })], cardResolver: new DefaultAgentCardResolver({ fetchImpl: authorized }) }).createFromUrl(base, "");
  const card = await client.getAgentCard();
  assert.deepEqual([card.name, card.supportedInterfaces.map(item => [item.url, item.protocolBinding, item.protocolVersion]), card.capabilities.extensions.map(item => [item.uri, item.required])],
    [SPECIALIST.agentId, [[base, "JSONRPC", "1.0"]], [[EXT, true]]]);
  const parameters = header => ({ serviceParameters: ServiceParameters.create(withA2AExtensions(EXT), values => { values[CONTEXT_HEADER] = header; }) });

  // Delegate, read and cancel through the wire.
  const wire = message({ data: { text: "Alpha beta. Gamma delta. Epsilon zeta.", bullets: 2 } });
  const header = context();
  const sent = await client.sendMessage(SendMessageRequest.fromJSON({ message: wire }), parameters(header));
  assert.deepEqual([sent.status.state, sent.artifacts[0].parts[0].content], [TaskState.TASK_STATE_COMPLETED, { $case: "data", value: { bullets: ["Alpha beta.", "Gamma delta."] } }]);
  assert.deepEqual(await client.getTask(GetTaskRequest.fromJSON({ id: sent.id })), sent);
  assert.deepEqual(await client.sendMessage(SendMessageRequest.fromJSON({ message: wire }), parameters(header)), sent, "the same message is the same task");
  assert.equal(specialist.observed.requests.length, 1);
  await assert.rejects(client.cancelTask(CancelTaskRequest.fromJSON({ id: sent.id })), { name: "TaskNotCancelableError" });
  await assert.rejects(client.getTask(GetTaskRequest.fromJSON({ id: "2f6d0c0e-7c1b-4a55-9d0e-5a1e2b3c4d5e" })), { name: "TaskNotFoundError" });
  // The other process wrote the task into the instance's coordinator: this process reads the same record.
  const native = await host().communicator.get({ token, task_ref: sent.id });
  assert.deepEqual([native.state, native.result, sent.contextId], ["completed", { bullets: ["Alpha beta.", "Gamma delta."] }, verifyTaskContext(header, CALLER.agentId, options).root_ref]);
  const { result: _result, ...record } = native;
  assert.deepEqual(sent.metadata, { [EXT]: record });
  // What the SDK does not send, it reports as the protocol's own errors.
  await assert.rejects(client.sendMessage(SendMessageRequest.fromJSON({ message: message() }), { serviceParameters: { [CONTEXT_HEADER]: context() } }), { name: "ExtensionSupportRequiredError" });
  await assert.rejects(client.sendMessage(SendMessageRequest.fromJSON({ message: message() }), { serviceParameters: ServiceParameters.create(withA2AExtensions(EXT)) }), error => {
    assert.deepEqual([error.envelopeCode, error.data], [PEER_REFUSED_CODE, [peerInfo("peer_authorization_denied", "context_missing")]]);
    return true;
  });

  // The raw conformance cases over the same wire.
  const post = (body, headers = {}) => fetch(base, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": JSON_MEDIA, "a2a-version": "1.0", "a2a-extensions": EXT, ...headers }, body: JSON.stringify(body) });
  const errorOf = async response => { assert.equal(response.status, 200); return (await response.json()).error; };
  assert.deepEqual(await errorOf(await post({ jsonrpc: "2.0", id: 1, method: "tasks/get", params: { id: sent.id } })), { code: -32601, message: "Method not found" });
  assert.deepEqual(await errorOf(await post({ jsonrpc: "2.0", id: 1, method: "SendMessage", params: { message: message() } }, { "a2a-extensions": "", [CONTEXT_HEADER]: context() })),
    { code: -32008, message: "Extension support required", data: [a2aInfo("EXTENSION_SUPPORT_REQUIRED", { extension: EXT })] });
  assert.deepEqual(await errorOf(await post({ jsonrpc: "2.0", id: 1, method: "GetTask", params: { id: sent.id } }, { "a2a-version": "0.3" })),
    { code: -32009, message: "Version not supported", data: [a2aInfo("VERSION_NOT_SUPPORTED", { supported: "1.0" })] });
  const anonymous = await fetch(base);
  assert.deepEqual([anonymous.status, anonymous.headers.get("www-authenticate"), await anonymous.json()], [401, "Bearer", { ok: false, error: peerErrorDocument({ code: "peer_authorization_denied", reason: "token_invalid" }) }]);
  await assert.rejects(new DefaultAgentCardResolver().resolve(base, ""), /401/);
  const proxied = await fetch(base, { headers: { authorization: `Bearer ${token}`, "x-forwarded-for": "10.0.0.1" } });
  assert.equal(proxied.status, 403);
  assert.equal(specialist.observed.requests.length, 1);
});

test("the pinned SDK, the entry check of plan section 7, and the wiring of the route", async () => {
  const read = file => fs.readFileSync(path.join(repo, file), "utf8");
  // The dependency: exact, for development only, with the reviewed content and one dependency of its own.
  const manifest = JSON.parse(read("interfaces/control-center/package.json"));
  const lock = JSON.parse(read("interfaces/control-center/package-lock.json"));
  const installed = JSON.parse(read("interfaces/control-center/node_modules/@a2a-js/sdk/package.json"));
  assert.deepEqual([manifest.devDependencies["@a2a-js/sdk"], manifest.dependencies["@a2a-js/sdk"]], ["1.3.0", undefined]);
  const locked = lock.packages["node_modules/@a2a-js/sdk"];
  assert.deepEqual([locked.version, locked.dev, locked.license, locked.dependencies, locked.integrity],
    ["1.3.0", true, "Apache-2.0", { jose: "^6.2.3" }, "sha512-OpK4nygUnLKlpTFZlM2IrYu7f3c/B7c4u4Z14+vgMq24lEINTVCxH/BqZx+GL92rNf7CoBL5oTP5UhNsl75yyg=="]);
  assert.deepEqual([lock.packages["node_modules/jose"].dev, lock.packages["node_modules/jose"].license], [true, "MIT"]);
  assert.deepEqual([installed.version, installed.license, installed.dependencies], ["1.3.0", "Apache-2.0", { jose: "^6.2.3" }]);
  assert.deepEqual(["preinstall", "install", "postinstall", "prepare"].filter(name => name in (installed.scripts || {})), [], "the package runs nothing at install");
  // None of the optional peers is installed: no Express, gRPC, Kysely or database driver.
  for (const peer of Object.keys(installed.peerDependencies)) assert.equal(fs.existsSync(path.join(repo, "interfaces/control-center/node_modules", peer)), false, peer);

  // Entry check, part one: a JSON-RPC handler without Express, and the constructor of the default request handler.
  assert.equal(typeof sdkServer.JsonRpcTransportHandler, "function");
  assert.equal(/from\s+["']express["']|require\(["']express["']\)/.test(read("interfaces/control-center/node_modules/@a2a-js/sdk/dist/server/index.js")), false);
  // Part two: that handler names every new task itself and writes it through its own store, so the
  // coordinator could neither name nor own the task. This is why the binding is the host's own code.
  const saved = [], executed = [];
  const handler = new sdkServer.DefaultRequestHandler(
    AgentCard.fromJSON({ name: "x", description: "x", version: "1.0.0", supportedInterfaces: [{ url: "http://127.0.0.1:1/x", protocolBinding: "JSONRPC", protocolVersion: "1.0" }], capabilities: {}, defaultInputModes: [JSON_MEDIA], defaultOutputModes: [JSON_MEDIA], skills: [] }),
    { save: async task => { saved.push(task.id); }, load: async () => undefined, list: async () => ({ tasks: [], nextPageToken: "", pageSize: 0, totalSize: 0 }) },
    {
      execute: async (request, bus) => {
        executed.push(request.taskId);
        bus.publish(sdkServer.AgentEvent.task({ id: request.taskId, contextId: request.contextId, status: { state: TaskState.TASK_STATE_COMPLETED, message: undefined, timestamp: "2026-11-16T08:00:00.000Z" }, artifacts: [], history: [], metadata: {} }));
        bus.finished();
      },
      cancelTask: async () => {},
    },
  );
  const sameMessage = () => SendMessageRequest.fromJSON({ message: { messageId: "entry-check-0001", role: "ROLE_USER", parts: [{ data: { a: 1 }, mediaType: JSON_MEDIA }] } });
  const answers = [await handler.sendMessage(sameMessage(), new sdkServer.ServerCallContext()), await handler.sendMessage(sameMessage(), new sdkServer.ServerCallContext())];
  assert.deepEqual(answers.map(task => task.id), executed);
  assert.equal(new Set(executed).size, 2, "the same message is two tasks");
  for (const id of executed) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, "a task ID of the handler's own making");
  assert.deepEqual([...new Set(saved)], executed, "the handler writes the task itself");

  // The host carries no SDK code: the binding imports only its own modules, and nothing under
  // scripts/ or the Control Center sources names the package.
  const adapter = read("scripts/agent-communication/adapters/a2a.mjs");
  const imports = [...adapter.matchAll(/^import\s[^;]*?from\s+"([^"]+)";$/gm)].map(match => match[1]);
  assert.deepEqual(imports, ["../../lib/bounded-json.mjs", "../contracts.mjs", "../directory.mjs", "../policy.mjs", "../task-projection.mjs", "./local.mjs"]);
  assert.equal(/\bimport\(|\brequire\(|process\.|\bfetch\(|node:/.test(adapter), false);
  const sources = [];
  const walk = directory => {
    for (const entry of fs.readdirSync(path.join(repo, directory), { withFileTypes: true })) {
      if (entry.isDirectory()) walk(path.join(directory, entry.name));
      else if (/\.(mjs|ts|tsx|js)$/.test(entry.name)) sources.push(path.join(directory, entry.name));
    }
  };
  walk("scripts");
  walk("interfaces/control-center/src");
  assert.ok(sources.length > 100);
  assert.deepEqual(sources.filter(file => /(?:from|import|require)\s*\(?\s*["']@a2a-js/.test(read(file))), []);

  // The route hands the request and its agent segment to the server function, which names the instance.
  const compiled = source => ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const routeSource = read("interfaces/control-center/src/app/api/a2a/[agent]/route.ts");
  const route = {};
  new Function("exports", "require", compiled(routeSource))(route, name => { assert.equal(name, "@/lib/control-center/server"); return { runA2aRequest: (...values) => values }; });
  assert.deepEqual(Object.keys(route).sort(), ["GET", "POST", "dynamic"]);
  assert.equal(route.dynamic, "force-dynamic");
  for (const method of [route.GET, route.POST]) assert.deepEqual(await method("request", { params: Promise.resolve({ agent: "fixture-agent" }) }), ["request", "fixture-agent"]);
  const server = read("interfaces/control-center/src/lib/control-center/server.ts");
  const declared = server.match(/export async function runA2aRequest\(request:Request,agent:string\)\{\n[^\n]*\n\}/)?.[0];
  assert.ok(declared, "runA2aRequest");
  const runA2aRequest = new Function("serveA2aHttpRequest", "resolvePrithaRoot", `${compiled(declared.replace("export ", ""))}; return runA2aRequest;`)((...values) => values, () => "/instance-root");
  assert.deepEqual(await runA2aRequest("request", "fixture-agent"), ["request", { root: "/instance-root", agent: "fixture-agent" }]);
  assert.match(server, /import \{[^}]*\bserveA2aHttpRequest\b[^}]*\} from '\.\.\/\.\.\/\.\.\/\.\.\/\.\.\/scripts\/agent-communication\/host\.mjs';/);
  // The proxy's guard lets a child on loopback through; the handler does the rest.
  const guard = {};
  new Function("exports", compiled(read("interfaces/control-center/src/lib/security/api-guard.ts")))(guard);
  for (const method of ["GET", "POST"]) {
    assert.deepEqual(guard.evaluateApiRequestGuard({ url: routeUrl("fixture-agent"), method, headers: new Headers({ host: `127.0.0.1:${PORT}`, authorization: "Bearer x" }), env: {} }), { action: "allow" });
  }
  // Start gives a caller nothing new: the binding has no environment variable of its own.
  assert.equal(/A2A/.test(peerStartEnvironment.toString()), false);
  // A message is read as its shape only; the delegation request it holds is the native one.
  const parsed = delegationFromMessage({ message: { messageId: "shape-check-0001", role: "ROLE_USER", parts: [{ data: { a: 1 }, metadata: { [EXT]: { data_category: "c" } } }], metadata: { [EXT]: { capability_id: "x.y", capability_version: "3.2.1", goal: "g" } } } });
  assert.deepEqual(parsed, {
    request: { schema: "pritha-peer-delegation-request-v1", capability_ref: { capability_id: "x.y", version_major: 3 }, goal: "g", inputs: [{ media_type: JSON_MEDIA, data_category: "c", data: { a: 1 } }], idempotency_key: "shape-check-0001" },
    returnImmediately: false, taskId: null, contextId: null, descriptorRevision: null,
  });
});
