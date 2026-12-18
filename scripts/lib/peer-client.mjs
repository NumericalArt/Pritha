// Child-side client for delegating one subtask to another agent through the
// Pritha host: discover, describe, delegate, get, cancel, and wait (polling).
// The factory copies this file into a caller agent's project. It imports only
// Node built-ins, so its hash-bound source list is this one file.
//
// The host owns identity, grants, budgets and the task record. This client
// sends only what the caller's code names: a capability reference, a goal and
// one JSON input with its data category. An argument it does not know is
// refused, so history, memory or an identity field cannot ride along.
//
// The connection comes from the Start environment (PRITHA_PEER_URL and
// PRITHA_PEER_TOKEN); the task context comes from the header of the request
// the agent is serving (`taskContextFrom`). None of the three is logged,
// stored or put into an error, and the token goes only to the loopback host
// route.
//
// One subtask is one task. The default idempotency key is a hash of the task
// context, the capability and the canonical input, so a repeated `delegate`
// for the same subtask returns the existing task. A request without an answer
// is sent again unchanged a bounded number of times and then fails as
// `peer_delivery_unknown`; a later call with the same arguments still uses the
// same key. Only the caller starts a new attempt after a task has ended, by
// passing the next `attempt` number.
import { createHash } from "node:crypto";

/** Header of a host-routed request that carries the task context to a caller. */
export const TASK_CONTEXT_HEADER = "x-pritha-task-context";
export const PEER_STATES = Object.freeze(["admitted", "dispatching", "completed", "failed", "rejected", "canceled", "outcome_unknown"]);
export const TERMINAL_PEER_STATES = Object.freeze(["completed", "failed", "rejected", "canceled", "outcome_unknown"]);

const SCHEMAS = Object.freeze({
  request: "pritha-peer-delegation-request-v1", receipt: "pritha-peer-receipt-v1", result: "pritha-peer-result-v1", error: "pritha-peer-error-v1",
});
const PEER_URL = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/api\/agent-communication$/;
const PEER_TOKEN = /^[a-f0-9]{64}$/;
const TASK_CONTEXT = /^(ctx_[A-Za-z0-9_-]{16,96})\.[a-f0-9]{64}$/;
const TASK_REF = /^[a-f0-9]{64}$/;
const CAPABILITY = /^([a-z][a-z0-9-]{0,62}(?:\.[a-z][a-z0-9-]{0,62}){0,4})@(0|[1-9][0-9]{0,5})$/;
const DATA_CATEGORY = /^[a-z][a-z0-9-]{0,63}$/;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const ERROR_CODE = /^peer_[a-z_]{2,60}$/;
const ERROR_REASON = /^[a-z][a-z0-9_.:-]{0,119}$/;
const MAX_REQUEST_BYTES = 40960; // the host route's body limit
const MAX_INPUT_BYTES = 16384; // one input part
const MAX_RESPONSE_BYTES = 262144; // three descriptors of 64 KB and their frame
const MAX_CANDIDATES = 3;
const MAX_WAIT_MS = 190000; // the longest deadline (180 s) and a margin
const MAX_POLL_MS = 2000;
/** Client settings: default, minimum, maximum. */
const SETTINGS = Object.freeze({
  requestTimeoutMs: [10000, 100, 30000], // one request to the host
  retries: [2, 0, 5], // further sends of the same request when no answer came
  retryDelayMs: [250, 0, 5000], // grows with each retry
  pollMs: [250, 10, 5000], // first polling interval of `wait`
  waitGraceMs: [2000, 0, 10000], // `wait` reads this long past the task deadline
});
const OPTIONS = Object.freeze(["environment", "fetchImpl", ...Object.keys(SETTINGS)]);
const DISCOVER_FIELDS = Object.freeze(["capability", "goal", "data_categories", "input_sample"]);
const DESCRIBE_FIELDS = Object.freeze(["agent_id", "capability", "descriptor_revision"]);
const DELEGATE_FIELDS = Object.freeze(["context", "capability", "goal", "input", "data_category", "constraints", "non_goals", "deadline_ms", "idempotency_key", "attempt"]);
/** `retryable` of the errors this client raises itself. */
const LOCAL_ERRORS = Object.freeze({ peer_unavailable: true, peer_delivery_unknown: true, peer_input_invalid: false, peer_authorization_denied: false });

