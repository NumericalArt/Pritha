// Versioned host contracts for delegation between agents of one Pritha
// instance. Pure functions: no file, network or clock access unless a caller
// passes a time. Every document carries `schema`, unknown fields are rejected
// and sizes are bounded before any field is read.
import { createHash, randomBytes } from "node:crypto";
import { parseBoundedJson } from "../lib/bounded-json.mjs";

export const SCHEMAS = Object.freeze({
  descriptor: "pritha-capability-descriptor-v1",
  grant: "pritha-peer-grant-v1",
  taskContext: "pritha-peer-task-context-v1",
  delegationRequest: "pritha-peer-delegation-request-v1",
  envelope: "pritha-task-envelope-v1",
  receipt: "pritha-peer-receipt-v1",
  result: "pritha-peer-result-v1",
  error: "pritha-peer-error-v1",
  enrollment: "pritha-capability-enrollment-v1",
});

export const LIMITS = Object.freeze({
  maxInputBytes: 16384, // same bound as requestChildProduct
  maxOutputBytes: 65536,
  maxDeadlineMs: 180000, // below the 185 s product-call timeout
  minDeadlineMs: 1000,
  maxTaskContextMs: 300000,
  maxGoalLength: 1000,
  maxListItems: 8,
  maxInputParts: 1, // the api-process executor takes one JSON object
  maxSubtasks: 16,
  maxReservedTokens: 10_000_000,
});

/** Host task states as returned to callers. `reserved` is internal only. */
export const PUBLIC_STATES = Object.freeze(["admitted", "dispatching", "completed", "failed", "rejected", "canceled", "outcome_unknown"]);
export const TERMINAL_STATES = Object.freeze(["completed", "failed", "rejected", "canceled", "outcome_unknown"]);
const ERROR_STATES = new Set(["failed", "rejected", "outcome_unknown"]);

/** `retryable` means a later attempt may succeed without changing the
 * request. A retry of a terminal task needs a new idempotency key; a retry
 * after `peer_delivery_unknown` keeps the same key. */
export const PEER_ERRORS = Object.freeze({
  peer_no_match: { retryable: false },
  peer_unavailable: { retryable: true },
  peer_busy: { retryable: true },
  peer_version_mismatch: { retryable: false },
  peer_evidence_stale: { retryable: false },
  peer_authorization_denied: { retryable: false },
  peer_budget_exhausted: { retryable: false },
  peer_idempotency_conflict: { retryable: false },
  peer_delivery_unknown: { retryable: true },
  peer_outcome_unknown: { retryable: false },
  peer_result_invalid: { retryable: false },
  peer_cancellation_pending: { retryable: true },
  peer_cancellation_unsupported: { retryable: false },
  peer_deadline_exceeded: { retryable: false },
  peer_input_invalid: { retryable: false },
  peer_artifact_rejected: { retryable: false },
  peer_executor_error: { retryable: false },
});

/** Fields a child may never set: the host derives them from the peer token,
 * the task context and the grant. */
export const HOST_OWNED_FIELDS = Object.freeze([
  "agent_id", "caller_agent_id", "receiver_agent_id", "provider_agent_id",
  "root_ref", "parent_ref", "delegation_ref", "context_id", "task_ref",
  "grant_id", "grant_ref", "quota", "budget", "root_budget", "budget_reservation_ref",
  "depth", "trace_ref", "trace_id", "descriptor_revision", "capability_version",
  "deadline_at", "input_refs", "payload_hash", "issued_by",
]);
const HOST_OWNED = new Set(HOST_OWNED_FIELDS);

const REASON = /^[a-z][a-z0-9_.:-]{0,119}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

export class PeerError extends Error {
  constructor(code, reason) {
    super("The peer request could not complete.");
    this.name = "PeerError";
    this.code = code;
    this.retryable = PEER_ERRORS[code].retryable;
    if (reason !== undefined) this.reason = reason;
  }
}

/** Typed error with a fixed message. A reason is a short identifier, never
 * free text, so payloads and private values cannot leak through it. */
export function peerError(code, reason) {
  if (!Object.hasOwn(PEER_ERRORS, code)) throw new Error("peer_error_code_unknown");
  if (reason !== undefined && (typeof reason !== "string" || !REASON.test(reason))) throw new Error("peer_error_reason_invalid");
  return new PeerError(code, reason);
}

export function peerErrorDocument(error) {
  const code = typeof error === "string" ? error : error?.code;
  const typed = peerError(code, typeof error === "string" ? undefined : error.reason);
  return { schema: SCHEMAS.error, code: typed.code, retryable: typed.retryable, ...(typed.reason ? { reason: typed.reason } : {}) };
}

