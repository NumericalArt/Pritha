import test from "node:test";
import assert from "node:assert/strict";
import {
  SCHEMAS, LIMITS, PEER_ERRORS, HOST_OWNED_FIELDS, PUBLIC_STATES, DOCUMENT_KINDS,
  PeerError, peerError, peerErrorDocument, canonicalJson, canonicalHash,
  validateAgainstSchema, assertSchemaSubset, computeDescriptorRevision,
  parseDocument, serializeDocument, parseDelegationRequest, delegationPayloadHash,
  idempotencyScope, taskRefForScope, buildTaskEnvelope, newRef,
} from "../scripts/agent-communication/contracts.mjs";
import { readFixtureDocuments } from "./helpers/agent-communication-fixture.mjs";

const fixtures = () => readFixtureDocuments();
const clone = value => structuredClone(value);
const REASON = /^[a-z][a-z0-9_.:-]{0,119}$/;
// Golden values: they change only when canonical JSON or a contract changes.
const GOLDEN_PAYLOAD_HASH = "5c314bd029eb88c4a073d37398e32bd187b366fadc59959a0eb233a13efe34f7";
const GOLDEN_TASK_REF = "5f50f9f917684f6a527a86d12d7cc02413a263111a37a5f6ca9dd70c7a3b4760";
const GOLDEN_DESCRIPTOR_REVISION = "sha256:455c7e1067e3f2d8bd1f05e67dfd367e06cc5615cec8367d287a4f6cee88f8aa";

const invalid = (kind, value, keyword) => assert.throws(() => parseDocument(kind, value), error => {
  assert.equal(error.code, "communication_document_invalid");
  assert.equal(error.document, kind);
  if (keyword) assert.equal(error.keyword, keyword, `${kind}: ${error.path} ${error.keyword}`);
  return true;
});
const inputInvalid = (value, reason) => assert.throws(() => parseDelegationRequest(value), error => {
  assert.ok(error instanceof PeerError);
  assert.equal(error.code, "peer_input_invalid");
  assert.equal(error.retryable, false);
  assert.equal(error.message, "The peer request could not complete.");
  assert.match(error.reason, REASON);
  if (reason instanceof RegExp) assert.match(error.reason, reason); else if (reason) assert.equal(error.reason, reason);
  return true;
});
/** Rebuilds an object with keys in reverse order at every level. */
const reversed = value => Array.isArray(value) ? value.map(reversed)
  : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).reverse().map(key => [key, reversed(value[key])])) : value;
const withRevision = descriptor => ({ ...descriptor, descriptor_revision: computeDescriptorRevision(descriptor) });

test("canonical JSON sorts keys, keeps array order and refuses values JSON cannot represent", () => {
  assert.equal(canonicalJson({ b: 1, a: [true, null, "é ", -0], A: { z: 1.5e-7, y: "\"" } }), "{\"A\":{\"y\":\"\\\"\",\"z\":1.5e-7},\"a\":[true,null,\"é \",0],\"b\":1}");
  assert.equal(canonicalJson(reversed({ x: { b: 2, a: 1 }, y: [{ d: 4, c: 3 }] })), canonicalJson({ x: { a: 1, b: 2 }, y: [{ c: 3, d: 4 }] }));
  assert.notEqual(canonicalJson([1, 2]), canonicalJson([2, 1]));
  assert.equal(canonicalJson(Object.assign(Object.create(null), { a: 1 })), "{\"a\":1}");
  for (const value of [undefined, NaN, Infinity, () => 1, 1n, Symbol("s"), new Date(0), new Map(), { a: undefined }, [undefined], { a: NaN }, new (class Item {})()]) {
    assert.throws(() => canonicalJson(value), /canonical_json_/);
  }
});