/** A typed `peer_*` error with a fixed message: `code`, `retryable` and an
 * optional identifier `reason`. A `peer_delivery_unknown` from `delegate` also
 * carries the `idempotency_key` that was sent. */
export class PeerClientError extends Error {
  constructor(code, retryable, reason) {
    super("The peer request could not complete.");
    this.name = "PeerClientError";
    this.code = code;
    this.retryable = retryable;
    if (reason !== undefined) this.reason = reason;
  }
}
const fail = (code, reason) => new PeerClientError(code, LOCAL_ERRORS[code], reason);

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Sorted keys, no insignificant whitespace; refuses what JSON cannot hold,
 * so an undefined field never drops silently out of a hash or a request. */
function canonicalJson(value) {
  if (value === null) return "null";
  switch (typeof value) {
    case "string": return JSON.stringify(value);
    case "boolean": return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) throw new Error("canonical_json_number_invalid");
      return JSON.stringify(value);
    case "object":
      if (Array.isArray(value)) {
        const items = [];
        for (let index = 0; index < value.length; index++) items.push(canonicalJson(value[index]));
        return `[${items.join(",")}]`;
      }
      if (!isPlainObject(value)) throw new Error("canonical_json_value_invalid");
      return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
    default: throw new Error("canonical_json_value_invalid");
  }
}
const sha256Hex = text => createHash("sha256").update(text, "utf8").digest("hex");

/** The task context of the request being served, or null. `headers` is a
 * Node request's `headers` object or a `Headers` instance. */
export function taskContextFrom(headers) {
  let value;
  try { value = typeof headers?.get === "function" ? headers.get(TASK_CONTEXT_HEADER) : headers?.[TASK_CONTEXT_HEADER]; } catch { return null; }
  return typeof value === "string" && TASK_CONTEXT.test(value) ? value : null;
}

function connectionFrom(environment) {
  const url = environment?.PRITHA_PEER_URL, token = environment?.PRITHA_PEER_TOKEN;
  const port = typeof url === "string" ? Number(url.match(PEER_URL)?.[1]) : NaN;
  if (!(port >= 1 && port <= 65535) || typeof token !== "string" || !PEER_TOKEN.test(token)) throw fail("peer_unavailable", "not_connected");
  return { url, token };
}

function settingsFrom(options) {
  if (!isPlainObject(options) || Object.keys(options).some(name => !OPTIONS.includes(name))) throw fail("peer_input_invalid", "invalid:options");
  const settings = {};
  for (const [name, [fallback, minimum, maximum]] of Object.entries(SETTINGS)) {
    const value = options[name] ?? fallback;
    if (!Number.isSafeInteger(value) || value < minimum || value > maximum) throw fail("peer_input_invalid", "invalid:options");
    settings[name] = value;
  }
  return settings;
}

function named(args, allowed) {
  if (!isPlainObject(args)) throw fail("peer_input_invalid", "invalid:arguments");
  // The name is caller text and is not echoed.
  if (Object.keys(args).some(name => !allowed.includes(name))) throw fail("peer_input_invalid", "unknown_field");
  return args;
}

/** `"capability.id@major"` or `{ capability_id, version_major }`. */
function capabilityRef(value) {
  if (typeof value === "string") {
    const match = value.match(CAPABILITY);
    if (match) return { capability_id: match[1], version_major: Number(match[2]) };
  } else if (isPlainObject(value) && Object.keys(value).length === 2 && typeof value.capability_id === "string"
    && Number.isSafeInteger(value.version_major) && CAPABILITY.test(`${value.capability_id}@${value.version_major}`)) {
    return { capability_id: value.capability_id, version_major: value.version_major };
  }
  throw fail("peer_input_invalid", "invalid:capability");
}