/** Host-built or stored document that does not match its contract. */
export class CommunicationContractError extends Error {
  constructor(document, path, keyword) {
    super("A communication document did not match its contract.");
    this.name = "CommunicationContractError";
    this.code = "communication_document_invalid";
    Object.assign(this, { document, path, keyword });
  }
}
const contractError = (document, path, keyword) => new CommunicationContractError(document, path || "/", keyword);

// Canonical JSON: sorted keys, no insignificant whitespace, ECMAScript number
// and string serialization (the RFC 8785 rules for JSON-compatible values).
// Unlike a lenient stable stringify, it refuses values JSON cannot represent,
// so an undefined field can never silently drop out of a hash.
export function canonicalJson(value) {
  if (value === null) return "null";
  switch (typeof value) {
    case "string": return JSON.stringify(value);
    case "boolean": return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) throw new Error("canonical_json_number_invalid");
      return JSON.stringify(value);
    case "object": {
      if (Array.isArray(value)) {
        const items = [];
        for (let index = 0; index < value.length; index++) items.push(canonicalJson(value[index]));
        return `[${items.join(",")}]`;
      }
      const prototype = Object.getPrototypeOf(value);
      if (prototype !== Object.prototype && prototype !== null) throw new Error("canonical_json_value_invalid");
      return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
    }
    default: throw new Error("canonical_json_value_invalid");
  }
}

export const sha256Hex = text => createHash("sha256").update(text, "utf8").digest("hex");
export const canonicalHash = value => sha256Hex(canonicalJson(value));
const canonicalBytes = value => Buffer.byteLength(canonicalJson(value), "utf8");

/** Opaque host reference such as `root_…` or `grant_…`. */
export function newRef(prefix) {
  if (!/^[a-z]{2,8}$/.test(prefix)) throw new Error("communication_ref_prefix_invalid");
  return `${prefix}_${randomBytes(18).toString("base64url")}`;
}

// ---------------------------------------------------------------------------
// Minimal JSON-Schema subset. Capability input and output schemas come from a
// reviewed enrollment and may use only USER_KEYWORDS. Host document schemas
// below additionally use `pattern` and `format`, which untrusted schemas may
// not use (no regular expressions from declarations).

const TYPES = new Set(["object", "array", "string", "integer", "number", "boolean", "null"]);
const USER_KEYWORDS = new Set(["type", "properties", "required", "additionalProperties", "items", "minItems", "maxItems",
  "uniqueItems", "minLength", "maxLength", "minimum", "maximum", "enum", "const", "description", "title"]);
const HOST_KEYWORDS = new Set([...USER_KEYWORDS, "pattern", "format"]);
const PROPERTY_NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const MAX_ERRORS = 20;
const patterns = new Map();

const isPlainObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const isPrimitive = value => value === null || ["string", "boolean"].includes(typeof value) || (typeof value === "number" && Number.isFinite(value));
const sameJson = (left, right) => canonicalJson(left) === canonicalJson(right);
const codePoints = text => { let count = 0; for (const _ of text) count++; return count; };
const validDateTime = value => DATE_TIME.test(value) && Number.isFinite(Date.parse(value));

function matchesType(type, value) {
  switch (type) {
    case "object": return isPlainObject(value);
    case "array": return Array.isArray(value);
    case "string": return typeof value === "string";
    case "integer": return Number.isSafeInteger(value);
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "boolean": return typeof value === "boolean";
    case "null": return value === null;
    default: return false;
  }
}

