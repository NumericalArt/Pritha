// Agent communication inside the Control Center process: the peer token an
// eligible caller gets at Start, the task context added to a host-routed
// request for such a caller, the two child-facing HTTP handlers (the native
// interface and its A2A 1.0 binding), and the usage meter over the model broker.
//
// Nothing here is active for an agent unless all of this holds: the user
// turned the host switch on, the agent's accepted Contract declares the role
// `client` or `both`, and the user issued it an active grant. For every other
// agent Start, Stop and interaction requests stay exactly as they were, and no
// state is created.
import path from "node:path";
import { ExecutionCoordinator } from "../lib/execution-coordinator.mjs";
import { readChildModelUsage } from "../lib/child-model-usage.mjs";
import { readAgentResultReadinessAsync } from "../agents-mother/result-readiness-async.mjs";
import { resolvePrithaRoot, resolvePrithaStateRoot } from "../lib/paths.mjs";
import { PeerError, peerError, peerErrorDocument } from "./contracts.mjs";
import { activeGrants, contractCommunicationMode } from "./directory.mjs";
import { CONTEXT_HEADER, hostSwitch, issuePeerToken, listGrants, mintTaskContext, revokePeerToken, verifyPeerToken } from "./policy.mjs";
import { createCommunicator } from "./service.mjs";
import { MAX_REQUEST_BYTES, createLocalTransport, statusFor } from "./adapters/local.mjs";
import { createA2aTransport } from "./adapters/a2a.mjs";

export const PEER_ROUTE = "/api/agent-communication";
/** The A2A route of a provider agent is this path and its agent ID. */
export const A2A_ROUTE = "/api/a2a";
/** A card request may run for 185 s; its context lives a little longer. */
export const INTERACTION_CONTEXT_TTL_MS = 200000;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
/** The socket addresses of a connection that never left this machine. */
const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
/** Headers that only something between the child and the host adds. */
const PROXY_HEADERS = new Set(["forwarded", "x-real-ip", "via", "origin"]);
const NO_STORE = Object.freeze({ "cache-control": "no-store" });

/** Survives module reloads of the server bundle: one host per state root. */
const hosts = () => (globalThis.__prithaCommunicationHosts ||= new Map());
const counters = () => (globalThis.__prithaCommunicationInteractions ||= new Map());

/** Result readiness as the Control Center reads it everywhere: in a bounded
 * child process, never on the server's own event loop, and always for the
 * selected instance. `readResultReadiness` replaces the reader in tests. */
function serverReadiness(options) {
  const reader = options.readResultReadiness || readAgentResultReadinessAsync;
  return (agent, ctx) => reader(agent.agentId, { root: ctx.root, codeRoot: ctx.root, stateRoot: ctx.stateRoot, ...(ctx.agentParent ? { agentParent: ctx.agentParent } : {}) });
}

function instance(options = {}) {
  const root = path.resolve(options.root || resolvePrithaRoot());
  return { readiness: serverReadiness(options), ...options, root, stateRoot: resolvePrithaStateRoot({ ...options, root }) };
}
const reportInternal = error => console.error("[agent-communication] internal error:", error?.code || error?.name || "error");

/** Host-proxied product requests per agent, so the usage meter can tell when
 * a specialist served someone else during a delegation. */
function interactionCounter(stateRoot, agentId) {
  const key = `${stateRoot}\n${agentId}`;
  if (!counters().has(key)) counters().set(key, { active: 0, started: 0 });
  return counters().get(key);
}

/** Usage of one delegation as the difference of the specialist's broker
 * totals. It is known only when nothing else can have used the connection in
 * between: no other request in flight, no host-proxied request to the same
 * agent, the same connection, and no use the broker itself could not measure. */
export function brokerUsageMeter({ readUsage, interactions }) {
  return {
    begin(provider) {
      const usage = readUsage(provider), counter = interactions(provider);
      if (!usage || usage.active || counter.active > 0) return null;
      return { provider, usage, started: counter.started };
    },
    end(handle) {
      const after = readUsage(handle.provider), counter = interactions(handle.provider);
      const known = Boolean(after) && !after.active && after.createdAt === handle.usage.createdAt && after.unknown === handle.usage.unknown
        && after.tokens >= handle.usage.tokens && counter.active === 0 && counter.started === handle.started;
      return known ? { tokens: after.tokens - handle.usage.tokens, known: true } : { tokens: 0, known: false };
    },
  };
}