/** A task reference, or a receipt or result that names one. */
function taskRefOf(task) {
  const ref = typeof task === "string" ? task : isPlainObject(task) ? task.task_ref : undefined;
  if (typeof ref !== "string" || !TASK_REF.test(ref)) throw fail("peer_input_invalid", "invalid:task_ref");
  return ref;
}

function wireText(value) {
  let text;
  try { text = canonicalJson(value); } catch { throw fail("peer_input_invalid", "invalid:request"); }
  if (Buffer.byteLength(text, "utf8") > MAX_REQUEST_BYTES) throw fail("peer_input_invalid", "request_too_large");
  return text;
}

const validError = error => isPlainObject(error) && error.schema === SCHEMAS.error && typeof error.code === "string" && ERROR_CODE.test(error.code)
  && typeof error.retryable === "boolean" && (error.reason === undefined || (typeof error.reason === "string" && ERROR_REASON.test(error.reason)));
const optionalError = document => document.error === undefined || validError(document.error);

/** The host's answer when it is a well-formed document for this operation,
 * otherwise null: an answer that cannot be read is no answer. */
function checkedAnswer(operation, status, value, taskRef) {
  if (!isPlainObject(value)) return null;
  if (value.ok === false) return status >= 400 && validError(value.error) ? value : null;
  if (value.ok !== true || !(status === 200 || (status === 202 && operation === "cancel"))) return null;
  switch (operation) {
    case "discover":
      return Array.isArray(value.candidates) && value.candidates.length <= MAX_CANDIDATES && value.candidates.every(isPlainObject) && optionalError(value) ? value : null;
    case "describe":
      return isPlainObject(value.descriptor) && typeof value.pinned === "boolean" ? value : null;
    case "delegate": {
      const receipt = value.receipt;
      return isPlainObject(receipt) && receipt.schema === SCHEMAS.receipt && typeof receipt.task_ref === "string" && TASK_REF.test(receipt.task_ref)
        && PEER_STATES.includes(receipt.state) && typeof receipt.deadline_at === "string" && Number.isFinite(Date.parse(receipt.deadline_at))
        && typeof receipt.created === "boolean" && optionalError(receipt) ? value : null;
    }
    default: {
      const result = value.result;
      return isPlainObject(result) && result.schema === SCHEMAS.result && result.task_ref === taskRef && PEER_STATES.includes(result.state)
        && (result.state !== "completed" || isPlainObject(result.result)) && optionalError(result) ? value : null;
    }
  }
}

async function boundedText(response) {
  if (!response.body) throw new Error("peer_response_empty");
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > MAX_RESPONSE_BYTES) throw new Error("peer_response_too_large");
    chunks.push(chunk);
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
}