function check(schema, value, path, errors) {
  if (errors.length >= MAX_ERRORS) return;
  const fail = keyword => { errors.push({ path: path || "/", keyword }); };
  if (schema.type !== undefined && ![].concat(schema.type).some(type => matchesType(type, value))) return fail("type");
  if (schema.const !== undefined && !sameJson(schema.const, value)) return fail("const");
  if (schema.enum && !schema.enum.some(item => sameJson(item, value))) return fail("enum");
  if (typeof value === "string") {
    const length = codePoints(value);
    if (schema.minLength !== undefined && length < schema.minLength) return fail("minLength");
    if (schema.maxLength !== undefined && length > schema.maxLength) return fail("maxLength");
    if (schema.pattern !== undefined) {
      if (!patterns.has(schema.pattern)) patterns.set(schema.pattern, new RegExp(schema.pattern, "u"));
      if (!patterns.get(schema.pattern).test(value)) return fail("pattern");
    }
    if (schema.format === "date-time" && !validDateTime(value)) return fail("format");
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) return fail("minimum");
    if (schema.maximum !== undefined && value > schema.maximum) return fail("maximum");
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) return fail("minItems");
    if (schema.maxItems !== undefined && value.length > schema.maxItems) return fail("maxItems");
    if (schema.uniqueItems && new Set(value.map(canonicalJson)).size !== value.length) return fail("uniqueItems");
    if (schema.items) value.forEach((item, index) => check(schema.items, item, `${path}/${index}`, errors));
  }
  if (isPlainObject(value)) {
    for (const name of schema.required || []) if (!Object.hasOwn(value, name)) errors.push({ path: `${path}/${name}`, keyword: "required" });
    let extra = false;
    for (const key of Object.keys(value)) {
      if (schema.properties && Object.hasOwn(schema.properties, key)) check(schema.properties[key], value[key], `${path}/${key}`, errors);
      else if (schema.additionalProperties === false) extra = true;
    }
    // The offending name is not reported: it is caller-supplied text.
    if (extra) fail("additionalProperties");
  }
}

/** Returns `[{path, keyword}]`, empty when valid. Paths are built only from
 * property names declared in the schema and array indices. */
export function validateAgainstSchema(schema, value) {
  const errors = [];
  check(schema, value, "", errors);
  return errors.slice(0, MAX_ERRORS);
}

/** Refuses a schema outside the supported subset instead of ignoring an
 * unknown keyword, so a declared schema never validates less than it says. */
export function assertSchemaSubset(schema, { keywords = USER_KEYWORDS, maxDepth = 8, maxNodes = 256, document = "schema", path: base = "" } = {}) {
  let nodes = 0;
  const visit = (node, path, depth) => {
    const fail = keyword => { throw contractError(document, path, keyword); };
    if (!isPlainObject(node)) fail("schema");
    if (++nodes > maxNodes) fail("maxNodes");
    if (depth > maxDepth) fail("maxDepth");
    for (const key of Object.keys(node)) if (!keywords.has(key)) fail("keyword");
    if (node.type !== undefined) {
      const types = [].concat(node.type);
      if (!types.length || types.some(type => !TYPES.has(type)) || new Set(types).size !== types.length) fail("type");
    }
    for (const key of ["minItems", "maxItems", "minLength", "maxLength"]) if (node[key] !== undefined && (!Number.isSafeInteger(node[key]) || node[key] < 0)) fail(key);
    for (const key of ["minimum", "maximum"]) if (node[key] !== undefined && !(typeof node[key] === "number" && Number.isFinite(node[key]))) fail(key);
    for (const [low, high] of [["minItems", "maxItems"], ["minLength", "maxLength"], ["minimum", "maximum"]]) if (node[low] !== undefined && node[high] !== undefined && node[low] > node[high]) fail(low);
    if (node.uniqueItems !== undefined && typeof node.uniqueItems !== "boolean") fail("uniqueItems");
    if (node.additionalProperties !== undefined && typeof node.additionalProperties !== "boolean") fail("additionalProperties");
    for (const key of ["description", "title"]) if (node[key] !== undefined && (typeof node[key] !== "string" || node[key].length > 500)) fail(key);
    if (node.const !== undefined && !isPrimitive(node.const)) fail("const");
    if (node.enum !== undefined && (!Array.isArray(node.enum) || !node.enum.length || node.enum.length > 64 || !node.enum.every(isPrimitive) || new Set(node.enum.map(canonicalJson)).size !== node.enum.length)) fail("enum");
    if (node.pattern !== undefined) { if (typeof node.pattern !== "string") fail("pattern"); try { new RegExp(node.pattern, "u"); } catch { fail("pattern"); } }
    if (node.format !== undefined && node.format !== "date-time") fail("format");
    if (node.properties !== undefined) {
      if (!isPlainObject(node.properties) || Object.keys(node.properties).length > 64) fail("properties");
      for (const [name, child] of Object.entries(node.properties)) {
        if (!PROPERTY_NAME.test(name)) fail("properties");
        visit(child, `${path}/properties/${name}`, depth + 1);
      }
    }
    if (node.required !== undefined && (!Array.isArray(node.required) || node.required.some(name => typeof name !== "string" || !Object.hasOwn(node.properties || {}, name)) || new Set(node.required).size !== node.required.length)) fail("required");
    if (node.items !== undefined) visit(node.items, `${path}/items`, depth + 1);
  };
  visit(schema, base, 0);
  return true;
}