test("every fixture document round-trips and parsing returns a copy", () => {
  const documents = fixtures();
  assert.deepEqual(DOCUMENT_KINDS.toSorted(), ["descriptor", "enrollment", "envelope", "error", "grant", "receipt", "result", "taskContext"]);
  for (const kind of DOCUMENT_KINDS) {
    const value = documents[kind];
    assert.equal(value.schema, SCHEMAS[kind]);
    const text = serializeDocument(kind, value);
    assert.equal(text, canonicalJson(value));
    assert.deepEqual(parseDocument(kind, text), value);
    assert.deepEqual(parseDocument(kind, JSON.stringify(reversed(value), null, 2)), value);
    const copy = parseDocument(kind, value);
    assert.notEqual(copy, value);
    copy.schema = "changed";
    assert.equal(value.schema, SCHEMAS[kind]);
  }
  assert.equal(documents.descriptor.descriptor_revision, GOLDEN_DESCRIPTOR_REVISION);
  assert.equal(computeDescriptorRevision(documents.descriptor), GOLDEN_DESCRIPTOR_REVISION);
});

test("unknown fields, a wrong schema tag and malformed text fail for every document kind", () => {
  const documents = fixtures();
  for (const kind of DOCUMENT_KINDS) {
    invalid(kind, { ...documents[kind], extra: true }, "additionalProperties");
    invalid(kind, { ...documents[kind], schema: `${SCHEMAS[kind]}-next` }, "const");
    const { schema, ...withoutSchema } = documents[kind];
    invalid(kind, withoutSchema, "required");
    invalid(kind, "{not json", "json");
    invalid(kind, `{"__proto__":{},${JSON.stringify(documents[kind]).slice(1)}`, "json_forbidden_key");
    invalid(kind, [documents[kind]], "type");
  }
  // Nested objects are closed too.
  const { descriptor, grant, result, envelope } = documents;
  invalid("descriptor", withRevision({ ...descriptor, portable: { ...descriptor.portable, owner: "x" } }), "additionalProperties");
  invalid("descriptor", { ...descriptor, availability: { ...descriptor.availability, url: "http://127.0.0.1:1" } }, "additionalProperties");
  invalid("grant", { ...grant, quota: { ...grant.quota, burst: 2 } }, "additionalProperties");
  invalid("result", { ...result, usage: { ...result.usage, cost: 1 } }, "additionalProperties");
  invalid("envelope", { ...envelope, input_refs: [{ ...envelope.input_refs[0], path: "/tmp/x" }] }, "additionalProperties");
  invalid("grant", "x".repeat(9000), "json_byte_limit_exceeded");
});

test("descriptor revision, examples, evidence and declared schemas are checked together", () => {
  const { descriptor } = fixtures();
  invalid("descriptor", { ...descriptor, portable: { ...descriptor.portable, summary: "Changed after the revision was computed." } }, "revision");
  invalid("descriptor", { ...descriptor, evidence: { ...descriptor.evidence, status: "stale" } }, "revision");
  // Availability is observed state and is not part of the revision.
  assert.ok(parseDocument("descriptor", { ...descriptor, availability: { state: "unavailable", observed_at: "2026-11-15T10:00:00.000Z", valid_for_ms: 0 } }));
  const portable = descriptor.portable;
  invalid("descriptor", withRevision({ ...descriptor, portable: { ...portable, example: { ...portable.example, input: { text: "x" } } } }), "input_schema");
  invalid("descriptor", withRevision({ ...descriptor, portable: { ...portable, example: { ...portable.example, output: { bullets: [] } } } }), "output_schema");
  invalid("descriptor", withRevision({ ...descriptor, portable: { ...portable, limits: { ...portable.limits, max_input_bytes: 10 } } }), "max_input_bytes");
  invalid("descriptor", withRevision({ ...descriptor, portable: { ...portable, side_effect_class: "write" } }), "enum");
  invalid("descriptor", withRevision({ ...descriptor, portable: { ...portable, limits: { ...portable.limits, max_concurrency: 2 } } }), "maximum");
  invalid("descriptor", withRevision({ ...descriptor, portable: { ...portable, output_schema: { type: "array" } } }), "const");
  for (const keyword of [{ $ref: "#/x" }, { oneOf: [] }, { pattern: "^a+$" }, { format: "uri" }, { default: 1 }]) {
    const input_schema = { ...portable.input_schema, properties: { ...portable.input_schema.properties, text: { type: "string", ...keyword } } };
    invalid("descriptor", withRevision({ ...descriptor, portable: { ...portable, input_schema } }), "keyword");
  }
  invalid("descriptor", withRevision({ ...descriptor, evidence: { ...descriptor.evidence, evidence_revision: null } }), "verified");
  assert.ok(parseDocument("descriptor", withRevision({ ...descriptor, evidence: { ...descriptor.evidence, status: "unverified", implementation_revision: null, evidence_revision: null, verified_at: null } })));
  invalid("descriptor", withRevision({ ...descriptor, binding_ref: "http://127.0.0.1:4000" }), "pattern");
  invalid("descriptor", withRevision({ ...descriptor, portable: { ...portable, agent_id: "../other" } }), "pattern");
});

