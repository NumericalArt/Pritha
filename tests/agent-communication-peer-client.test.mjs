import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import util from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { canonicalJson } from "../scripts/agent-communication/contracts.mjs";
import { enrollCapability, listCapabilities } from "../scripts/agent-communication/directory.mjs";
import { CONTEXT_HEADER, createGrant, setHostSwitch } from "../scripts/agent-communication/policy.mjs";
import { PEER_ROUTE, closeCommunicationHost, communicationHost, interactionTaskContext, peerStartEnvironment, servePeerHttpRequest } from "../scripts/agent-communication/host.mjs";
import { childModelSourceFiles } from "../scripts/lib/child-model-sources.mjs";
import { peerClientSourceFiles } from "../scripts/lib/peer-client-sources.mjs";
import { PEER_STATES, PeerClientError, TASK_CONTEXT_HEADER, TERMINAL_PEER_STATES, createPeerClient, taskContextFrom } from "../scripts/lib/peer-client.mjs";
import { CALLER, SPECIALIST, communicationFixture, readFixtureDocuments } from "./helpers/agent-communication-fixture.mjs";

const clientPath = fileURLToPath(new URL("../scripts/lib/peer-client.mjs", import.meta.url));
const TOKEN = "5e".repeat(32);
const CONTEXT = `ctx_${"c".repeat(22)}.${"d".repeat(64)}`;
const CAPABILITY = "text.summarize-bullets@1";
const FAST = Object.freeze({ requestTimeoutMs: 2000, retries: 2, retryDelayMs: 5, pollMs: 10, waitGraceMs: 100 });
const docs = readFixtureDocuments();
const REF = docs.receipt.task_ref;
const verified = () => ({ verification: { status: "verified", head: "a".repeat(40) }, run: { updatedAt: "2026-11-16T08:00:00.000Z" } });

const peerErrorDocument = (code, retryable, reason) => ({ schema: "pritha-peer-error-v1", code, retryable, ...(reason ? { reason } : {}) });
const refusal = (status, code, retryable, reason) => ({ status, body: { ok: false, error: peerErrorDocument(code, retryable, reason) } });
const receipt = (changes = {}) => ({ ...docs.receipt, deadline_at: new Date(Date.now() + 60000).toISOString(), ...changes });
/** A result document in `state`; only a completed one carries a result. */
function resultDocument(state = "completed", changes = {}) {
  const { result, ...rest } = docs.result;
  const failed = ["failed", "rejected", "outcome_unknown"].includes(state);
  return { ...rest, state, ...(state === "completed" ? { result } : {}), ...(failed ? { error: peerErrorDocument(state === "outcome_unknown" ? "peer_outcome_unknown" : "peer_executor_error", false) } : {}), ...changes };
}
const subtask = (changes = {}) => ({
  context: CONTEXT, capability: CAPABILITY, goal: "Summarize the notes into one bullet.", data_category: "user-supplied-text",
  input: { text: "Alpha beta. Gamma delta.", bullets: 1 }, ...changes,
});
const closeServer = server => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); });
const listen = server => new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
async function until(condition, label = "condition") {
  const deadline = Date.now() + 5000;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}
const rejectsWith = (promise, expected) => assert.rejects(promise, error => {
  assert.ok(error instanceof PeerClientError, `a typed error, got ${error?.name}: ${error?.message}`);
  assert.deepEqual({ code: error.code, retryable: error.retryable, reason: error.reason }, { reason: undefined, ...expected });
  assert.equal(error.message, "The peer request could not complete.");
  return true;
});

/** A scripted stand-in for the host route. `respond(json, entry, index)`
 * returns `{status, body, headers}`, or "drop" to read the request and close
 * the connection without an answer, or "hang" to never answer. */
async function fakeHost(t, respond) {
  const requests = [];
  const server = http.createServer(async (incoming, outgoing) => {
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString("utf8");
    let json = null;
    try { json = JSON.parse(text); } catch { /* recorded as text */ }
    const entry = { method: incoming.method, url: incoming.url, headers: incoming.headers, text, json };
    requests.push(entry);
    const answer = await respond(json, entry, requests.length - 1);
    if (answer === "hang") return;
    if (answer === "drop") { incoming.socket.destroy(); return; }
    outgoing.writeHead(answer.status ?? 200, { "content-type": "application/json", ...(answer.headers || {}) });
    outgoing.end(typeof answer.body === "string" || Buffer.isBuffer(answer.body) ? answer.body : JSON.stringify(answer.body));
  });
  await listen(server);
  t.after(() => closeServer(server));
  const url = `http://127.0.0.1:${server.address().port}${PEER_ROUTE}`;
  const environment = { PRITHA_PEER_URL: url, PRITHA_PEER_TOKEN: TOKEN };
  return { url, requests, environment, client: (settings = {}) => createPeerClient({ environment, ...FAST, ...settings }) };
}

/** The real host handler behind a loopback HTTP server, with an enrolled
 * specialist, a user grant for the caller and delegation turned on. A
 * response can be dropped after the host has handled the request. */
async function realHost(t, { respond } = {}) {
  const fixture = communicationFixture(t);
  const options = { ...fixture.options, readiness: verified };
  t.after(() => closeCommunicationHost(options));
  enrollCapability(docs.descriptor.portable, options);
  const pin = (await listCapabilities(options)).rows[0].descriptor_revision;
  await createGrant({
    caller_agent_id: CALLER.agentId, provider_agent_id: SPECIALIST.agentId, capability_id: "text.summarize-bullets", version_major: 1,
    pinned_descriptor_revision: pin, data_categories: ["user-supplied-text"], quota: { max_calls: 100, window_ms: 600000 },
    deadline_ms: 60000, root_budget: { max_subtasks: 3, max_reserved_tokens: 30000 }, valid_for_ms: 30 * 86400000,
  }, { ...options, actor: "user" });
  setHostSwitch(true, { ...options, actor: "user" });
  const specialist = await fixture.startAgent("specialist", { respond });
  const seen = [];
  let drop = () => false;
  const server = http.createServer(async (incoming, outgoing) => {
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString("utf8");
    let operation = null;
    try { operation = JSON.parse(text).operation; } catch { /* the host refuses it */ }
    const entry = { operation, text, headers: incoming.headers };
    seen.push(entry);
    // Every header the client's fetch really sent reaches the handler.
    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
    const response = await servePeerHttpRequest(new Request(`http://${incoming.headers.host}${incoming.url}`, { method: incoming.method, headers, body: text }), options);
    const answer = await response.text();
    entry.status = response.status;
    if (drop(entry)) { incoming.socket.destroy(); return; }
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(answer);
  });
  await listen(server);
  t.after(() => closeServer(server));
  const environment = peerStartEnvironment({ agentId: CALLER.agentId, port: server.address().port }, options);
  return {
    fixture, options, pin, specialist, seen, environment,
    client: (settings = {}) => createPeerClient({ environment, ...FAST, ...settings }),
    context: () => interactionTaskContext(CALLER.agentId, options),
    tasks: () => communicationHost(options).coordinator.listIntents({ kind: "peer-task" }),
    dropWhen: predicate => { drop = predicate; },
  };
}