// ---------------------------------------------------------------------------
// Host document schemas.

const string = (pattern, extra = {}) => ({ type: "string", pattern, ...extra });
const text = (maxLength, minLength = 1) => ({ type: "string", minLength, maxLength });
const integer = (minimum, maximum) => ({ type: "integer", minimum, maximum });
const nullable = schema => ({ ...schema, type: [schema.type, "null"] });
const list = (items, maxItems = LIMITS.maxListItems, minItems = 0) => ({ type: "array", items, minItems, maxItems, uniqueItems: true });
const object = (properties, optional = []) => ({ type: "object", properties, required: Object.keys(properties).filter(name => !optional.includes(name)), additionalProperties: false });

const AGENT_ID = string("^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$");
/** A capability ID as text, e.g. `text.summarize-bullets`; shared with the factory's Contract parser. */
export const CAPABILITY_ID_PATTERN = "^[a-z][a-z0-9-]{0,62}(\\.[a-z][a-z0-9-]{0,62}){0,4}$";
/** The highest major version a capability reference may name. */
export const MAX_VERSION_MAJOR = 999999;
const CAPABILITY_ID = string(CAPABILITY_ID_PATTERN);
const SEMVER = string("^(0|[1-9][0-9]{0,5})\\.(0|[1-9][0-9]{0,5})\\.(0|[1-9][0-9]{0,5})$");
const VERSION_MAJOR = integer(0, MAX_VERSION_MAJOR);
const REVISION = string("^sha256:[a-f0-9]{64}$");
const HEX64 = string("^[a-f0-9]{64}$");
const COMMIT = string("^[a-f0-9]{40}$");
const CATEGORY = string("^[a-z][a-z0-9-]{0,63}$");
const REASON_SCHEMA = string(REASON.source);
const TIMESTAMP = { type: "string", format: "date-time" };
const IDEMPOTENCY_KEY = string("^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$");
const ref = prefix => string(`^${prefix}_[A-Za-z0-9_-]{16,96}$`);
const JSON_MEDIA = { const: "application/json" };
const DEADLINE = integer(LIMITS.minDeadlineMs, LIMITS.maxDeadlineMs);
const ROOT_BUDGET = object({ max_subtasks: integer(1, LIMITS.maxSubtasks), max_reserved_tokens: integer(0, LIMITS.maxReservedTokens) });
const CAPABILITY_REF = object({ capability_id: CAPABILITY_ID, version_major: VERSION_MAJOR });
const STRINGS = list(text(200));

const ERROR_SCHEMA = object({ schema: { const: SCHEMAS.error }, code: { enum: Object.keys(PEER_ERRORS) }, retryable: { type: "boolean" }, reason: REASON_SCHEMA }, ["reason"]);

const PORTABLE_SCHEMA = object({
    agent_id: AGENT_ID,
    capability_id: CAPABILITY_ID,
    capability_version: SEMVER,
    summary: text(280),
    operations: list({ enum: ["invoke"] }, 1, 1),
    unsupported: list(text(120)),
    input_schema: { type: "object" },
    output_schema: { type: "object" },
    media_types: object({ input: list(JSON_MEDIA, 1, 1), output: list(JSON_MEDIA, 1, 1) }),
    example: object({ input: { type: "object" }, output: { type: "object" } }),
    side_effect_class: { enum: ["none"] },
    data_categories: list(CATEGORY, LIMITS.maxListItems, 1),
    limits: object({
      max_input_bytes: integer(1, LIMITS.maxInputBytes),
      max_output_bytes: integer(1, LIMITS.maxOutputBytes),
      max_deadline_ms: DEADLINE,
      max_concurrency: integer(1, 1),
    }),
    retry_policy: { enum: ["no-automatic-retry"] },
    verification: object({ caller_checks: list({ enum: ["output_schema"] }, 1, 1), evidence_format: { enum: ["pritha-product-demo-v2"] } }),
    protocols: list({ enum: ["pritha-native-v1", "a2a-jsonrpc-1.0"] }, 2, 1),
});

const DESCRIPTOR_SCHEMA = object({
  schema: { const: SCHEMAS.descriptor },
  portable: PORTABLE_SCHEMA,
  evidence: object({
    contract_revision: REVISION,
    implementation_revision: nullable(COMMIT),
    evidence_revision: nullable(REVISION),
    verified_at: nullable(TIMESTAMP),
    status: { enum: ["verified", "stale", "unverified"] },
  }),
  availability: object({
    state: { enum: ["registered", "invocable-on-demand", "running", "unavailable"] },
    observed_at: TIMESTAMP,
    valid_for_ms: integer(0, 600000),
  }),
  binding_ref: string("^binding:[A-Za-z0-9_-]{16,96}$"),
  descriptor_revision: REVISION,
});