test("grants come only from the user and task contexts stay short and at depth 0", () => {
  const { grant, taskContext } = fixtures();
  for (const issuer of ["pritha", "factory", "model", "agent"]) invalid("grant", { ...grant, issued_by: issuer }, "const");
  invalid("grant", { ...grant, provider_agent_id: grant.caller_agent_id }, "distinct");
  invalid("grant", { ...grant, expires_at: grant.issued_at }, "order");
  invalid("grant", { ...grant, revoked_at: "2026-11-14T00:00:00.000Z" }, "order");
  invalid("grant", { ...grant, deadline_ms: LIMITS.maxDeadlineMs + 1 }, "maximum");
  invalid("grant", { ...grant, data_categories: [] }, "minItems");
  invalid("grant", { ...grant, issued_at: "2026-11-15 09:00" }, "format");
  assert.ok(parseDocument("grant", { ...grant, revoked_at: "2026-11-16T00:00:00.000Z" }));
  invalid("taskContext", { ...taskContext, depth: 1 }, "maximum");
  invalid("taskContext", { ...taskContext, expires_at: "2026-11-15T09:15:00.001Z" }, "order");
  invalid("taskContext", { ...taskContext, expires_at: taskContext.issued_at }, "order");
  invalid("taskContext", { ...taskContext, token_sha256: "plain-token" }, "pattern");
});