test("a caller reaches a specialist through the real host route over HTTP: discover, describe, delegate, wait", async t => {
  const host = await realHost(t);
  const peer = host.client();
  const context = host.context();

  const found = await peer.discover({ capability: CAPABILITY, goal: "Summarize notes into bullets.", data_categories: ["user-supplied-text"], input_sample: { text: "Alpha.", bullets: 1 } });
  assert.deepEqual(found.candidates.map(item => [item.portable.agent_id, item.descriptor_revision, "binding_ref" in item]), [[SPECIALIST.agentId, host.pin, false]]);
  assert.equal("error" in found, false);
  const described = await peer.describe({ agent_id: SPECIALIST.agentId, capability: { capability_id: "text.summarize-bullets", version_major: 1 }, descriptor_revision: host.pin });
  assert.deepEqual([described.pinned, described.descriptor.descriptor_revision], [true, host.pin]);
  // No match is a valid empty answer; a capability the caller has no grant for looks the same.
  const none = await peer.discover({ capability: "text.translate@1" });
  assert.deepEqual(none, { candidates: [], error: peerErrorDocument("peer_no_match", false) });
  await rejectsWith(peer.describe({ agent_id: SPECIALIST.agentId, capability: "text.summarize-bullets@2" }), { code: "peer_version_mismatch", retryable: false });

  const given = subtask({ context, constraints: ["Keep the original wording."], non_goals: ["Do not translate."], deadline_ms: 30000 });
  const accepted = await peer.delegate(given);
  assert.deepEqual([accepted.schema, accepted.created, accepted.descriptor_revision, accepted.budget_reserved], ["pritha-peer-receipt-v1", true, host.pin, { subtasks: 1, tokens: 10000 }]);
  const result = await peer.wait(accepted);
  assert.deepEqual([result.state, result.result, result.provenance.provider_agent_id, result.validation.output_schema], ["completed", { bullets: ["Alpha beta."] }, SPECIALIST.agentId, "passed"]);
  assert.deepEqual(await peer.get(accepted), result);
  assert.deepEqual(await peer.get(accepted.task_ref), result);
  // The specialist got the input and nothing else.
  assert.deepEqual(host.specialist.observed.requests, [given.input]);
  assert.equal(host.tasks().length, 1);

  // Every request carried the token; only the delegation carried the task context.
  assert.deepEqual(host.seen.map(entry => [entry.operation, entry.status, entry.headers.authorization === `Bearer ${host.environment.PRITHA_PEER_TOKEN}`, entry.headers[CONTEXT_HEADER]]),
    [["discover", 200, true, undefined], ["describe", 200, true, undefined], ["discover", 200, true, undefined], ["describe", 409, true, undefined],
      ["delegate", 200, true, context], ...host.seen.slice(5).map(() => ["get", 200, true, undefined])]);
  assert.ok(host.seen.length >= 8);

  // Without the context of a served request nothing reaches the host.
  const before = host.seen.length;
  await rejectsWith(peer.delegate(subtask({ context: undefined })), { code: "peer_authorization_denied", retryable: false, reason: "context_missing" });
  await rejectsWith(peer.delegate(subtask({ context: CONTEXT })), { code: "peer_authorization_denied", retryable: false, reason: "context_invalid" });
  assert.equal(host.seen.length, before + 1, "a well-formed but unknown context is the host's to refuse");
});

test("a lost acknowledgement is retried with the same key and finds the one task", async t => {
  const host = await realHost(t);
  const delegations = () => host.seen.filter(entry => entry.operation === "delegate");
  // The host handles the first delegation; its answer never arrives.
  host.dropWhen(entry => entry.operation === "delegate" && delegations().length === 1);
  const peer = host.client();
  const accepted = await peer.delegate(subtask({ context: host.context() }));
  assert.equal(accepted.created, false, "the retry found the task the lost request created");
  assert.deepEqual(delegations().map(entry => entry.status), [200, 200]);
  assert.equal(delegations()[0].text, delegations()[1].text, "the same bytes, and with them the same key");
  const result = await peer.wait(accepted);
  assert.deepEqual([result.state, result.task_ref], ["completed", accepted.task_ref]);
  assert.deepEqual(host.tasks().map(task => task.id), [accepted.task_ref]);
  assert.equal(host.specialist.observed.requests.length, 1, "the specialist worked once");
});

test("an unknown delivery keeps its key: no second task then or later, and only the caller starts a new attempt", async t => {
  const host = await realHost(t);
  const delegations = () => host.seen.filter(entry => entry.operation === "delegate");
  host.dropWhen(entry => entry.operation === "delegate");
  const context = host.context();
  let unknown;
  await assert.rejects(host.client({ retries: 1 }).delegate(subtask({ context })), error => { unknown = error; return true; });
  assert.ok(unknown instanceof PeerClientError);
  assert.deepEqual([unknown.code, unknown.retryable, unknown.reason], ["peer_delivery_unknown", true, "no_response"]);
  assert.match(unknown.idempotency_key, /^auto\.1\.[a-f0-9]{64}$/);
  assert.deepEqual(delegations().map(entry => [entry.status, JSON.parse(entry.text).request.idempotency_key]), [[200, unknown.idempotency_key], [200, unknown.idempotency_key]]);
  assert.equal(new Set(delegations().map(entry => entry.text)).size, 1);
  await until(() => host.tasks()[0]?.state === "completed", "the task the lost requests created");

  // Later, from a new client object and with the answer path restored: the same arguments name the same task.
  host.dropWhen(() => false);
  const again = await host.client().delegate(subtask({ context }));
  assert.deepEqual([again.created, again.state, again.task_ref], [false, "completed", host.tasks()[0].id]);
  assert.equal(JSON.parse(delegations().at(-1).text).request.idempotency_key, unknown.idempotency_key);
  assert.equal(host.tasks().length, 1);
  assert.equal(host.specialist.observed.requests.length, 1);

  // The same subtask asked with other wording is refused by the host, not run again.
  await rejectsWith(host.client().delegate(subtask({ context, goal: "Other wording for the same input." })), { code: "peer_idempotency_conflict", retryable: false });
  assert.equal(host.tasks().length, 1);

  // A new attempt is the caller's decision and is a new task.
  const second = await host.client().delegate(subtask({ context, attempt: 2 }));
  assert.equal(second.created, true);
  assert.notEqual(second.task_ref, again.task_ref);
  assert.match(JSON.parse(delegations().at(-1).text).request.idempotency_key, /^auto\.2\.[a-f0-9]{64}$/);
  assert.equal((await host.client().wait(second)).state, "completed");
  assert.equal(host.tasks().length, 2);
  assert.equal(host.specialist.observed.requests.length, 2);
});