/** Host-private record of a user-reviewed capability declaration. The
 * evidence pins say which Contract and protected verifier it was reviewed
 * against; a later change makes the derived descriptor evidence stale. */
const ENROLLMENT_SCHEMA = object({
  schema: { const: SCHEMAS.enrollment },
  agent_id: AGENT_ID,
  instance_key: string("^pritha-[a-f0-9]{24}$"),
  portable: PORTABLE_SCHEMA,
  binding: object({ route: string("^/[A-Za-z0-9/_-]{0,120}$") }),
  contract_revision: REVISION,
  evidence_revision: REVISION,
  reviewed_by: { const: "user" },
  enrolled_at: TIMESTAMP,
});

const GRANT_SCHEMA = object({
  schema: { const: SCHEMAS.grant },
  grant_id: ref("grant"),
  caller_agent_id: AGENT_ID,
  provider_agent_id: AGENT_ID,
  capability_id: CAPABILITY_ID,
  version_major: VERSION_MAJOR,
  pinned_descriptor_revision: REVISION,
  data_categories: list(CATEGORY, LIMITS.maxListItems, 1),
  quota: object({ max_calls: integer(1, 1000), window_ms: integer(1000, 86_400_000) }),
  deadline_ms: DEADLINE,
  root_budget: ROOT_BUDGET,
  issued_by: { const: "user" },
  issued_at: TIMESTAMP,
  expires_at: TIMESTAMP,
  revoked_at: nullable(TIMESTAMP),
});

const TASK_CONTEXT_SCHEMA = object({
  schema: { const: SCHEMAS.taskContext },
  context_id: ref("ctx"),
  root_ref: ref("root"),
  caller_agent_id: AGENT_ID,
  depth: integer(0, 0),
  issued_at: TIMESTAMP,
  expires_at: TIMESTAMP,
  root_budget: ROOT_BUDGET,
  token_sha256: HEX64,
});

const INPUT_PART = object({ media_type: JSON_MEDIA, data_category: CATEGORY, data: { type: "object" } });
const DELEGATION_REQUEST_SCHEMA = object({
  schema: { const: SCHEMAS.delegationRequest },
  capability_ref: CAPABILITY_REF,
  goal: text(LIMITS.maxGoalLength),
  inputs: { type: "array", items: INPUT_PART, minItems: 1, maxItems: LIMITS.maxInputParts },
  expected_output: { enum: ["descriptor"] },
  constraints: STRINGS,
  non_goals: STRINGS,
  deadline_ms: nullable(DEADLINE),
  idempotency_key: IDEMPOTENCY_KEY,
}, ["expected_output", "constraints", "non_goals", "deadline_ms"]);

const ENVELOPE_SCHEMA = object({
  schema: { const: SCHEMAS.envelope },
  root_ref: ref("root"),
  parent_ref: { type: "null" },
  delegation_ref: ref("del"),
  caller_agent_id: AGENT_ID,
  receiver_agent_id: AGENT_ID,
  capability_id: CAPABILITY_ID,
  capability_version: SEMVER,
  descriptor_revision: REVISION,
  goal: text(LIMITS.maxGoalLength),
  input_refs: { type: "array", items: object({ sha256: HEX64, media_type: JSON_MEDIA, data_category: CATEGORY, bytes: integer(2, LIMITS.maxInputBytes) }), minItems: 1, maxItems: LIMITS.maxInputParts },
  expected_output: { enum: ["descriptor"] },
  constraints: STRINGS,
  non_goals: STRINGS,
  deadline_ms: DEADLINE,
  deadline_at: TIMESTAMP,
  idempotency_key: IDEMPOTENCY_KEY,
  payload_hash: HEX64,
  grant_ref: ref("grant"),
  budget_reservation_ref: HEX64,
  trace_ref: ref("trace"),
  depth: integer(1, 1),
  created_at: TIMESTAMP,
});

const RECEIPT_SCHEMA = object({
  schema: { const: SCHEMAS.receipt },
  task_ref: HEX64,
  state: { enum: PUBLIC_STATES },
  descriptor_revision: REVISION,
  deadline_at: TIMESTAMP,
  budget_reserved: object({ subtasks: integer(0, LIMITS.maxSubtasks), tokens: integer(0, LIMITS.maxReservedTokens) }),
  created: { type: "boolean" },
  error: ERROR_SCHEMA,
}, ["error"]);