test("a delegation request is validated, defaulted and refuses every host-owned field", () => {
  const { delegationRequest } = fixtures();
  assert.deepEqual(parseDelegationRequest(JSON.stringify(delegationRequest)), { ...delegationRequest, expected_output: "descriptor" });
  const { constraints, non_goals, deadline_ms, ...minimal } = delegationRequest;
  assert.deepEqual(parseDelegationRequest(minimal), { ...minimal, expected_output: "descriptor", constraints: [], non_goals: [], deadline_ms: null });
  for (const field of HOST_OWNED_FIELDS) {
    inputInvalid({ ...delegationRequest, [field]: "x" }, `host_owned_field:${field}`);
    inputInvalid({ ...delegationRequest, capability_ref: { ...delegationRequest.capability_ref, [field]: "x" } }, `host_owned_field:${field}`);
    inputInvalid({ ...delegationRequest, inputs: [{ ...delegationRequest.inputs[0], [field]: "x" }] }, `host_owned_field:${field}`);
  }
  // Unknown names are reported without echoing caller-supplied text.
  inputInvalid({ ...delegationRequest, "secret-looking-name": 1 }, "unknown_field");
  inputInvalid({ ...delegationRequest, inputs: [{ ...delegationRequest.inputs[0], url: "file:///etc/passwd" }] }, "unknown_field");
  const cases = [
    [{ goal: "" }, "invalid:goal"],
    [{ goal: "x".repeat(LIMITS.maxGoalLength + 1) }, "invalid:goal"],
    [{ constraints: Array.from({ length: 9 }, (_, index) => `c${index}`) }, "invalid:constraints"],
    [{ constraints: ["same", "same"] }, "invalid:constraints"],
    [{ non_goals: [""] }, "invalid:non_goals.0"],
    [{ inputs: [] }, "invalid:inputs"],
    [{ inputs: [delegationRequest.inputs[0], delegationRequest.inputs[0]] }, "invalid:inputs"],
    [{ inputs: [{ ...delegationRequest.inputs[0], media_type: "text/plain" }] }, "invalid:inputs.0.media_type"],
    [{ inputs: [{ ...delegationRequest.inputs[0], data: "text" }] }, "invalid:inputs.0.data"],
    [{ inputs: [{ ...delegationRequest.inputs[0], data_category: "Private Notes" }] }, "invalid:inputs.0.data_category"],
    [{ idempotency_key: "short" }, "invalid:idempotency_key"],
    [{ idempotency_key: "key with spaces 01" }, "invalid:idempotency_key"],
    [{ deadline_ms: 999 }, "invalid:deadline_ms"],
    [{ deadline_ms: LIMITS.maxDeadlineMs + 1 }, "invalid:deadline_ms"],
    [{ expected_output: "free-text" }, "invalid:expected_output"],
    [{ capability_ref: { capability_id: "Text Summarize", version_major: 1 } }, "invalid:capability_ref.capability_id"],
    [{ capability_ref: { capability_id: "text.summarize-bullets", version_major: "1" } }, "invalid:capability_ref.version_major"],
    [{ schema: SCHEMAS.envelope }, "invalid:schema"],
  ];
  for (const [patch, reason] of cases) inputInvalid({ ...delegationRequest, ...patch }, reason);
  const { goal, ...withoutGoal } = delegationRequest;
  inputInvalid(withoutGoal, "invalid:goal");
  inputInvalid("{", "request_not_json");
  inputInvalid("", "request_not_json");
  inputInvalid("[]", "invalid:request");
  inputInvalid("null", "invalid:request");
  inputInvalid("{\"__proto__\":{}}", "request_limits");
  inputInvalid(JSON.stringify({ ...delegationRequest, inputs: [{ ...delegationRequest.inputs[0], data: { nested: JSON.parse("[".repeat(40) + "]".repeat(40)) } }] }), "request_limits");
  const big = "x".repeat(LIMITS.maxInputBytes);
  inputInvalid({ ...delegationRequest, inputs: [{ ...delegationRequest.inputs[0], data: { text: big } }] }, "input_too_large");
  inputInvalid({ ...delegationRequest, goal: "x".repeat(30000) }, "request_too_large");
  // A reason never carries input text.
  try { parseDelegationRequest({ ...delegationRequest, goal: "" }); } catch (error) { assert.doesNotMatch(error.reason, /Summarize|Alpha/); }
});

test("the payload hash ignores key order, transport fields and defaults but not content", () => {
  const { delegationRequest, envelope } = fixtures();
  const request = parseDelegationRequest(delegationRequest);
  const hash = delegationPayloadHash(request);
  assert.equal(hash, GOLDEN_PAYLOAD_HASH);
  assert.equal(envelope.payload_hash, GOLDEN_PAYLOAD_HASH);
  assert.equal(delegationPayloadHash(parseDelegationRequest(reversed(delegationRequest))), hash);
  assert.equal(delegationPayloadHash(parseDelegationRequest({ ...delegationRequest, idempotency_key: "another-key-0002" })), hash);
  const { constraints, non_goals, deadline_ms, ...minimal } = delegationRequest;
  const defaulted = parseDelegationRequest(minimal);
  assert.equal(delegationPayloadHash(defaulted), delegationPayloadHash(parseDelegationRequest({ ...minimal, constraints: [], non_goals: [], deadline_ms: null, expected_output: "descriptor" })));
  const changed = patch => delegationPayloadHash(parseDelegationRequest({ ...delegationRequest, ...patch }));
  assert.notEqual(changed({ goal: `${delegationRequest.goal} ` }), hash);
  assert.notEqual(changed({ constraints: [...delegationRequest.constraints, "Second."] }), hash);
  assert.notEqual(changed({ constraints: ["B.", "A."] }), changed({ constraints: ["A.", "B."] }));
  assert.notEqual(changed({ deadline_ms: 30001 }), hash);
  assert.notEqual(changed({ capability_ref: { ...delegationRequest.capability_ref, version_major: 2 } }), hash);
  assert.notEqual(changed({ inputs: [{ ...delegationRequest.inputs[0], data: { ...delegationRequest.inputs[0].data, bullets: 3 } }] }), hash);
  assert.notEqual(changed({ inputs: [{ ...delegationRequest.inputs[0], data_category: "public-text" }] }), hash);
});