test("a cancel through the real host is accepted while the abort is pending and ends the task as canceled", async t => {
  let release;
  const held = new Promise(resolve => { release = resolve; });
  t.after(() => release());
  const host = await realHost(t, { respond: async () => { await held; return { status: 200, body: { bullets: ["late"] } }; } });
  const peer = host.client();
  const accepted = await peer.delegate(subtask({ context: host.context() }));
  await until(() => host.specialist.observed.requests.length === 1, "the dispatch");
  const flagged = await peer.cancel(accepted);
  assert.deepEqual([flagged.state, flagged.cancel_requested, host.seen.at(-1).operation, host.seen.at(-1).status], ["dispatching", true, "cancel", 202]);
  const ended = await peer.wait(accepted);
  assert.deepEqual([ended.state, ended.cancel_requested, "result" in ended, "error" in ended], ["canceled", true, false, false]);
  assert.deepEqual((await peer.cancel(accepted.task_ref)).state, "canceled", "a terminal task is returned unchanged");
});

test("the default key names the subtask: context, capability and input, and nothing else", async t => {
  const host = await fakeHost(t, json => (json.operation === "delegate" ? { body: { ok: true, receipt: receipt() } } : { body: { ok: true, candidates: [] } }));
  const keyOf = async (changes, settings) => {
    await host.client(settings).delegate(subtask(changes));
    return host.requests.at(-1).json.request.idempotency_key;
  };
  const base = await keyOf();
  assert.match(base, /^auto\.1\.[a-f0-9]{64}$/);
  assert.equal(await keyOf({}, { retries: 0 }), base, "another client object, the same key");
  assert.equal(await keyOf({ input: { bullets: 1, text: "Alpha beta. Gamma delta." } }), base, "key order does not matter");
  assert.equal(await keyOf({ capability: { capability_id: "text.summarize-bullets", version_major: 1 } }), base);
  // Wording, limits and lists do not make a new subtask: the specialist gets the input only.
  assert.equal(await keyOf({ goal: "Another wording." }), base);
  assert.equal(await keyOf({ constraints: ["Short."], non_goals: ["No translation."], deadline_ms: 5000 }), base);
  const others = [
    await keyOf({ input: { text: "Alpha beta. Gamma delta.", bullets: 2 } }),
    await keyOf({ capability: "text.summarize-bullets@2" }),
    await keyOf({ capability: "text.summarize@1" }),
    await keyOf({ data_category: "public-text" }),
    await keyOf({ context: `ctx_${"e".repeat(22)}.${"d".repeat(64)}` }),
    await keyOf({ attempt: 2 }),
    await keyOf({ attempt: 99 }),
  ];
  assert.equal(new Set([base, ...others]).size, others.length + 1);
  assert.equal(await keyOf({ context: `ctx_${"c".repeat(22)}.${"f".repeat(64)}` }), base, "the context secret is not part of the key");
  assert.equal(await keyOf({ attempt: 1 }), base);
  assert.equal(await keyOf({ idempotency_key: "briefing-2026-11-30:1" }), "briefing-2026-11-30:1");

  // The request holds exactly what was named, as one canonical JSON text.
  await host.client().delegate(subtask({ constraints: ["Short."], deadline_ms: 5000 }));
  const sent = host.requests.at(-1);
  assert.deepEqual(sent.json, {
    operation: "delegate",
    request: {
      schema: "pritha-peer-delegation-request-v1", capability_ref: { capability_id: "text.summarize-bullets", version_major: 1 },
      goal: "Summarize the notes into one bullet.", inputs: [{ media_type: "application/json", data_category: "user-supplied-text", data: { text: "Alpha beta. Gamma delta.", bullets: 1 } }],
      constraints: ["Short."], deadline_ms: 5000, idempotency_key: base,
    },
  });
  assert.equal(sent.text, canonicalJson(sent.json));
  assert.deepEqual([sent.method, sent.url, sent.headers.authorization, sent.headers[CONTEXT_HEADER], sent.headers["content-type"]], ["POST", PEER_ROUTE, `Bearer ${TOKEN}`, CONTEXT, "application/json"]);
  // The other operations never carry the task context.
  await host.client().discover({ capability: CAPABILITY, goal: "Bullets." });
  assert.deepEqual([host.requests.at(-1).json, host.requests.at(-1).headers[CONTEXT_HEADER]], [{ operation: "discover", query: { capability_id: "text.summarize-bullets", version_major: 1, goal: "Bullets." } }, undefined]);
});