const RESULT_SCHEMA = object({
  schema: { const: SCHEMAS.result },
  task_ref: HEX64,
  state: { enum: PUBLIC_STATES },
  cancel_requested: { type: "boolean" },
  result: { type: "object" },
  error: ERROR_SCHEMA,
  provenance: object({
    provider_agent_id: AGENT_ID,
    implementation_revision: nullable(COMMIT),
    evidence_revision: nullable(REVISION),
    descriptor_revision: REVISION,
  }),
  validation: object({ output_schema: { enum: ["passed", "failed", "not_run"] } }),
  incomplete: { type: "boolean" },
  incomplete_reason: REASON_SCHEMA,
  usage: object({ specialist_tokens: nullable(integer(0, LIMITS.maxReservedTokens)), usage_known: { type: "boolean" }, reserved_charged: integer(0, LIMITS.maxReservedTokens) }),
  timing: object({ admitted_at: nullable(TIMESTAMP), dispatched_at: nullable(TIMESTAMP), finished_at: nullable(TIMESTAMP) }),
}, ["result", "error", "incomplete_reason"]);

// ---------------------------------------------------------------------------
// Cross-field rules that a schema cannot state.

export function computeDescriptorRevision(descriptor) {
  return `sha256:${canonicalHash({ portable: descriptor.portable, evidence: descriptor.evidence })}`;
}

function checkErrorDocument(error, document, path) {
  if (error.retryable !== PEER_ERRORS[error.code].retryable) throw contractError(document, `${path}/retryable`, "const");
}

function checkPortable(portable, document) {
  for (const name of ["input_schema", "output_schema"]) {
    assertSchemaSubset(portable[name], { document, path: `/portable/${name}` });
    if (portable[name].type !== "object") throw contractError(document, `/portable/${name}/type`, "const");
  }
  if (validateAgainstSchema(portable.input_schema, portable.example.input).length) throw contractError(document, "/portable/example/input", "input_schema");
  if (validateAgainstSchema(portable.output_schema, portable.example.output).length) throw contractError(document, "/portable/example/output", "output_schema");
  if (canonicalBytes(portable.example.input) > portable.limits.max_input_bytes) throw contractError(document, "/portable/example/input", "max_input_bytes");
  if (canonicalBytes(portable.example.output) > portable.limits.max_output_bytes) throw contractError(document, "/portable/example/output", "max_output_bytes");
}

function checkDescriptor(descriptor) {
  const { portable, evidence } = descriptor;
  checkPortable(portable, "descriptor");
  if (evidence.status === "verified" && [evidence.implementation_revision, evidence.evidence_revision, evidence.verified_at].includes(null)) throw contractError("descriptor", "/evidence/status", "verified");
  if (descriptor.descriptor_revision !== computeDescriptorRevision(descriptor)) throw contractError("descriptor", "/descriptor_revision", "revision");
}

function checkEnrollment(enrollment) {
  if (enrollment.portable.agent_id !== enrollment.agent_id) throw contractError("enrollment", "/portable/agent_id", "const");
  checkPortable(enrollment.portable, "enrollment");
}

const after = (later, earlier) => Date.parse(later) > Date.parse(earlier);

function checkGrant(grant) {
  if (grant.caller_agent_id === grant.provider_agent_id) throw contractError("grant", "/provider_agent_id", "distinct");
  if (!after(grant.expires_at, grant.issued_at)) throw contractError("grant", "/expires_at", "order");
  if (grant.revoked_at !== null && Date.parse(grant.revoked_at) < Date.parse(grant.issued_at)) throw contractError("grant", "/revoked_at", "order");
}

function checkTaskContext(context) {
  if (!after(context.expires_at, context.issued_at) || Date.parse(context.expires_at) - Date.parse(context.issued_at) > LIMITS.maxTaskContextMs) throw contractError("taskContext", "/expires_at", "order");
}

function checkEnvelope(envelope) {
  if (envelope.caller_agent_id === envelope.receiver_agent_id) throw contractError("envelope", "/receiver_agent_id", "distinct");
  if (!after(envelope.deadline_at, envelope.created_at)) throw contractError("envelope", "/deadline_at", "order");
}