/** The communicator of this instance, created on first use. */
export function communicationHost(options = {}) {
  const ctx = instance(options);
  const existing = hosts().get(ctx.stateRoot);
  if (existing) return existing;
  const coordinator = options.coordinator || new ExecutionCoordinator({ stateRoot: ctx.stateRoot });
  const onInternalError = options.onInternalError || reportInternal;
  const usageMeter = options.usageMeter || brokerUsageMeter({
    readUsage: agentId => readChildModelUsage({ root: ctx.root, stateRoot: ctx.stateRoot, agentId }),
    interactions: agentId => interactionCounter(ctx.stateRoot, agentId),
  });
  const scoped = { ...ctx, coordinator };
  const communicator = createCommunicator({ ...scoped, usageMeter, onInternalError });
  const host = {
    ctx: scoped, coordinator, communicator, onInternalError,
    transport: createLocalTransport(communicator, { onInternalError }),
    a2a: createA2aTransport(communicator, { ...scoped, onInternalError }),
    async close() {
      await communicator.idle();
      hosts().delete(ctx.stateRoot);
      if (!options.coordinator) coordinator.close();
    },
  };
  hosts().set(ctx.stateRoot, host);
  return host;
}

export async function closeCommunicationHost(options = {}) {
  await hosts().get(instance(options).stateRoot)?.close();
}

/** Whether an agent may delegate now, and if not, the first reason. */
export function callerEligibility(agentId, options = {}) {
  const ctx = instance(options);
  if (typeof agentId !== "string" || !agentId) return { eligible: false, reason: "identity" };
  if (!hostSwitch(ctx).enabled) return { eligible: false, reason: "switch_off" };
  const mode = contractCommunicationMode(agentId, ctx);
  if (mode !== "client" && mode !== "both") return { eligible: false, reason: "contract_mode" };
  const nowIso = new Date(ctx.now ?? Date.now()).toISOString();
  if (!activeGrants(listGrants(ctx), nowIso).some(grant => grant.caller_agent_id === agentId)) return { eligible: false, reason: "no_active_grant" };
  return { eligible: true, reason: null };
}

/** Start: the environment that lets an eligible caller reach the host, with a
 * fresh token. For any other agent it is empty, and an earlier token is revoked. */
export function peerStartEnvironment({ agentId, port }, options = {}) {
  const ctx = instance(options);
  if (!callerEligibility(agentId, ctx).eligible) { revokePeerAccess(agentId, ctx); return {}; }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("communication_port_invalid");
  return { PRITHA_PEER_URL: `http://127.0.0.1:${port}${PEER_ROUTE}`, PRITHA_PEER_TOKEN: issuePeerToken({ agent_id: agentId }, ctx) };
}

/** Stop and a failed Start: the agent's token stops working. */
export function revokePeerAccess(agentId, options = {}, expectedToken) {
  try { return revokePeerToken(agentId, instance(options), expectedToken); } catch { return false; }
}

/** The header value for a host-routed request to an eligible caller, or null.
 * A failure here never fails the request: the caller then cannot delegate and
 * answers with its declared fallback. */
export function interactionTaskContext(agentId, options = {}) {
  if (!callerEligibility(agentId, options).eligible) return null;
  const host = communicationHost(options);
  try { return mintTaskContext({ caller_agent_id: agentId, ttl_ms: INTERACTION_CONTEXT_TTL_MS }, host.ctx)?.header ?? null; }
  catch (error) { host.onInternalError(error); return null; }
}

/** Marks a host-proxied product request to an agent; call the result when it ends. */
export function trackInteraction(agentId, options = {}) {
  if (typeof agentId !== "string" || !agentId) return () => {};
  const counter = interactionCounter(instance(options).stateRoot, agentId);
  counter.active++; counter.started++;
  let ended = false;
  return () => { if (!ended) { ended = true; counter.active--; } };
}

// ---------------------------------------------------------------------------
// The child-facing HTTP handlers.

const loopbackAuthority = value => { try { return LOOPBACK.has(new URL(`http://${value}`).hostname); } catch { return false; } };

/** A child calls the host directly on loopback. Anything that came through a
 * proxy, Tailscale serve or a browser page is not a child.
 *
 * The web server notes on every request where it came from: Next.js sets
 * `x-forwarded-for`, `-host`, `-proto` and `-port` itself when nothing in front
 * of it did. So their presence says nothing; their values do. For a child they
 * read: from a loopback address, for a loopback host, over plain HTTP. A
 * forwarder adds the address it forwards for, so a list with any other address
 * is a forwarded request. The port is not judged: it names no party. */