test("what cannot be a valid request is refused before anything is sent", async t => {
  const host = await fakeHost(t, () => ({ body: { ok: true, receipt: receipt() } }));
  const peer = host.client();
  const invalid = (changes, reason) => rejectsWith(peer.delegate(subtask(changes)), { code: "peer_input_invalid", retryable: false, reason });
  // An argument the client does not know cannot ride along, whatever it is called.
  for (const name of ["history", "memory", "caller_agent_id", "grant_id", "root_ref", "inputs", "token"]) await invalid({ [name]: "x" }, "unknown_field");
  await rejectsWith(peer.delegate("text"), { code: "peer_input_invalid", retryable: false, reason: "invalid:arguments" });
  await rejectsWith(peer.delegate(), { code: "peer_input_invalid", retryable: false, reason: "invalid:arguments" });
  for (const capability of [undefined, "text.summarize-bullets", "text.summarize-bullets@01", "Text@1", "text@1.0", { capability_id: "text.summarize-bullets" }, { capability_id: "text.summarize-bullets", version_major: 1, agent_id: "x" }, { capability_id: "text.summarize-bullets", version_major: "1" }]) await invalid({ capability }, "invalid:capability");
  for (const goal of [undefined, "", 7]) await invalid({ goal }, "invalid:goal");
  for (const category of [undefined, "", "User Text", 7]) await invalid({ data_category: category }, "invalid:data_category");
  for (const input of [undefined, null, "text", ["a"], new Map(), { at: new Date(0) }, { n: 1n }, { n: Number.NaN }, { gap: undefined }, { f() {} }]) await invalid({ input }, "invalid:input");
  for (const key of ["short", "has space-and-length", "-leading-dash", "x".repeat(129), 12345678]) await invalid({ idempotency_key: key }, "invalid:idempotency_key");
  for (const attempt of [0, 100, 1.5, "2", null]) await invalid({ attempt }, "invalid:attempt");
  await invalid({ idempotency_key: "explicit-key-1", attempt: 2 }, "invalid:attempt");
  await invalid({ constraints: [undefined] }, "invalid:request");
  for (const context of [undefined, null, ""]) await rejectsWith(peer.delegate(subtask({ context })), { code: "peer_authorization_denied", retryable: false, reason: "context_missing" });
  for (const context of [CONTEXT.slice(0, -1), `${CONTEXT}0`, CONTEXT.replace("ctx_", "root_"), CONTEXT.toUpperCase(), [CONTEXT], 7]) await rejectsWith(peer.delegate(subtask({ context })), { code: "peer_authorization_denied", retryable: false, reason: "context_invalid" });

  // One input part holds at most 16384 bytes of canonical JSON.
  const sized = bytes => ({ text: "x".repeat(bytes - Buffer.byteLength(canonicalJson({ text: "", bullets: 1 }))), bullets: 1 });
  assert.equal(Buffer.byteLength(canonicalJson(sized(16384))), 16384);
  await invalid({ input: sized(16385) }, "input_too_large");
  await invalid({ input: { text: "é".repeat(8190), bullets: 1 } }, "input_too_large");
  assert.equal(host.requests.length, 0, "nothing was sent so far");
  await peer.delegate(subtask({ input: sized(16384) }));
  assert.equal(host.requests.length, 1);
  // The whole request must fit the route's 40 KB.
  await invalid({ input: sized(16000), constraints: Array.from({ length: 8 }, (_, index) => `${index}${"c".repeat(3200)}`) }, "request_too_large");

  const other = { code: "peer_input_invalid", retryable: false };
  for (const task of [undefined, null, "", "abc", REF.toUpperCase(), `${REF}0`, { task_ref: 7 }, { task_ref: [REF] }, [REF], { ref: REF }]) {
    await rejectsWith(peer.get(task), { ...other, reason: "invalid:task_ref" });
    await rejectsWith(peer.cancel(task), { ...other, reason: "invalid:task_ref" });
    await rejectsWith(peer.wait(task), { ...other, reason: "invalid:task_ref" });
  }
  for (const timeoutMs of [0, -1, 1.5, 190001, "100"]) await rejectsWith(peer.wait(REF, { timeoutMs }), { ...other, reason: "invalid:timeout" });
  await rejectsWith(peer.discover({ capability: CAPABILITY, caller_agent_id: "x" }), { ...other, reason: "unknown_field" });
  await rejectsWith(peer.discover({ capability: "nope" }), { ...other, reason: "invalid:capability" });
  await rejectsWith(peer.discover({ capability: CAPABILITY, goal: undefined }), { ...other, reason: "invalid:request" });
  await rejectsWith(peer.describe({ capability: CAPABILITY, agent_id: SPECIALIST.agentId, grant_id: "x" }), { ...other, reason: "unknown_field" });
  await rejectsWith(peer.describe([]), { ...other, reason: "invalid:arguments" });
  assert.equal(host.requests.length, 1);

  const options = [{ retries: 6 }, { retries: -1 }, { retries: 1.5 }, { requestTimeoutMs: 99 }, { requestTimeoutMs: 30001 }, { retryDelayMs: 5001 }, { pollMs: 9 }, { waitGraceMs: 10001 }, { token: TOKEN }, { url: host.url }];
  for (const option of options) assert.throws(() => createPeerClient({ environment: host.environment, ...option }), { name: "PeerClientError", code: "peer_input_invalid", reason: "invalid:options" });
  assert.throws(() => createPeerClient([]), { code: "peer_input_invalid", reason: "invalid:options" });
});