test("idempotency scope and task reference are deterministic and refuse ambiguous parts", () => {
  const { delegationRequest, taskContext, receipt, grant } = fixtures();
  const scope = idempotencyScope({ caller_agent_id: grant.caller_agent_id, root_ref: taskContext.root_ref, idempotency_key: delegationRequest.idempotency_key });
  assert.equal(scope, `peer:${grant.caller_agent_id}:${taskContext.root_ref}:${delegationRequest.idempotency_key}`);
  assert.equal(taskRefForScope(scope), GOLDEN_TASK_REF);
  assert.equal(receipt.task_ref, GOLDEN_TASK_REF);
  assert.notEqual(taskRefForScope(idempotencyScope({ caller_agent_id: "other-caller", root_ref: taskContext.root_ref, idempotency_key: delegationRequest.idempotency_key })), GOLDEN_TASK_REF);
  assert.ok(idempotencyScope({ caller_agent_id: "a", root_ref: "root_x", idempotency_key: "with:colons:ok" }));
  for (const parts of [{ caller_agent_id: "a:b", root_ref: "root_x", idempotency_key: "key-0001-ok" }, { caller_agent_id: "a", root_ref: "root:x", idempotency_key: "key-0001-ok" }, { caller_agent_id: "a", root_ref: "root_x", idempotency_key: "bad key" }, {}]) {
    assert.throws(() => idempotencyScope(parts), /communication_scope_invalid/);
  }
});

test("the envelope takes identity, version and budget from the host and pins the payload hash", () => {
  const { delegationRequest, envelope } = fixtures();
  const request = parseDelegationRequest(delegationRequest);
  const host = {
    root_ref: envelope.root_ref, delegation_ref: envelope.delegation_ref, caller_agent_id: envelope.caller_agent_id, receiver_agent_id: envelope.receiver_agent_id,
    capability_version: "1.0.0", descriptor_revision: envelope.descriptor_revision, grant_ref: envelope.grant_ref, budget_reservation_ref: envelope.budget_reservation_ref,
    trace_ref: envelope.trace_ref, deadline_ms: 30000, now: "2026-11-15T09:10:01.000Z",
  };
  assert.deepEqual(buildTaskEnvelope(request, host), envelope);
  const other = buildTaskEnvelope(request, { ...host, delegation_ref: newRef("del"), trace_ref: newRef("trace"), now: Date.parse("2026-11-15T11:00:00.000Z") });
  assert.equal(other.payload_hash, envelope.payload_hash);
  assert.equal(other.deadline_at, "2026-11-15T11:00:30.000Z");
  assert.deepEqual(other.input_refs, envelope.input_refs);
  assert.equal(envelope.input_refs[0].sha256, canonicalHash(delegationRequest.inputs[0].data));
  assert.throws(() => buildTaskEnvelope(request, { ...host, capability_version: "2.0.0" }), error => error.code === "peer_version_mismatch");
  assert.throws(() => buildTaskEnvelope(request, { ...host, now: undefined }), /communication_time_required/);
  assert.throws(() => buildTaskEnvelope(request, { ...host, now: "not a time" }), /communication_time_required/);
  assert.throws(() => buildTaskEnvelope(request, { ...host, receiver_agent_id: host.caller_agent_id }), error => error.keyword === "distinct");
  assert.throws(() => buildTaskEnvelope(request, { ...host, deadline_ms: LIMITS.maxDeadlineMs + 1 }), error => error.code === "communication_document_invalid");
  invalid("envelope", { ...envelope, depth: 2 }, "maximum");
  invalid("envelope", { ...envelope, parent_ref: "del_parent0000000000001" }, "type");
});