function checkOutcomeFields(value, document) {
  const hasError = Object.hasOwn(value, "error");
  if (hasError !== ERROR_STATES.has(value.state)) throw contractError(document, "/error", ERROR_STATES.has(value.state) ? "required" : "state");
  if (hasError) checkErrorDocument(value.error, document, "/error");
  if (value.state === "outcome_unknown" && value.error.code !== "peer_outcome_unknown") throw contractError(document, "/error/code", "state");
}

function checkReceipt(receipt) { checkOutcomeFields(receipt, "receipt"); }

function checkResult(result) {
  checkOutcomeFields(result, "result");
  const terminal = TERMINAL_STATES.includes(result.state);
  if (Object.hasOwn(result, "result") !== (result.state === "completed")) throw contractError("result", "/result", result.state === "completed" ? "required" : "state");
  if (result.state === "completed" && result.validation.output_schema !== "passed") throw contractError("result", "/validation/output_schema", "state");
  if (result.validation.output_schema === "failed" && result.error?.code !== "peer_result_invalid") throw contractError("result", "/validation/output_schema", "state");
  if (Object.hasOwn(result, "result") && canonicalBytes(result.result) > LIMITS.maxOutputBytes) throw contractError("result", "/result", "maxBytes");
  if (Object.hasOwn(result, "incomplete_reason") !== result.incomplete) throw contractError("result", "/incomplete_reason", "required");
  if ((result.usage.specialist_tokens === null) === result.usage.usage_known) throw contractError("result", "/usage/specialist_tokens", "usage_known");
  if ((result.timing.finished_at !== null) !== terminal) throw contractError("result", "/timing/finished_at", "state");
  // Only a task refused before admission was never admitted; nothing is dispatched without admission.
  if (result.timing.admitted_at === null && (result.state !== "rejected" || result.timing.dispatched_at !== null)) throw contractError("result", "/timing/admitted_at", "state");
}

const DOCUMENTS = Object.freeze({
  descriptor: { schema: DESCRIPTOR_SCHEMA, maxBytes: 65536, check: checkDescriptor },
  grant: { schema: GRANT_SCHEMA, maxBytes: 8192, check: checkGrant },
  taskContext: { schema: TASK_CONTEXT_SCHEMA, maxBytes: 8192, check: checkTaskContext },
  envelope: { schema: ENVELOPE_SCHEMA, maxBytes: 16384, check: checkEnvelope },
  receipt: { schema: RECEIPT_SCHEMA, maxBytes: 8192, check: checkReceipt },
  result: { schema: RESULT_SCHEMA, maxBytes: 81920, check: checkResult },
  error: { schema: ERROR_SCHEMA, maxBytes: 2048, check: error => checkErrorDocument(error, "error", "") },
  enrollment: { schema: ENROLLMENT_SCHEMA, maxBytes: 65536, check: checkEnrollment },
});
export const DOCUMENT_KINDS = Object.freeze(Object.keys(DOCUMENTS));

// The host schemas themselves must stay inside the declared subset.
for (const { schema } of Object.values(DOCUMENTS)) assertSchemaSubset(schema, { keywords: HOST_KEYWORDS, maxDepth: 12, maxNodes: 1024, document: "host-schema" });
assertSchemaSubset(DELEGATION_REQUEST_SCHEMA, { keywords: HOST_KEYWORDS, maxDepth: 12, maxNodes: 1024, document: "host-schema" });

function bounded(input, maxBytes) {
  const source = typeof input === "string" ? input : JSON.stringify(input);
  return parseBoundedJson(source ?? "", { maxBytes, maxDepth: 32 });
}

/** Parses a host-built or stored document (JSON text or a value) into a
 * fresh copy and throws `communication_document_invalid` on any mismatch. */
export function parseDocument(kind, input) {
  const spec = DOCUMENTS[kind];
  if (!spec) throw new Error("communication_document_kind_unknown");
  let value;
  try { value = bounded(input, spec.maxBytes); } catch (error) {
    throw contractError(kind, "/", /^json_[a-z_]+$/.test(error.message) ? error.message : "json");
  }
  const errors = validateAgainstSchema(spec.schema, value);
  if (errors.length) throw contractError(kind, errors[0].path, errors[0].keyword);
  spec.check(value);
  return value;
}

/** Canonical text of a valid document; `parseDocument` of it is a round trip. */
export function serializeDocument(kind, value) {
  return canonicalJson(parseDocument(kind, value));
}

// ---------------------------------------------------------------------------
// Delegation request from a child. Tokens travel in headers, never here.

const REQUEST_MAX_BYTES = LIMITS.maxInputBytes + 8192;