test("the connection comes from the Start environment only; without it every operation reports that locally", async t => {
  const host = await fakeHost(t, json => (json.operation === "discover" ? { body: { ok: true, candidates: [] } } : { body: { ok: true, receipt: receipt() } }));
  const calls = [];
  const fetchImpl = (...args) => { calls.push(args); return fetch(...args); };
  const port = new URL(host.url).port;
  const environments = [
    {}, { PRITHA_PEER_URL: host.url }, { PRITHA_PEER_TOKEN: TOKEN },
    ...[`http://localhost:${port}${PEER_ROUTE}`, `http://127.0.0.2:${port}${PEER_ROUTE}`, `http://203.0.113.5:${port}${PEER_ROUTE}`, `http://example.com:${port}${PEER_ROUTE}`,
      `https://127.0.0.1:${port}${PEER_ROUTE}`, `http://127.0.0.1${PEER_ROUTE}`, `http://127.0.0.1:0${PEER_ROUTE}`, `http://127.0.0.1:65536${PEER_ROUTE}`, `http://127.0.0.1:99999${PEER_ROUTE}`,
      `http://127.0.0.1:${port}/api/child-model`, `http://127.0.0.1:${port}${PEER_ROUTE}/`, `http://127.0.0.1:${port}${PEER_ROUTE}?x=1`, `http://user@127.0.0.1:${port}${PEER_ROUTE}`,
      `http://127.0.0.1:${port}@example.com${PEER_ROUTE}`, ` ${host.url}`, 7, null].map(url => ({ PRITHA_PEER_URL: url, PRITHA_PEER_TOKEN: TOKEN })),
    ...[TOKEN.slice(1), `${TOKEN}0`, TOKEN.toUpperCase(), `Bearer ${TOKEN}`, "", 7, null].map(token => ({ PRITHA_PEER_URL: host.url, PRITHA_PEER_TOKEN: token })),
  ];
  const notConnected = { code: "peer_unavailable", retryable: true, reason: "not_connected" };
  for (const environment of environments) {
    const peer = createPeerClient({ environment, fetchImpl, ...FAST }); // creating a client never fails for this
    await rejectsWith(peer.discover({ capability: CAPABILITY }), notConnected);
    await rejectsWith(peer.describe({ agent_id: SPECIALIST.agentId, capability: CAPABILITY }), notConnected);
    await rejectsWith(peer.delegate(subtask()), notConnected);
    await rejectsWith(peer.get(REF), notConnected);
    await rejectsWith(peer.cancel(REF), notConnected);
    await rejectsWith(peer.wait(REF), notConnected);
    // Also before any argument is looked at: an agent started outside Pritha gets one answer.
    await rejectsWith(peer.delegate({ history: [] }), notConnected);
  }
  assert.equal(calls.length, 0);
  assert.equal(host.requests.length, 0);

  // By default the environment is the process's own, read at each call.
  const saved = { url: process.env.PRITHA_PEER_URL, token: process.env.PRITHA_PEER_TOKEN };
  const restore = () => { for (const [name, value] of [["PRITHA_PEER_URL", saved.url], ["PRITHA_PEER_TOKEN", saved.token]]) { if (value === undefined) delete process.env[name]; else process.env[name] = value; } };
  t.after(restore);
  delete process.env.PRITHA_PEER_URL;
  delete process.env.PRITHA_PEER_TOKEN;
  const own = createPeerClient({ fetchImpl, ...FAST });
  await rejectsWith(own.discover({ capability: CAPABILITY }), notConnected);
  Object.assign(process.env, host.environment);
  assert.deepEqual(await own.discover({ capability: CAPABILITY }), { candidates: [] });
  restore();

  // The token goes to that one address, as a bearer, and a redirect is not followed.
  assert.deepEqual(calls.map(([url, init]) => [url, init.method, init.redirect, init.headers.authorization]), [[host.url, "POST", "error", `Bearer ${TOKEN}`]]);
});

test("a typed refusal from the host is passed on unchanged and never sent again", async t => {
  const refusals = [
    [503, "peer_unavailable", true, "disabled"], [503, "peer_unavailable", true, "host_draining"], [500, "peer_unavailable", true, "internal"],
    [401, "peer_authorization_denied", false, "token_revoked"], [403, "peer_authorization_denied", false, "no_grant"], [403, "peer_authorization_denied", false, "proxied_request"],
    [429, "peer_busy", true, "caller_concurrency"], [429, "peer_budget_exhausted", false, "quota"], [409, "peer_idempotency_conflict", false, undefined],
    [409, "peer_evidence_stale", false, undefined], [400, "peer_input_invalid", false, "invalid:goal"], [413, "peer_input_invalid", false, "request_too_large"],
    [422, "peer_artifact_rejected", false, "result_expired"],
    // A code a newer host may add still arrives as a typed error.
    [418, "peer_future_code", false, "not_yet_known"],
  ];
  let next;
  const host = await fakeHost(t, () => refusal(...next));
  const peer = host.client({ retries: 5 });
  const operations = [() => peer.delegate(subtask()), () => peer.discover({ capability: CAPABILITY }), () => peer.describe({ agent_id: SPECIALIST.agentId, capability: CAPABILITY }), () => peer.get(REF), () => peer.cancel(REF), () => peer.wait(REF)];
  let expected = 0;
  for (const [index, entry] of refusals.entries()) {
    next = entry;
    const [, code, retryable, reason] = entry;
    const run = operations[index % operations.length];
    let thrown;
    await assert.rejects(run(), error => { thrown = error; return true; });
    assert.ok(thrown instanceof PeerClientError);
    assert.deepEqual({ code: thrown.code, retryable: thrown.retryable, reason: thrown.reason }, { code, retryable, reason });
    assert.equal("idempotency_key" in thrown, false, "only an unknown delivery names the key to keep");
    assert.equal(host.requests.length, ++expected, `${code} was sent once`);
  }
});