test("receipts and results carry an error exactly when their state needs one", () => {
  const { receipt, result, error } = fixtures();
  const failure = code => peerErrorDocument(code);
  assert.ok(parseDocument("receipt", { ...receipt, state: "rejected", error: failure("peer_busy") }));
  assert.ok(parseDocument("receipt", { ...receipt, created: false, state: "completed" }));
  invalid("receipt", { ...receipt, state: "rejected" }, "required");
  invalid("receipt", { ...receipt, error }, "state");
  invalid("receipt", { ...receipt, state: "outcome_unknown", error: failure("peer_executor_error") }, "state");
  invalid("receipt", { ...receipt, state: "reserved" }, "enum");
  const pending = { ...result, state: "dispatching", timing: { ...result.timing, finished_at: null }, validation: { output_schema: "not_run" }, usage: { ...result.usage, specialist_tokens: null, usage_known: false } };
  delete pending.result;
  assert.ok(parseDocument("result", pending));
  assert.ok(parseDocument("result", { ...pending, cancel_requested: true }));
  const finished = { ...pending, timing: result.timing };
  assert.ok(parseDocument("result", { ...finished, state: "canceled" }));
  assert.ok(parseDocument("result", { ...finished, state: "outcome_unknown", error: failure("peer_outcome_unknown") }));
  assert.ok(parseDocument("result", { ...finished, state: "failed", validation: { output_schema: "failed" }, error: failure("peer_result_invalid") }));
  assert.ok(parseDocument("result", { ...result, incomplete: true, incomplete_reason: "deadline_partial" }));
  invalid("result", finished, "state");
  invalid("result", { ...finished, state: "completed" }, "required");
  invalid("result", { ...result, state: "failed" }, "required");
  invalid("result", { ...result, state: "failed", error: failure("peer_executor_error") }, "state");
  invalid("result", { ...finished, state: "failed", validation: { output_schema: "failed" }, error: failure("peer_executor_error") }, "state");
  invalid("result", { ...result, validation: { output_schema: "not_run" } }, "state");
  invalid("result", { ...pending, timing: result.timing }, "state");
  invalid("result", { ...finished, state: "canceled", timing: pending.timing }, "state");
  invalid("result", { ...result, incomplete: true }, "required");
  invalid("result", { ...result, incomplete_reason: "deadline_partial" }, "required");
  invalid("result", { ...result, usage: { ...result.usage, usage_known: false } }, "usage_known");
  invalid("result", { ...result, usage: { ...result.usage, specialist_tokens: null } }, "usage_known");
  invalid("result", { ...result, result: { bullets: ["x".repeat(LIMITS.maxOutputBytes)] } }, "maxBytes");
  invalid("result", { ...finished, state: "failed", error: { ...failure("peer_executor_error"), retryable: true } }, "const");
  invalid("result", { ...finished, state: "failed", error: { ...failure("peer_executor_error"), reason: "Free text with spaces" } }, "pattern");
  invalid("result", { ...result, chain_of_thought: "..." }, "additionalProperties");
  // Only a task refused before admission was never admitted, and such a task was never dispatched.
  const refused = { ...finished, state: "rejected", error: failure("peer_busy"), timing: { admitted_at: null, dispatched_at: null, finished_at: result.timing.finished_at } };
  assert.ok(parseDocument("result", refused));
  invalid("result", { ...refused, timing: { ...refused.timing, dispatched_at: result.timing.dispatched_at } }, "state");
  invalid("result", { ...refused, state: "failed", error: failure("peer_executor_error") }, "state");
  invalid("result", { ...result, timing: { ...result.timing, admitted_at: null } }, "state");
  invalid("result", { ...pending, timing: { ...pending.timing, admitted_at: null } }, "state");
  assert.ok(!PUBLIC_STATES.includes("reserved"), "the internal pre-admission state is never public");
});

