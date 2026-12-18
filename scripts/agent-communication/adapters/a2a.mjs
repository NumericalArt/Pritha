// A2A 1.0 JSON-RPC binding of the host communicator (plan section 7): the
// private Agent Card of one enrolled provider, and SendMessage, GetTask and
// CancelTask mapped to delegate, get and cancel. Like the native transport it
// has no HTTP in it: the host route passes the verified caller, the headers
// that matter and the body, and gets a status, a JSON body and headers back.
//
// The binding adds a wire format and no authority. Identity comes from the
// peer token, the root task from the task-context header, the grant and the
// budget from the host's own records; nothing in a message can set them. The
// coordinator stays the only store of a task: an A2A Task is a projection of
// the caller's own `pritha-peer-result-v1`, read each time it is shown.
//
// This module imports no A2A SDK. `DefaultRequestHandler` of @a2a-js/sdk 1.3.0
// names a new task itself and writes its state through its own store, so it
// cannot serve tasks that the coordinator names and owns; the SDK is the
// client of the interoperability test instead.
import { parseBoundedJson } from "../../lib/bounded-json.mjs";
import { PeerError, SCHEMAS, TERMINAL_STATES, peerError, peerErrorDocument } from "../contracts.mjs";
import { readEnrollments } from "../directory.mjs";
import { CONTEXT_HEADER, listGrants } from "../policy.mjs";
import { a2aStatus } from "../task-projection.mjs";
import { MAX_REQUEST_BYTES, statusFor } from "./local.mjs";

/** The protocol as an enrollment declares it: only such a provider has a card. */
export const A2A_PROTOCOL = "a2a-jsonrpc-1.0";
export const A2A_PROTOCOL_BINDING = "JSONRPC";
export const A2A_PROTOCOL_VERSION = "1.0";
/** The profile extension: what a message must carry to be a delegation. */
export const DELEGATION_EXTENSION = "urn:pritha:a2a:ext:delegation:v1";
export const A2A_SECURITY_SCHEME = "peerToken";
const JSON_MEDIA = "application/json";
const ERROR_INFO = "type.googleapis.com/google.rpc.ErrorInfo";
const A2A_DOMAIN = "a2a-protocol.org";
const SEMVER = /^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$/;
const PROFILE_FIELDS = new Set(["capability_id", "capability_version", "descriptor_revision", "goal", "constraints", "non_goals", "deadline_ms"]);

/** A2A errors of specification 5.4 and the JSON-RPC ones of 9.5, each with a
 * fixed message: no text of a request is ever repeated in an answer. */
const FAULTS = Object.freeze({
  parse_error: [-32700, "Invalid JSON payload"],
  invalid_request: [-32600, "Request payload validation error"],
  method_not_found: [-32601, "Method not found"],
  invalid_params: [-32602, "Invalid parameters", "INVALID_PARAMS"],
  task_not_found: [-32001, "Task not found", "TASK_NOT_FOUND"],
  task_not_cancelable: [-32002, "Task cannot be canceled", "TASK_NOT_CANCELABLE"],
  push_notification_not_supported: [-32003, "Push Notification is not supported", "PUSH_NOTIFICATION_NOT_SUPPORTED"],
  unsupported_operation: [-32004, "This operation is not supported", "UNSUPPORTED_OPERATION"],
  content_type_not_supported: [-32005, "Incompatible content types", "CONTENT_TYPE_NOT_SUPPORTED"],
  extension_support_required: [-32008, "Extension support required", "EXTENSION_SUPPORT_REQUIRED"],
  version_not_supported: [-32009, "Version not supported", "VERSION_NOT_SUPPORTED"],
});
/** A refusal of the host itself: the one implementation-defined code that A2A
 * leaves free. Its `peer_*` code travels in `data`. */