test("an answer that cannot be read is no answer: the same request is sent a bounded number of times, then the delivery is unknown", async t => {
  const other = await fakeHost(t, () => ({ body: { ok: true, receipt: receipt() } }));
  const ok = body => ({ body: { ok: true, ...body } });
  const cases = [
    ["closed connection", "delegate", () => "drop"],
    ["an HTML error page", "delegate", () => ({ status: 502, body: "<html>Bad gateway</html>", headers: { "content-type": "text/html" } })],
    ["JSON that is not an object", "delegate", () => ({ body: "[]" })],
    ["a truncated document", "delegate", () => ({ body: '{"ok":true,"receipt":' })],
    // Valid JSON once decoded leniently: only a strict decoder refuses the stray byte.
    ["bytes that are not UTF-8", "delegate", () => ({ body: Buffer.from(JSON.stringify({ ok: true, receipt: receipt({ descriptor_revision: "sha256:\u00a7" }) }), "latin1") })],
    ["neither ok nor refused", "delegate", () => ({ body: { receipt: receipt() } })],
    ["success with a failure status", "delegate", () => ({ status: 500, ...ok({ receipt: receipt() }) })],
    ["202 for anything but cancel", "delegate", () => ({ status: 202, ...ok({ receipt: receipt() }) })],
    ["202 for get", "get", () => ({ status: 202, ...ok({ result: resultDocument("dispatching") }) })],
    ["a refusal with a success status", "delegate", () => ({ status: 200, body: { ok: false, error: peerErrorDocument("peer_busy", true) } })],
    ["a refusal without an error document", "delegate", () => ({ status: 503, body: { ok: false } })],
    ["an error of another schema", "delegate", () => ({ status: 503, body: { ok: false, error: { ...peerErrorDocument("peer_unavailable", true), schema: "other-error-v1" } } })],
    ["an error code outside the peer namespace", "delegate", () => ({ status: 503, body: { ok: false, error: peerErrorDocument("provider_unavailable", true) } })],
    ["an error without retryable", "delegate", () => ({ status: 503, body: { ok: false, error: { schema: "pritha-peer-error-v1", code: "peer_unavailable" } } })],
    ["an error whose reason is free text", "delegate", () => ({ status: 503, body: { ok: false, error: peerErrorDocument("peer_unavailable", true, "The host at 127.0.0.1 is down") } })],
    ["no receipt", "delegate", () => ok({})],
    ["a receipt of another schema", "delegate", () => ok({ receipt: receipt({ schema: "pritha-peer-receipt-v2" }) })],
    ["a receipt without a task", "delegate", () => ok({ receipt: receipt({ task_ref: undefined }) })],
    ["a receipt whose task is not a reference", "delegate", () => ok({ receipt: receipt({ task_ref: [REF] }) })],
    ["a receipt in an unknown state", "delegate", () => ok({ receipt: receipt({ state: "reserved" }) })],
    ["a receipt without a deadline", "delegate", () => ok({ receipt: receipt({ deadline_at: "soon" }) })],
    ["a receipt with a numeric deadline", "delegate", () => ok({ receipt: receipt({ deadline_at: 2026 }) })],
    ["a receipt without created", "delegate", () => ok({ receipt: receipt({ created: "yes" }) })],
    ["a receipt with a malformed error", "delegate", () => ok({ receipt: receipt({ state: "rejected", error: { code: "peer_busy" } }) })],
    ["no result", "get", () => ok({})],
    ["a result of another schema", "get", () => ok({ result: resultDocument("completed", { schema: "pritha-peer-result-v2" }) })],
    ["a result for another task", "get", () => ok({ result: resultDocument("completed", { task_ref: "b".repeat(64) }) })],
    ["a result in an unknown state", "cancel", () => ok({ result: resultDocument("paused") })],
    ["a completed task without a result", "get", () => ok({ result: resultDocument("dispatching", { state: "completed" }) })],
    ["a completed task whose result is not an object", "get", () => ok({ result: resultDocument("completed", { result: "text" }) })],
    ["a result with a malformed error", "get", () => ok({ result: resultDocument("failed", { error: "peer_executor_error" }) })],
    ["candidates that are not a list", "discover", () => ok({ candidates: {} })],
    ["more candidates than the host ever returns", "discover", () => ok({ candidates: [{}, {}, {}, {}] })],
    ["a candidate that is not an object", "discover", () => ok({ candidates: ["agent"] })],
    ["an empty answer with a malformed error", "discover", () => ok({ candidates: [], error: "peer_no_match" })],
    ["no descriptor", "describe", () => ok({ pinned: true })],
    ["a descriptor without the pin flag", "describe", () => ok({ descriptor: {} })],
    ["an answer larger than any real one", "discover", () => ok({ candidates: [], padding: "x".repeat(262144) })],
    ["a redirect", "delegate", () => ({ status: 307, headers: { location: other.url }, body: {} })],
  ];
  let respond;
  const host = await fakeHost(t, (...args) => respond(...args));
  const peer = host.client({ retries: 2 });
  const run = { delegate: () => peer.delegate(subtask()), get: () => peer.get(REF), cancel: () => peer.cancel(REF), discover: () => peer.discover({ capability: CAPABILITY }), describe: () => peer.describe({ agent_id: SPECIALIST.agentId, capability: CAPABILITY }) };
  for (const [name, operation, answer] of cases) {
    respond = answer;
    host.requests.length = 0;
    await rejectsWith(run[operation](), { code: "peer_delivery_unknown", retryable: true, reason: "no_response" }).catch(error => { throw new Error(`${name}: ${error.message}`, { cause: error }); });
    assert.equal(host.requests.length, 3, `${name}: one send and two retries`);
    assert.equal(new Set(host.requests.map(entry => entry.text)).size, 1, `${name}: the same bytes each time`);
  }
  assert.equal(other.requests.length, 0, "a redirect was not followed, so the request and its token went nowhere else");

  // The bound is the setting: none, or five retries.
  respond = () => "drop";
  for (const retries of [0, 5]) {
    host.requests.length = 0;
    await rejectsWith(host.client({ retries }).delegate(subtask()), { code: "peer_delivery_unknown", retryable: true, reason: "no_response" });
    assert.equal(host.requests.length, retries + 1);
  }
  // A host that never answers is cut off by the request timeout.
  respond = () => "hang";
  host.requests.length = 0;
  const started = Date.now();
  await rejectsWith(host.client({ retries: 1, requestTimeoutMs: 100 }).get(REF), { code: "peer_delivery_unknown", retryable: true, reason: "no_response" });
  assert.equal(host.requests.length, 2);
  assert.ok(Date.now() - started < 1500, "two requests of 100 ms");

  // The first readable answer ends the retries.
  let count = 0;
  respond = () => (++count < 3 ? "drop" : { body: { ok: true, receipt: receipt({ created: false }) } });
  host.requests.length = 0;
  assert.equal((await peer.delegate(subtask())).created, false);
  assert.equal(host.requests.length, 3);
  // Valid documents of every kind are accepted, a pending cancel with its 202 too.
  respond = json => (json.operation === "cancel" ? { status: 202, ...ok({ result: resultDocument("dispatching", { cancel_requested: true }) }) }
    : json.operation === "describe" ? ok({ descriptor: { descriptor_revision: "sha256:x" }, pinned: false })
      : json.operation === "discover" ? ok({ candidates: [{}, {}, {}] }) : ok({ result: resultDocument("rejected", { error: peerErrorDocument("peer_busy", true, "provider_busy") }) }));
  assert.equal((await peer.cancel(REF)).cancel_requested, true);
  assert.deepEqual(await peer.describe({ agent_id: SPECIALIST.agentId, capability: CAPABILITY }), { descriptor: { descriptor_revision: "sha256:x" }, pinned: false });
  assert.equal((await peer.discover({ capability: CAPABILITY })).candidates.length, 3);
  assert.deepEqual((await peer.get(REF)).error, peerErrorDocument("peer_busy", true, "provider_busy"));
});

