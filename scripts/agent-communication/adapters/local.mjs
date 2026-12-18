// In-process transport: the wire shape of the child-facing native interface
// without HTTP. The native route (S8) and tests call `handle` with the bearer
// peer token, the task-context header and the JSON body; the answer is a
// status and a JSON body. Every failure is a `pritha-peer-error-v1` document
// with a fixed message, so no payload, path or stack reaches a caller.
import { parseBoundedJson } from "../../lib/bounded-json.mjs";
import { PeerError, peerError, peerErrorDocument } from "../contracts.mjs";

export const MAX_REQUEST_BYTES = 40960;
export const OPERATIONS = Object.freeze(["discover", "describe", "delegate", "get", "cancel"]);
const FIELDS = { discover: ["query"], describe: ["query"], delegate: ["request"], get: ["task_ref"], cancel: ["task_ref"] };
const STATUS = Object.freeze({
  peer_input_invalid: 400, peer_authorization_denied: 403, peer_no_match: 404,
  peer_idempotency_conflict: 409, peer_version_mismatch: 409, peer_evidence_stale: 409,
  peer_artifact_rejected: 422, peer_budget_exhausted: 429, peer_busy: 429, peer_unavailable: 503,
});

export function statusFor(error) {
  if (error.code === "peer_authorization_denied" && ["token_invalid", "token_revoked", "contract_changed"].includes(error.reason)) return 401;
  return STATUS[error.code] || 500;
}

function parseBody(body) {
  let value = body;
  if (typeof body === "string") {
    try { value = parseBoundedJson(body, { maxBytes: MAX_REQUEST_BYTES, maxDepth: 32 }); }
    catch (error) { throw peerError("peer_input_invalid", error.message === "json_byte_limit_exceeded" ? "request_too_large" : "request_not_json"); }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw peerError("peer_input_invalid", "invalid:request");
  if (!OPERATIONS.includes(value.operation)) throw peerError("peer_input_invalid", "operation_unknown");
  const allowed = FIELDS[value.operation];
  if (Object.keys(value).some(key => key !== "operation" && !allowed.includes(key))) throw peerError("peer_input_invalid", "unknown_field");
  return value;
}

/** `communicator` is the object from `createCommunicator`. */
export function createLocalTransport(communicator, { onInternalError } = {}) {
  return async function handle({ token, contextHeader, body } = {}) {
    try {
      const request = parseBody(body);
      switch (request.operation) {
        case "discover": return { status: 200, body: { ok: true, ...(await communicator.discover({ token, query: request.query })) } };
        case "describe": return { status: 200, body: { ok: true, ...(await communicator.describe({ token, query: request.query })) } };
        case "delegate": return { status: 200, body: { ok: true, receipt: await communicator.delegate({ token, contextHeader, body: request.request }) } };
        case "get": return { status: 200, body: { ok: true, result: await communicator.get({ token, task_ref: request.task_ref }) } };
        default: {
          const result = await communicator.cancel({ token, task_ref: request.task_ref });
          // A cancel that is still waiting for the abort is accepted, not done.
          return { status: result.state === "dispatching" ? 202 : 200, body: { ok: true, result } };
        }
      }
    } catch (error) {
      if (error instanceof PeerError) return { status: statusFor(error), body: { ok: false, error: peerErrorDocument(error) } };
      try { onInternalError?.(error); } catch { /* reporting must not change the answer */ }
      return { status: 500, body: { ok: false, error: peerErrorDocument(peerError("peer_unavailable", "internal")) } };
    }
  };
}