function notDirect(request) {
  for (const [name] of request.headers) if (PROXY_HEADERS.has(name) || name.startsWith("tailscale-")) return true;
  let url;
  try { url = new URL(request.url); } catch { return true; }
  if (!LOOPBACK.has(url.hostname)) return true;
  const from = request.headers.get("x-forwarded-for");
  if (from !== null && !from.split(",").every(address => LOOPBACK_ADDRESSES.has(address.trim()))) return true;
  if ((request.headers.get("x-forwarded-proto") ?? "http") !== "http") return true;
  return ["host", "x-forwarded-host"].some(name => request.headers.has(name) && !loopbackAuthority(request.headers.get(name)));
}

async function boundedText(request) {
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks = [];
  let bytes = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > MAX_REQUEST_BYTES) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** The peer token of a request and the caller it stands for, or the refusal.
 * An unknown token is refused before the communicator is even created. */
function authenticate(request, options, refuse) {
  const token = request.headers.get("authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  if (!token) return { refusal: refuse(401, peerError("peer_authorization_denied", "token_invalid")) };
  try { return { token, caller: verifyPeerToken(token, instance(options)).caller_agent_id }; }
  catch (error) {
    if (error instanceof PeerError) return { refusal: refuse(statusFor(error), error) };
    reportInternal(error);
    return { refusal: refuse(500, peerError("peer_unavailable", "internal")) };
  }
}

/** `POST /api/agent-communication`: bearer peer token, optional task-context
 * header, JSON body up to 40 KB. Every answer is a JSON document; a failure
 * carries one `pritha-peer-error-v1` and nothing else. */
export async function servePeerHttpRequest(request, options = {}) {
  const refuse = (status, error) => Response.json({ ok: false, error: peerErrorDocument(error) }, { status, headers: NO_STORE });
  if (notDirect(request)) return refuse(403, peerError("peer_authorization_denied", "proxied_request"));
  if (request.method !== "POST") return refuse(405, peerError("peer_input_invalid", "method"));
  const { token, refusal } = authenticate(request, options, refuse);
  if (refusal) return refusal;
  const body = await boundedText(request);
  if (body === null) return refuse(413, peerError("peer_input_invalid", "request_too_large"));
  const answer = await communicationHost(options).transport({ token, contextHeader: request.headers.get(CONTEXT_HEADER) ?? undefined, body });
  return Response.json(answer.body, { status: answer.status, headers: NO_STORE });
}

/** `GET` and `POST /api/a2a/<agent>`: the A2A 1.0 binding of one provider
 * agent, `options.agent`. `GET` answers its private Agent Card, `POST` one
 * JSON-RPC request. The caller is the same as on the native route: a child on
 * loopback with its peer token, and for a delegation its task-context header.
 * A refusal of the route itself (not direct, no token, no such agent for this
 * caller, too large) is an HTTP status with one `pritha-peer-error-v1`; every
 * JSON-RPC answer, an error too, is a 200. */
export async function serveA2aHttpRequest(request, options = {}) {
  const refuse = (status, error) => Response.json({ ok: false, error: peerErrorDocument(error) }, { status, headers: { ...NO_STORE, ...(status === 401 ? { "www-authenticate": "Bearer" } : {}) } });
  if (notDirect(request)) return refuse(403, peerError("peer_authorization_denied", "proxied_request"));
  if (request.method !== "GET" && request.method !== "POST") return refuse(405, peerError("peer_input_invalid", "method"));
  const { token, caller, refusal } = authenticate(request, options, refuse);
  if (refusal) return refusal;
  const { a2a, onInternalError } = communicationHost(options);
  let record;
  try { record = a2a.provider(caller, options.agent); }
  catch (error) { onInternalError(error); return refuse(500, peerError("peer_unavailable", "internal")); }
  if (!record) return refuse(404, peerError("peer_no_match"));
  const url = new URL(request.url);
  let answer;
  if (request.method === "GET") {
    // The card names this route as the caller reached it: the web server may call itself by another
    // loopback name in `request.url`. Both are loopback names here; only the host and the port are taken.
    const host = request.headers.get("host");
    const authority = host === null ? url.host : new URL(`http://${host}`).host;
    answer = await a2a.card({ token, record, url: `${url.protocol}//${authority}${url.pathname}` });
  } else {
    const body = await boundedText(request);
    if (body === null) return refuse(413, peerError("peer_input_invalid", "request_too_large"));
    // The two A2A service parameters. The version may also be a query parameter.
    const version = request.headers.get("a2a-version") ?? url.searchParams.get("A2A-Version") ?? "";
    const extensions = (request.headers.get("a2a-extensions") ?? "").split(",").map(item => item.trim());
    answer = await a2a.rpc({ token, record, contextHeader: request.headers.get(CONTEXT_HEADER) ?? undefined, version, extensions, body });
  }
  return Response.json(answer.body, { status: answer.status, headers: { ...NO_STORE, ...answer.headers } });
}