test("the JSON-Schema subset validates the supported keywords and reports declared paths only", () => {
  const schema = {
    type: "object",
    properties: {
      name: { type: "string", minLength: 2, maxLength: 4 },
      count: { type: "integer", minimum: 1, maximum: 3 },
      ratio: { type: "number" },
      flag: { type: ["boolean", "null"] },
      tags: { type: "array", items: { enum: ["a", "b"] }, minItems: 1, maxItems: 2, uniqueItems: true },
      fixed: { const: "x" },
      nested: { type: "object", properties: { inner: { type: "string" } }, required: ["inner"], additionalProperties: false },
      open: { type: "object" },
    },
    required: ["name", "count"],
    additionalProperties: false,
  };
  assert.ok(assertSchemaSubset(schema));
  const valid = { name: "Яблок".slice(0, 4), count: 2, ratio: 0.5, flag: null, tags: ["a", "b"], fixed: "x", nested: { inner: "y" }, open: { anything: [1, { deep: true }] } };
  assert.deepEqual(validateAgainstSchema(schema, valid), []);
  assert.deepEqual(validateAgainstSchema(schema, { name: "😀😀😀", count: 1 }), [], "length counts code points, not UTF-16 units");
  const errorsFor = patch => validateAgainstSchema(schema, { ...valid, ...patch });
  assert.deepEqual(errorsFor({ name: "a" }), [{ path: "/name", keyword: "minLength" }]);
  assert.deepEqual(errorsFor({ name: "abcde" }), [{ path: "/name", keyword: "maxLength" }]);
  assert.deepEqual(errorsFor({ count: 1.5 }), [{ path: "/count", keyword: "type" }]);
  assert.deepEqual(errorsFor({ count: 4 }), [{ path: "/count", keyword: "maximum" }]);
  assert.deepEqual(errorsFor({ count: 0 }), [{ path: "/count", keyword: "minimum" }]);
  assert.deepEqual(errorsFor({ ratio: "1" }), [{ path: "/ratio", keyword: "type" }]);
  assert.deepEqual(errorsFor({ flag: 0 }), [{ path: "/flag", keyword: "type" }]);
  assert.deepEqual(errorsFor({ tags: [] }), [{ path: "/tags", keyword: "minItems" }]);
  assert.deepEqual(errorsFor({ tags: ["a", "b", "a"] }), [{ path: "/tags", keyword: "maxItems" }]);
  assert.deepEqual(errorsFor({ tags: ["a", "a"] }), [{ path: "/tags", keyword: "uniqueItems" }]);
  assert.deepEqual(errorsFor({ tags: ["c"] }), [{ path: "/tags/0", keyword: "enum" }]);
  assert.deepEqual(errorsFor({ fixed: "y" }), [{ path: "/fixed", keyword: "const" }]);
  assert.deepEqual(errorsFor({ nested: {} }), [{ path: "/nested/inner", keyword: "required" }]);
  assert.deepEqual(errorsFor({ nested: { inner: "y", leaked_private_key_name: 1 } }), [{ path: "/nested", keyword: "additionalProperties" }]);
  assert.deepEqual(validateAgainstSchema(schema, { count: 2 }), [{ path: "/name", keyword: "required" }]);
  assert.deepEqual(validateAgainstSchema(schema, []), [{ path: "/", keyword: "type" }]);
  assert.equal(validateAgainstSchema({ type: "array", items: { type: "string" } }, Array.from({ length: 50 }, () => 1)).length, 20);
  for (const error of errorsFor({ unexpected_name: 1, nested: { inner: 1, another: 2 } })) assert.doesNotMatch(error.path, /unexpected_name|another/);
  const refused = [
    [{ type: "object", $ref: "#" }, "keyword"], [{ oneOf: [] }, "keyword"], [{ type: "string", pattern: "a" }, "keyword"], [{ type: "string", format: "email" }, "keyword"],
    [{ type: "text" }, "type"], [{ type: [] }, "type"], [{ type: ["string", "string"] }, "type"],
    [{ minLength: 3, maxLength: 2 }, "minLength"], [{ minimum: 2, maximum: 1 }, "minimum"], [{ minItems: -1 }, "minItems"], [{ maximum: Infinity }, "maximum"],
    [{ type: "object", required: ["missing"] }, "required"], [{ type: "object", properties: { a: {} }, required: ["a", "a"] }, "required"],
    [{ enum: [] }, "enum"], [{ enum: [{}] }, "enum"], [{ enum: [1, 1] }, "enum"], [{ const: [1] }, "const"],
    [{ additionalProperties: {} }, "additionalProperties"], [{ uniqueItems: 1 }, "uniqueItems"], [{ description: 1 }, "description"],
    [{ type: "object", properties: { "bad name": {} } }, "properties"], [{ type: "object", properties: [] }, "properties"],
    [{ items: [] }, "schema"], ["string", "schema"],
  ];
  for (const [candidate, keyword] of refused) assert.throws(() => assertSchemaSubset(candidate), error => error.code === "communication_document_invalid" && error.keyword === keyword, JSON.stringify(candidate));
  let deep = { type: "string" };
  for (let level = 0; level < 9; level++) deep = { type: "array", items: deep };
  assert.throws(() => assertSchemaSubset(deep), error => error.keyword === "maxDepth");
  const wide = { type: "object", properties: Object.fromEntries(Array.from({ length: 64 }, (_, index) => [`p${index}`, { type: "object", properties: { a: {}, b: {}, c: {}, d: {} } }])) };
  assert.throws(() => assertSchemaSubset(wide), error => error.keyword === "maxNodes");
});