export const PEER_REFUSED_CODE = -32000;
const INTERNAL_CODE = -32603;
/** What the methods this binding does not serve answer (specification 3.3.4). */
const UNSERVED = Object.freeze({
  SendStreamingMessage: "unsupported_operation", SubscribeToTask: "unsupported_operation", ListTasks: "unsupported_operation",
  GetExtendedAgentCard: "unsupported_operation",
  CreateTaskPushNotificationConfig: "push_notification_not_supported", GetTaskPushNotificationConfig: "push_notification_not_supported",
  ListTaskPushNotificationConfigs: "push_notification_not_supported", DeleteTaskPushNotificationConfig: "push_notification_not_supported",
});

const isPlainObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const majorOf = version => Number(version.split(".")[0]);

class Fault extends Error {
  constructor(kind, metadata) {
    super("The A2A request could not complete.");
    Object.assign(this, { kind, metadata });
  }
}
const fault = (kind, metadata) => new Fault(kind, metadata);
const invalid = field => fault("invalid_params", { reason: `invalid:${field}` });

// In the two details below a field without a value is undefined, and JSON leaves it out.
function faultError({ kind, metadata }) {
  const [code, message, reason] = FAULTS[kind];
  return { code, message, ...(reason ? { data: [{ "@type": ERROR_INFO, reason, domain: A2A_DOMAIN, metadata }] } : {}) };
}

/** A host refusal as an error detail: the `pritha-peer-error-v1` fields as the
 * string map that `google.rpc.ErrorInfo` holds. */
function peerDetail(error) {
  const { code, retryable, reason } = peerErrorDocument(error);
  return { "@type": ERROR_INFO, reason: code.toUpperCase(), domain: DELEGATION_EXTENSION, metadata: { code, retryable: String(retryable), reason } };
}

function peerFaultError(error) {
  return error.code === "peer_input_invalid"
    ? { code: FAULTS.invalid_params[0], message: FAULTS.invalid_params[1], data: [peerDetail(error)] }
    : { code: PEER_REFUSED_CODE, message: error.message, data: [peerDetail(error)] };
}

// ---------------------------------------------------------------------------
// Projections. Pure: a descriptor, a result and a message in, wire JSON out.

/** The Agent Card of one provider as a caller with a grant may see it:
 * `descriptor` is what `describe` returns to that caller, `url` the address of
 * this route. One capability is one skill. */
export function agentCard(descriptor, { url, pinned }) {
  const { portable } = descriptor;
  return {
    name: portable.agent_id,
    description: portable.summary,
    version: portable.capability_version,
    supportedInterfaces: [{ url, protocolBinding: A2A_PROTOCOL_BINDING, protocolVersion: A2A_PROTOCOL_VERSION }],
    capabilities: {
      streaming: false,
      pushNotifications: false,
      extensions: [{
        uri: DELEGATION_EXTENSION,
        description: "Delegation inside one Pritha instance. A message carries one JSON data part and, under this URI, capability_id, capability_version, goal and optionally descriptor_revision, constraints, non_goals and deadline_ms; the part carries data_category under the same URI. The caller, the grant and the budget come from the bearer token and the task-context header, never from a message.",
        required: true,
        params: { task_context_header: CONTEXT_HEADER, pinned, descriptor },
      }],
    },
    securitySchemes: { [A2A_SECURITY_SCHEME]: { httpAuthSecurityScheme: { scheme: "Bearer", description: "The peer token the host gives a caller agent at Start." } } },
    // No scopes: in ProtoJSON an empty list is left out.
    securityRequirements: [{ schemes: { [A2A_SECURITY_SCHEME]: {} } }],
    defaultInputModes: [JSON_MEDIA],
    defaultOutputModes: [JSON_MEDIA],
    skills: [{
      id: portable.capability_id,
      name: portable.capability_id,
      description: portable.summary,
      tags: portable.capability_id.split("."),
      examples: [JSON.stringify(portable.example.input)],
      inputModes: portable.media_types.input,
      outputModes: portable.media_types.output,
    }],
  };
}