/** Resolves after `ms` or as soon as `signal` aborts. */
function sleep(ms, signal) {
  return new Promise(resolve => {
    if (ms <= 0 || signal?.aborted) { resolve(); return; }
    const done = () => { clearTimeout(timer); signal?.removeEventListener("abort", done); resolve(); };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/** Options: `environment` (by default the process environment), `fetchImpl`, and the
 * bounded settings `requestTimeoutMs`, `retries`, `retryDelayMs`, `pollMs`
 * and `waitGraceMs`. Creating a client never fails for a missing connection:
 * every operation then throws `peer_unavailable` with the reason
 * `not_connected`, so an agent started outside Pritha can still answer with
 * its declared fallback. */
export function createPeerClient(options = {}) {
  const settings = settingsFrom(options);
  const environment = options.environment ?? process.env;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  /** One request. Null when no usable answer came; nothing about the failure
   * is kept, because a transport error can name the address. */
  async function once(connection, operation, body, { context, taskRef, signal, timeoutMs }) {
    const own = new AbortController();
    const signals = [own.signal, AbortSignal.timeout(timeoutMs)];
    if (signal) signals.push(signal);
    try {
      const response = await fetchImpl(connection.url, {
        method: "POST",
        headers: { authorization: `Bearer ${connection.token}`, "content-type": "application/json", accept: "application/json", ...(context ? { [TASK_CONTEXT_HEADER]: context } : {}) },
        body, redirect: "error", signal: AbortSignal.any(signals),
      });
      return checkedAnswer(operation, response.status, JSON.parse(await boundedText(response)), taskRef);
    } catch { return null; }
    finally { own.abort(); } // releases a body that was not read to its end
  }

  /** Sends one request and, when no answer comes, the same bytes again up to
   * `retries` times. A typed refusal from the host is thrown at once. */
  async function exchange(connection, operation, body, { context, taskRef, signal, retries = settings.retries, timeoutMs = settings.requestTimeoutMs } = {}) {
    for (let sent = 0; ; sent++) {
      if (signal?.aborted) throw fail("peer_delivery_unknown", "aborted");
      const answer = await once(connection, operation, body, { context, taskRef, signal, timeoutMs });
      if (answer?.ok) return answer;
      if (answer) throw new PeerClientError(answer.error.code, answer.error.retryable, answer.error.reason);
      if (signal?.aborted) throw fail("peer_delivery_unknown", "aborted");
      if (sent >= retries) throw fail("peer_delivery_unknown", "no_response");
      await sleep(settings.retryDelayMs * (sent + 1), signal);
    }
  }

  /** Enrolled capabilities this caller holds a grant for: up to three
   * candidates, best first. No match is a valid empty answer, not an error. */
  async function discover(args, { signal } = {}) {
    const connection = connectionFrom(environment);
    const { capability, ...filters } = named(args, DISCOVER_FIELDS);
    const answer = await exchange(connection, "discover", wireText({ operation: "discover", query: { ...capabilityRef(capability), ...filters } }), { signal });
    return { candidates: answer.candidates, ...(answer.error ? { error: answer.error } : {}) };
  }

  /** One provider's current descriptor and whether the grant still pins it. */
  async function describe(args, { signal } = {}) {
    const connection = connectionFrom(environment);
    const { capability, ...rest } = named(args, DESCRIBE_FIELDS);
    const answer = await exchange(connection, "describe", wireText({ operation: "describe", query: { ...capabilityRef(capability), ...rest } }), { signal });
    return { descriptor: answer.descriptor, pinned: answer.pinned };
  }

  /** Asks the host to run one subtask and returns its receipt. Arguments:
   * `context` (from `taskContextFrom`), `capability`, `goal`, `input` (one JSON
   * object), `data_category`, and optionally `constraints`, `non_goals`,
   * `deadline_ms`, and either `attempt` (1 by default) or `idempotency_key`.
   * A refusal before a task exists is thrown; once a task exists, a refusal is
   * the terminal state in the receipt. */
  async function delegate(args, { signal } = {}) {
    const connection = connectionFrom(environment);
    const given = named(args, DELEGATE_FIELDS);
    if (given.context === undefined || given.context === null || given.context === "") throw fail("peer_authorization_denied", "context_missing");
    const contextId = typeof given.context === "string" ? given.context.match(TASK_CONTEXT)?.[1] : undefined;
    if (!contextId) throw fail("peer_authorization_denied", "context_invalid");
    const capability = capabilityRef(given.capability);
    if (typeof given.goal !== "string" || !given.goal) throw fail("peer_input_invalid", "invalid:goal");
    if (typeof given.data_category !== "string" || !DATA_CATEGORY.test(given.data_category)) throw fail("peer_input_invalid", "invalid:data_category");
    if (!isPlainObject(given.input)) throw fail("peer_input_invalid", "invalid:input");
    let inputText;
    try { inputText = canonicalJson(given.input); } catch { throw fail("peer_input_invalid", "invalid:input"); }
    if (Buffer.byteLength(inputText, "utf8") > MAX_INPUT_BYTES) throw fail("peer_input_invalid", "input_too_large");
    const inputs = [{ media_type: "application/json", data_category: given.data_category, data: given.input }];

    let key = given.idempotency_key;
    if (key !== undefined) {
      if (typeof key !== "string" || !IDEMPOTENCY_KEY.test(key)) throw fail("peer_input_invalid", "invalid:idempotency_key");
      // An explicit key is the caller's own attempt bookkeeping.
      if (given.attempt !== undefined) throw fail("peer_input_invalid", "invalid:attempt");
    } else {
      const attempt = given.attempt === undefined ? 1 : given.attempt;
      if (!Number.isSafeInteger(attempt) || attempt < 1 || attempt > 99) throw fail("peer_input_invalid", "invalid:attempt");
      key = `auto.${attempt}.${sha256Hex(canonicalJson({ context_id: contextId, capability_ref: capability, inputs }))}`;
    }
    const request = { schema: SCHEMAS.request, capability_ref: capability, goal: given.goal, inputs, idempotency_key: key };
    for (const name of ["constraints", "non_goals", "deadline_ms"]) if (given[name] !== undefined) request[name] = given[name];
    const body = wireText({ operation: "delegate", request });
    try { return (await exchange(connection, "delegate", body, { context: given.context, signal })).receipt; }
    catch (error) {
      if (error instanceof PeerClientError && error.code === "peer_delivery_unknown") error.idempotency_key = key;
      throw error;
    }
  }

  /** The task's current result document. `task` is a reference or a receipt. */
  async function get(task, { signal } = {}) {
    const connection = connectionFrom(environment);
    const taskRef = taskRefOf(task);
    return (await exchange(connection, "get", wireText({ operation: "get", task_ref: taskRef }), { taskRef, signal })).result;
  }

  /** Asks the host to stop the task and returns its result document. The task
   * ends as `canceled` only if the host observes the stop before an answer. */
  async function cancel(task, { signal } = {}) {
    const connection = connectionFrom(environment);
    const taskRef = taskRefOf(task);
    return (await exchange(connection, "cancel", wireText({ operation: "cancel", task_ref: taskRef }), { taskRef, signal })).result;
  }

  /** Polls until the task is terminal or its time is up, and returns the last
   * result document; check its `state`. The time is the receipt's deadline
   * plus a grace, an optional `timeoutMs`, and never more than 190 s. A poll
   * without an answer is tried again within that time; when the time ends on
   * such a poll, `peer_delivery_unknown` is thrown. Nothing is canceled here. */
  async function wait(task, { signal, timeoutMs } = {}) {
    const connection = connectionFrom(environment);
    const taskRef = taskRefOf(task);
    if (timeoutMs !== undefined && (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_WAIT_MS)) throw fail("peer_input_invalid", "invalid:timeout");
    const started = Date.now();
    let stopAt = started + (timeoutMs ?? MAX_WAIT_MS);
    const deadlineAt = isPlainObject(task) && typeof task.deadline_at === "string" ? Date.parse(task.deadline_at) : NaN;
    if (Number.isFinite(deadlineAt)) stopAt = Math.min(stopAt, deadlineAt + settings.waitGraceMs);
    const body = wireText({ operation: "get", task_ref: taskRef });
    let interval = settings.pollMs, last = null, lost = null;
    for (;;) {
      const left = stopAt - Date.now();
      try {
        // The polling is the retry, and no request outlives the remaining time.
        last = (await exchange(connection, "get", body, { taskRef, signal, retries: 0, timeoutMs: Math.max(100, Math.min(settings.requestTimeoutMs, left)) })).result;
        lost = null;
        if (TERMINAL_PEER_STATES.includes(last.state)) return last;
      } catch (error) {
        if (!(error instanceof PeerClientError) || error.code !== "peer_delivery_unknown" || error.reason === "aborted") throw error;
        lost = error;
      }
      const remaining = stopAt - Date.now();
      if (remaining <= 0) {
        if (lost) throw lost; // the time ended on a poll without an answer
        return last;
      }
      await sleep(Math.min(interval, remaining), signal); // an abort ends the sleep; the next request then refuses
      interval = Math.min(Math.ceil(interval * 1.5), Math.max(settings.pollMs, MAX_POLL_MS));
    }
  }

  return { discover, describe, delegate, get, cancel, wait };
}