test("wait polls until the task is terminal or its time is up", async t => {
  let respond;
  const host = await fakeHost(t, (...args) => respond(...args));
  const peer = host.client({ retries: 5 });
  const answer = (state, changes) => ({ body: { ok: true, result: resultDocument(state, changes) } });
  const gets = () => host.requests.length;
  const reset = script => { host.requests.length = 0; respond = script; };

  // Not terminal three times, then the result.
  reset((_json, _entry, index) => answer(index < 3 ? (index ? "dispatching" : "admitted") : "completed"));
  const done = await peer.wait(receipt());
  assert.deepEqual([done.state, done.result, gets()], ["completed", docs.result.result, 4]);
  assert.deepEqual(host.requests.map(entry => entry.json), Array(4).fill({ operation: "get", task_ref: REF }));
  // Every terminal state ends the wait at once, also for a bare reference and for a result document.
  for (const state of TERMINAL_PEER_STATES) {
    reset(() => answer(state));
    assert.equal((await peer.wait(state === "failed" ? REF : state === "canceled" ? resultDocument("dispatching") : receipt())).state, state);
    assert.equal(gets(), 1, state);
  }
  assert.deepEqual([PEER_STATES.filter(state => !TERMINAL_PEER_STATES.includes(state)), TERMINAL_PEER_STATES.every(state => PEER_STATES.includes(state))], [["admitted", "dispatching"], true]);

  // The time is the receipt's deadline plus the grace: the last document comes back as it is.
  reset(() => answer("dispatching"));
  let started = Date.now();
  const late = await peer.wait(receipt({ deadline_at: new Date(started + 200).toISOString() }));
  let elapsed = Date.now() - started;
  assert.equal(late.state, "dispatching");
  assert.ok(elapsed >= 290 && elapsed < 1500, `deadline 200 ms and grace 100 ms, waited ${elapsed} ms`);
  assert.ok(gets() >= 4 && gets() <= 14, `polled ${gets()} times with a growing interval`);
  // A deadline already past still gets one reading.
  reset(() => answer("dispatching"));
  assert.equal((await peer.wait(receipt({ deadline_at: new Date(Date.now() - 60000).toISOString() }))).state, "dispatching");
  assert.equal(gets(), 1);
  // An explicit timeout shortens the wait, and the deadline shortens a longer timeout.
  reset(() => answer("admitted"));
  started = Date.now();
  assert.equal((await peer.wait(receipt(), { timeoutMs: 150 })).state, "admitted");
  elapsed = Date.now() - started;
  assert.ok(elapsed >= 140 && elapsed < 1500, `timeout 150 ms, waited ${elapsed} ms`);
  started = Date.now();
  await peer.wait(receipt({ deadline_at: new Date(started + 100).toISOString() }), { timeoutMs: 60000 });
  assert.ok(Date.now() - started < 1500);
  started = Date.now();
  await peer.wait(REF, { timeoutMs: 120 });
  elapsed = Date.now() - started;
  assert.ok(elapsed >= 110 && elapsed < 1500, `a bare reference waits for its timeout, waited ${elapsed} ms`);

  // Polls without an answer are tried again within the time, each sent once.
  reset((_json, _entry, index) => (index < 3 ? "drop" : answer("completed")));
  started = Date.now();
  assert.equal((await host.client({ retries: 5, retryDelayMs: 400 }).wait(receipt())).state, "completed");
  assert.equal(gets(), 4);
  assert.ok(Date.now() - started < 350, "no inner retries with their delay: the polling is the retry");
  // When the time ends on such a poll the delivery is unknown, even after an earlier reading.
  reset((_json, _entry, index) => (index === 0 ? answer("dispatching") : "drop"));
  await rejectsWith(peer.wait(receipt({ deadline_at: new Date(Date.now() + 150).toISOString() })), { code: "peer_delivery_unknown", retryable: true, reason: "no_response" });
  assert.ok(gets() >= 3);
  // A host that hangs cannot hold the wait past its time.
  reset(() => "hang");
  started = Date.now();
  await rejectsWith(peer.wait(REF, { timeoutMs: 200 }), { code: "peer_delivery_unknown", retryable: true, reason: "no_response" });
  assert.ok(Date.now() - started < 1500, "the request timeout shrinks to the remaining time");

  // A typed refusal ends the wait at once.
  reset(() => refusal(401, "peer_authorization_denied", false, "token_revoked"));
  await rejectsWith(peer.wait(receipt(), { timeoutMs: 300 }), { code: "peer_authorization_denied", retryable: false, reason: "token_revoked" });
  assert.equal(gets(), 1);

  // The caller's own abort stops the polling promptly, and nothing is canceled on the host.
  reset(() => answer("dispatching"));
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 80);
  started = Date.now();
  await rejectsWith(peer.wait(receipt(), { signal: controller.signal }), { code: "peer_delivery_unknown", retryable: true, reason: "aborted" });
  assert.ok(Date.now() - started < 1000);
  assert.ok(host.requests.every(entry => entry.json.operation === "get"));
  // An abort also ends the retries of a single request.
  reset(() => "drop");
  const second = new AbortController();
  second.abort();
  await rejectsWith(host.client({ retries: 5, retryDelayMs: 1000 }).delegate(subtask(), { signal: second.signal }), { code: "peer_delivery_unknown", retryable: true, reason: "aborted" });
  assert.equal(gets(), 0);
  // Nothing is sent for a call that is already aborted, whatever the transport does with the signal.
  let transported = 0;
  const deaf = createPeerClient({ environment: host.environment, ...FAST, fetchImpl: (url, init) => { transported++; return fetch(url, { ...init, signal: undefined }); } });
  await rejectsWith(deaf.get(REF, { signal: second.signal }), { code: "peer_delivery_unknown", retryable: true, reason: "aborted" });
  assert.equal(transported, 0);
  // An abort during the last allowed send is reported as an abort.
  reset(() => "hang");
  const during = new AbortController();
  setTimeout(() => during.abort(), 50);
  started = Date.now();
  await rejectsWith(host.client({ retries: 0 }).get(REF, { signal: during.signal }), { code: "peer_delivery_unknown", retryable: true, reason: "aborted" });
  assert.ok(Date.now() - started < 1000, "the request in flight was cut, not left to its 2 s timeout");
  reset(() => "drop");
  const third = new AbortController();
  setTimeout(() => third.abort(), 50);
  started = Date.now();
  let aborted;
  await assert.rejects(host.client({ retries: 5, retryDelayMs: 1000 }).delegate(subtask(), { signal: third.signal }), error => { aborted = error; return true; });
  assert.deepEqual([aborted.code, aborted.reason, typeof aborted.idempotency_key], ["peer_delivery_unknown", "aborted", "string"]);
  assert.ok(Date.now() - started < 900 && gets() === 1, "the retry delay did not run out");
});