/** An A2A Task from the caller's own result document. `contextId` is the root
 * task. The whole document except its payload travels in the task metadata,
 * so a client of the profile loses nothing; the payload is the one artifact.
 * No state is invented: an unknown outcome is a failed task whose status
 * message names `peer_outcome_unknown`, and a cancellation that still waits
 * for the abort is a working task whose message names it. */
export function a2aTask(result, contextId) {
  const { state, code } = a2aStatus(result);
  const { result: output, ...record } = result;
  const error = code ? result.error ?? peerErrorDocument(code) : null;
  return {
    id: result.task_ref,
    contextId,
    status: {
      state,
      timestamp: result.timing.finished_at ?? result.timing.dispatched_at ?? result.timing.admitted_at,
      ...(error ? {
        message: {
          messageId: `${result.task_ref}:${code}`, role: "ROLE_AGENT", taskId: result.task_ref, contextId,
          parts: [{ data: error, mediaType: JSON_MEDIA }],
          metadata: { [DELEGATION_EXTENSION]: { code } }, extensions: [DELEGATION_EXTENSION],
        },
      } : {}),
    },
    ...(output === undefined ? {} : {
      artifacts: [{
        artifactId: "result",
        parts: [{ data: output, mediaType: JSON_MEDIA }],
        metadata: { [DELEGATION_EXTENSION]: { provenance: result.provenance, validation: result.validation, usage: result.usage } },
        extensions: [DELEGATION_EXTENSION],
      }],
    }),
    metadata: { [DELEGATION_EXTENSION]: record },
  };
}

/** The native delegation request inside a `SendMessageRequest`, with what the
 * client expects of the host. Only the shape is read here: the values are
 * judged by the native parser and by admission, exactly as for a native
 * request. A field the profile does not name is refused, so identity, grant
 * and budget cannot be sent along. */
export function delegationFromMessage(params) {
  if (!isPlainObject(params)) throw invalid("params");
  if (params.tenant !== undefined && params.tenant !== "") throw invalid("tenant");
  const { message, configuration = {} } = params;
  if (!isPlainObject(message)) throw invalid("message");
  if (typeof message.messageId !== "string" || !message.messageId) throw invalid("message.messageId");
  if (message.role !== "ROLE_USER") throw invalid("message.role");
  for (const field of ["taskId", "contextId"]) if (message[field] !== undefined && typeof message[field] !== "string") throw invalid(`message.${field}`);
  if (message.referenceTaskIds !== undefined && !(Array.isArray(message.referenceTaskIds) && !message.referenceTaskIds.length)) throw fault("unsupported_operation", { reason: "reference_tasks" });

  if (!isPlainObject(configuration)) throw invalid("configuration");
  if (configuration.taskPushNotificationConfig !== undefined && configuration.taskPushNotificationConfig !== null) throw fault("push_notification_not_supported");
  const accepted = configuration.acceptedOutputModes ?? [];
  if (!Array.isArray(accepted)) throw invalid("configuration.acceptedOutputModes");
  if (accepted.length && !accepted.includes(JSON_MEDIA)) throw fault("content_type_not_supported", { supported: JSON_MEDIA });
  const returnImmediately = configuration.returnImmediately ?? false;
  if (typeof returnImmediately !== "boolean") throw invalid("configuration.returnImmediately");

  if (!Array.isArray(message.parts) || message.parts.length !== 1 || !isPlainObject(message.parts[0])) throw invalid("message.parts");
  const [part] = message.parts;
  // A part that is not JSON data is a content type this binding does not take.
  if ((part.mediaType !== undefined && part.mediaType !== "" && part.mediaType !== JSON_MEDIA) || ["text", "raw", "url"].some(name => part[name] !== undefined)) throw fault("content_type_not_supported", { supported: JSON_MEDIA });
  if (!isPlainObject(part.data)) throw invalid("message.parts.0.data");

  const profile = message.metadata?.[DELEGATION_EXTENSION];
  if (!isPlainObject(profile)) throw invalid("message.metadata");
  if (Object.keys(profile).some(name => !PROFILE_FIELDS.has(name))) throw fault("invalid_params", { reason: "unknown_field" });
  const version = typeof profile.capability_version === "string" ? SEMVER.exec(profile.capability_version) : null;
  if (!version) throw invalid("capability_version");
  if (profile.descriptor_revision !== undefined && typeof profile.descriptor_revision !== "string") throw invalid("descriptor_revision");
  const input = part.metadata?.[DELEGATION_EXTENSION];
  if (!isPlainObject(input) || Object.keys(input).some(name => name !== "data_category")) throw invalid("message.parts.0.metadata");

  const optional = name => (profile[name] === undefined ? {} : { [name]: profile[name] });
  return {
    request: {
      schema: SCHEMAS.delegationRequest,
      capability_ref: { capability_id: profile.capability_id, version_major: Number(version[1]) },
      goal: profile.goal,
      inputs: [{ media_type: JSON_MEDIA, data_category: input.data_category, data: part.data }],
      ...optional("constraints"), ...optional("non_goals"), ...optional("deadline_ms"),
      // The message ID is the idempotency key: a repeated message is the same task.
      idempotency_key: message.messageId,
    },
    returnImmediately,
    taskId: message.taskId || null,
    contextId: message.contextId || null,
    descriptorRevision: profile.descriptor_revision ?? null,
  };
}