test("peer errors use the catalog, a fixed message and identifier reasons", () => {
  for (const [code, { retryable }] of Object.entries(PEER_ERRORS)) {
    assert.match(code, /^peer_[a-z_]+$/);
    const error = peerError(code);
    assert.equal(error.message, "The peer request could not complete.");
    assert.deepEqual(peerErrorDocument(error), { schema: SCHEMAS.error, code, retryable });
    assert.ok(parseDocument("error", peerErrorDocument(error)));
  }
  assert.deepEqual(peerErrorDocument(peerError("peer_unavailable", "host_draining")), { schema: SCHEMAS.error, code: "peer_unavailable", retryable: true, reason: "host_draining" });
  assert.deepEqual(peerErrorDocument("peer_busy"), { schema: SCHEMAS.error, code: "peer_busy", retryable: true });
  assert.throws(() => peerError("agent_runtime_unavailable"), /peer_error_code_unknown/);
  assert.throws(() => peerError("peer_busy", "Contains a sentence."), /peer_error_reason_invalid/);
  assert.throws(() => peerError("peer_busy", "x".repeat(121)), /peer_error_reason_invalid/);
  assert.throws(() => peerErrorDocument(new Error("raw")), /peer_error_code_unknown/);
  for (const code of ["peer_delivery_unknown", "peer_unavailable", "peer_busy", "peer_cancellation_pending"]) assert.equal(PEER_ERRORS[code].retryable, true);
  assert.equal(PEER_ERRORS.peer_outcome_unknown.retryable, false, "lost work is never resent automatically");
});

test("references are opaque, prefixed and unique", () => {
  const refs = new Set(Array.from({ length: 200 }, () => newRef("root")));
  assert.equal(refs.size, 200);
  for (const ref of refs) assert.match(ref, /^root_[A-Za-z0-9_-]{24}$/);
  assert.throws(() => newRef("Root"), /communication_ref_prefix_invalid/);
  assert.throws(() => newRef("x"), /communication_ref_prefix_invalid/);
});