test("the token, the address and the task context never reach an error or the console", async t => {
  const host = await fakeHost(t, () => "drop");
  const secrets = [TOKEN, host.url, new URL(host.url).port, CONTEXT, CONTEXT.split(".")[1]];
  const written = [];
  const originals = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug, trace: console.trace, out: process.stdout.write, err: process.stderr.write };
  const restore = () => { Object.assign(console, { log: originals.log, info: originals.info, warn: originals.warn, error: originals.error, debug: originals.debug, trace: originals.trace }); process.stdout.write = originals.out; process.stderr.write = originals.err; };
  t.after(restore);
  for (const name of ["log", "info", "warn", "error", "debug", "trace"]) console[name] = (...args) => { written.push(util.format(...args)); };
  process.stdout.write = function write(chunk, ...rest) { written.push(String(chunk)); return originals.out.call(this, chunk, ...rest); };
  process.stderr.write = function write(chunk, ...rest) { written.push(String(chunk)); return originals.err.call(this, chunk, ...rest); };

  // A transport failure that names everything, as a real one can name the address.
  const leaky = () => { throw Object.assign(new Error(`connect ECONNREFUSED ${host.url} Bearer ${TOKEN} ${CONTEXT}`), { cause: { address: host.url, token: TOKEN } }); };
  const errors = [];
  const collect = async promise => { await assert.rejects(promise, error => { errors.push(error); return true; }); };
  for (const peer of [host.client({ retries: 1 }), createPeerClient({ environment: host.environment, fetchImpl: leaky, ...FAST, retries: 1 })]) {
    await collect(peer.delegate(subtask()));
    await collect(peer.discover({ capability: CAPABILITY }));
    await collect(peer.get(REF));
    await collect(peer.wait(REF, { timeoutMs: 50 }));
  }
  await collect(createPeerClient({ environment: { PRITHA_PEER_URL: host.url, PRITHA_PEER_TOKEN: `${TOKEN}0` }, ...FAST }).get(REF));
  await collect(host.client().delegate(subtask({ context: `${CONTEXT}0` })));
  restore();

  assert.equal(errors.length, 10);
  for (const error of errors) {
    assert.ok(error instanceof PeerClientError);
    assert.equal(error.cause, undefined);
    const shown = [util.inspect(error, { depth: null, showHidden: true }), String(error.stack), JSON.stringify(error), ...Object.getOwnPropertyNames(error).map(name => String(error[name]))].join("\n");
    for (const secret of secrets) assert.equal(shown.includes(secret), false, `an error shows ${secrets.indexOf(secret)}`);
  }
  for (const secret of secrets) assert.equal(written.some(text => text.includes(secret)), false);
  // The client has no output channel at all, and reads the process environment in one place.
  const source = fs.readFileSync(clientPath, "utf8");
  assert.doesNotMatch(source, /console\s*\.|process\s*\.\s*(stdout|stderr|emitWarning)|node:(fs|child_process|net|http|worker_threads)|\bwriteFile|\bappendFile/);
  assert.equal(source.match(/process\.env/g).length, 1);
});

test("the task context is read from the served request, and only a well-formed one", () => {
  assert.equal(TASK_CONTEXT_HEADER, CONTEXT_HEADER);
  // A Node request's headers object, and a Headers instance.
  assert.equal(taskContextFrom({ [CONTEXT_HEADER]: CONTEXT, "content-type": "application/json" }), CONTEXT);
  assert.equal(taskContextFrom(new Headers({ "X-Pritha-Task-Context": CONTEXT })), CONTEXT);
  assert.equal(taskContextFrom(new Request("http://127.0.0.1:1/brief", { headers: { [CONTEXT_HEADER]: CONTEXT } }).headers), CONTEXT);
  const absent = [undefined, null, {}, new Headers(), "text", 7, { [CONTEXT_HEADER]: [CONTEXT, CONTEXT] }, { [CONTEXT_HEADER]: [CONTEXT] }, { [CONTEXT_HEADER]: `${CONTEXT} ` }, { [CONTEXT_HEADER]: CONTEXT.slice(0, -1) },
    { [CONTEXT_HEADER]: `${CONTEXT}, ${CONTEXT}` }, new Headers({ [CONTEXT_HEADER]: "ctx_short.00" }), { "X-Pritha-Task-Context": CONTEXT }, { get() { throw new Error("boom"); } }];
  for (const headers of absent) assert.equal(taskContextFrom(headers), null);
});

test("the peer client's source list is this one file, complete on its own, and the model sources are untouched", async t => {
  const files = peerClientSourceFiles();
  assert.deepEqual(files.map(file => file.path), ["scripts/lib/peer-client.mjs"]);
  assert.equal(files[0].content, fs.readFileSync(clientPath, "utf8"));
  // Every import of a listed file is a Node built-in or another listed file.
  for (const file of files) {
    const specifiers = [...file.content.matchAll(/\bfrom\s*["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)|\bimport\s*["']([^"']+)["']/g)].map(match => match[1] || match[2] || match[3]);
    assert.ok(specifiers.length >= 1);
    for (const specifier of specifiers) {
      const listed = !specifier.startsWith("node:") && files.some(item => item.path === path.posix.join(path.posix.dirname(file.path), specifier));
      assert.ok(specifier.startsWith("node:") || listed, `${file.path} imports ${specifier}`);
    }
    assert.doesNotMatch(file.content, /\brequire\s*\(|import\.meta/);
  }
  assert.deepEqual(childModelSourceFiles().map(file => file.path), [
    "scripts/lib/child-model-client.mjs", "scripts/lib/child-provider-configuration.mjs", "scripts/lib/provider-http.mjs", "scripts/claude/messages-client.mjs", "scripts/claude/stream-state.mjs",
  ]);

  // Copied alone into an empty project, the client works.
  const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pritha-peer-client-")));
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(project, file.path)), { recursive: true });
    fs.writeFileSync(path.join(project, file.path), file.content);
  }
  const copied = await import(pathToFileURL(path.join(project, "scripts/lib/peer-client.mjs")).href);
  assert.deepEqual(Object.keys(copied).sort(), ["PEER_STATES", "PeerClientError", "TASK_CONTEXT_HEADER", "TERMINAL_PEER_STATES", "createPeerClient", "taskContextFrom"]);
  const host = await fakeHost(t, () => ({ body: { ok: true, receipt: receipt() } }));
  const accepted = await copied.createPeerClient({ environment: host.environment, ...FAST }).delegate(subtask());
  assert.deepEqual([accepted.task_ref, host.requests.length], [REF, 1]);
});