function hostOwnedField(value) {
  const objects = [value, value.capability_ref, ...(Array.isArray(value.inputs) ? value.inputs : [])].filter(isPlainObject);
  for (const item of objects) for (const key of Object.keys(item)) if (HOST_OWNED.has(key)) return key;
  return null;
}

/** Validates a child's request and returns it with defaults applied. Every
 * failure is `peer_input_invalid` with an identifier reason. */
export function parseDelegationRequest(input) {
  let value;
  try { value = bounded(input, REQUEST_MAX_BYTES); } catch (error) {
    throw peerError("peer_input_invalid", error.message === "json_byte_limit_exceeded" ? "request_too_large" : /^json_[a-z_]+$/.test(error.message) ? "request_limits" : "request_not_json");
  }
  if (!isPlainObject(value)) throw peerError("peer_input_invalid", "invalid:request");
  const owned = hostOwnedField(value);
  if (owned) throw peerError("peer_input_invalid", `host_owned_field:${owned}`);
  const [first] = validateAgainstSchema(DELEGATION_REQUEST_SCHEMA, value);
  if (first) throw peerError("peer_input_invalid", first.keyword === "additionalProperties" ? "unknown_field" : `invalid:${first.path.slice(1).replaceAll("/", ".") || "request"}`);
  if (value.inputs.some(part => canonicalBytes(part.data) > LIMITS.maxInputBytes)) throw peerError("peer_input_invalid", "input_too_large");
  return { expected_output: "descriptor", constraints: [], non_goals: [], deadline_ms: null, ...value };
}

const inputPartHash = part => canonicalHash(part.data);

/** Hash of what the caller asked for. Tokens, timestamps, message and trace
 * identifiers and the idempotency key itself are excluded. */
export function delegationPayloadHash(request) {
  return canonicalHash({
    capability_ref: { capability_id: request.capability_ref.capability_id, version_major: request.capability_ref.version_major },
    goal: request.goal,
    inputs: request.inputs.map(part => ({ sha256: inputPartHash(part), data_category: part.data_category, media_type: part.media_type })),
    expected_output: request.expected_output ?? "descriptor",
    constraints: request.constraints ?? [],
    non_goals: request.non_goals ?? [],
    deadline_ms: request.deadline_ms ?? null,
  });
}

const SCOPE_PART = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/;
/** Idempotency scope. The coordinator stores the sha256 of this string as
 * the task reference. */
export function idempotencyScope({ caller_agent_id, root_ref, idempotency_key }) {
  if (!SCOPE_PART.test(caller_agent_id || "") || !SCOPE_PART.test(root_ref || "") || validateAgainstSchema(IDEMPOTENCY_KEY, idempotency_key).length) throw new Error("communication_scope_invalid");
  return `peer:${caller_agent_id}:${root_ref}:${idempotency_key}`;
}
export const taskRefForScope = scope => sha256Hex(scope);

/** Builds the stored envelope from a validated request and host-derived
 * fields. The effective deadline is decided by policy and passed in. */
export function buildTaskEnvelope(request, host) {
  const createdAt = new Date(host.now);
  if (host.now === undefined || host.now === null || !Number.isFinite(createdAt.getTime())) throw new Error("communication_time_required");
  // Never a silent downgrade: the admitted version must have the requested major.
  if (Number(String(host.capability_version).split(".")[0]) !== request.capability_ref.version_major) throw peerError("peer_version_mismatch");
  const envelope = {
    schema: SCHEMAS.envelope,
    root_ref: host.root_ref,
    parent_ref: null,
    delegation_ref: host.delegation_ref,
    caller_agent_id: host.caller_agent_id,
    receiver_agent_id: host.receiver_agent_id,
    capability_id: request.capability_ref.capability_id,
    capability_version: host.capability_version,
    descriptor_revision: host.descriptor_revision,
    goal: request.goal,
    input_refs: request.inputs.map(part => ({ sha256: inputPartHash(part), media_type: part.media_type, data_category: part.data_category, bytes: canonicalBytes(part.data) })),
    expected_output: request.expected_output,
    constraints: request.constraints,
    non_goals: request.non_goals,
    deadline_ms: host.deadline_ms,
    deadline_at: new Date(createdAt.getTime() + host.deadline_ms).toISOString(),
    idempotency_key: request.idempotency_key,
    payload_hash: delegationPayloadHash(request),
    grant_ref: host.grant_ref,
    budget_reservation_ref: host.budget_reservation_ref,
    trace_ref: host.trace_ref,
    depth: 1,
    created_at: createdAt.toISOString(),
  };
  return parseDocument("envelope", envelope);
}