// ---------------------------------------------------------------------------
// The transport.

/** `communicator` is the object from `createCommunicator`; `options` is the
 * instance (`root`, `stateRoot`, `agentParent`) and `onInternalError`. */
export function createA2aTransport(communicator, options = {}) {
  const report = error => { try { options.onInternalError?.(error); } catch { /* reporting must not change the answer */ } };

  /** The enrollment behind this route for this caller, or null. An agent that
   * is not enrolled for A2A and one the user never granted to this caller
   * look the same; a grant that has ended still shows the route, so that the
   * caller's earlier tasks stay readable. Whether a grant is in force is
   * decided where it always is: by `describe` and by admission. */
  function provider(caller, agentId) {
    const record = readEnrollments(options).records.find(item => item.agent_id === agentId && item.portable.protocols.includes(A2A_PROTOCOL));
    return record && listGrants(options).some(grant => grant.caller_agent_id === caller && grant.provider_agent_id === agentId) ? record : null;
  }

  async function card({ token, record, url }) {
    try {
      const { portable } = record;
      const described = await communicator.describe({ token, query: { agent_id: record.agent_id, capability_id: portable.capability_id, version_major: majorOf(portable.capability_version) } });
      return { status: 200, body: agentCard(described.descriptor, { url, pinned: described.pinned }) };
    } catch (error) {
      if (error instanceof PeerError) return { status: statusFor(error), body: { ok: false, error: peerErrorDocument(error) } };
      report(error);
      return { status: 500, body: { ok: false, error: peerErrorDocument(peerError("peer_unavailable", "internal")) } };
    }
  }

  /** The caller's own task of this provider. Anything else, whatever the
   * reason, is a task that is not found. */
  async function ownTask(token, record, id) {
    if (typeof id !== "string" || !id.trim()) throw invalid("id");
    let result;
    try { result = await communicator.get({ token, task_ref: id }); }
    catch (error) {
      if (error instanceof PeerError && ["task_not_found", "invalid:task_ref"].includes(error.reason)) throw fault("task_not_found");
      throw error;
    }
    if (result.provenance.provider_agent_id !== record.agent_id) throw fault("task_not_found");
    return result;
  }
  const shown = result => a2aTask(result, communicator.rootRef(result.task_ref));

  async function sendMessage(params, { token, record, contextHeader, extensions }) {
    if (!extensions.includes(DELEGATION_EXTENSION)) throw fault("extension_support_required", { extension: DELEGATION_EXTENSION });
    const sent = delegationFromMessage(params);
    // A task takes one message. A further one for a task of the caller is
    // refused; for any other task ID there is no such task.
    if (sent.taskId) { await ownTask(token, record, sent.taskId); throw fault("unsupported_operation", { reason: "task_continuation" }); }
    const receipt = await communicator.delegate({
      token, contextHeader, body: sent.request,
      expect: {
        provider_agent_id: record.agent_id,
        ...(sent.contextId ? { root_ref: sent.contextId } : {}),
        ...(sent.descriptorRevision ? { descriptor_revision: sent.descriptorRevision } : {}),
      },
    });
    // Blocking is the default of the protocol: wait for the dispatch this host runs.
    if (!sent.returnImmediately) await communicator.settled(receipt.task_ref);
    return { task: shown(await communicator.get({ token, task_ref: receipt.task_ref })) };
  }

  const taskParams = params => {
    if (!isPlainObject(params)) throw invalid("params");
    if (params.tenant !== undefined && params.tenant !== "") throw invalid("tenant");
    return params;
  };

  async function getTask(params, { token, record }) {
    return shown(await ownTask(token, record, taskParams(params).id));
  }

  /** A canceled task is returned as it is, any other finished task cannot be
   * canceled. Otherwise the answer is the task after the attempt: canceled,
   * or still working with the cancellation pending. */
  async function cancelTask(params, { token, record }) {
    const before = await ownTask(token, record, taskParams(params).id);
    if (before.state === "canceled") return shown(before);
    if (TERMINAL_STATES.includes(before.state)) throw fault("task_not_cancelable");
    return shown(await communicator.cancel({ token, task_ref: before.task_ref }));
  }

  const METHODS = { SendMessage: sendMessage, GetTask: getTask, CancelTask: cancelTask };

  /** One JSON-RPC request. `version` and `extensions` are the two A2A service
   * parameters as the host route read them from the headers; a request without
   * a version speaks 0.3 (specification 3.6.2), which is not served here.
   * Every JSON-RPC answer, an error too, has status 200. */
  async function rpc({ token, record, contextHeader, version, extensions, body }) {
    const answer = (id, payload, headers = {}) => ({ status: 200, body: { jsonrpc: "2.0", id, ...payload }, headers });
    let request;
    try { request = parseBoundedJson(body, { maxBytes: MAX_REQUEST_BYTES, maxDepth: 32 }); }
    catch (error) { return answer(null, { error: faultError(fault(error instanceof SyntaxError ? "parse_error" : "invalid_request")) }); }
    // An ID is text, a whole number or null; a request without one is answered with null.
    const given = request?.id ?? null;
    const id = typeof given === "string" || Number.isSafeInteger(given) ? given : null;
    if (id !== given || request?.jsonrpc !== "2.0" || typeof request.method !== "string" || !request.method) return answer(id, { error: faultError(fault("invalid_request")) });
    try {
      if (version !== A2A_PROTOCOL_VERSION) throw fault("version_not_supported", { supported: A2A_PROTOCOL_VERSION });
      const { method } = request;
      if (Object.hasOwn(UNSERVED, method)) throw fault(UNSERVED[method]);
      if (!Object.hasOwn(METHODS, method)) throw fault("method_not_found");
      const result = await METHODS[method](request.params, { token, record, contextHeader, extensions });
      return answer(id, { result }, method === "SendMessage" ? { "a2a-extensions": DELEGATION_EXTENSION } : {});
    } catch (error) {
      if (error instanceof Fault) return answer(id, { error: faultError(error) });
      if (error instanceof PeerError) return answer(id, { error: peerFaultError(error) });
      report(error);
      return answer(id, { error: { code: INTERNAL_CODE, message: "Internal error", data: [peerDetail(peerError("peer_unavailable", "internal"))] } });
    }
  }

  return { provider, card, rpc };
}
