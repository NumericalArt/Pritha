// Host communicator: the five operations a caller agent may use (discover,
// describe, delegate, get, cancel). It is deterministic host code and calls no
// model. Identity always comes from the peer token, never from a request body.
//
// Delegation follows plan 6.9. Policy admits and reserves (steps 1-8); here
// the task takes the specialist's single execution claim (9), the specialist
// is observed (10) and the task becomes `admitted` before the receipt is
// returned (11). Dispatch then runs in this process: `dispatching` is stored
// before the one request leaves, and the terminal record is written only by
// the owner that still holds its claim, against the task's current revision.
// A request is never sent twice: a repeated key returns the existing task, and
// a task whose owner is lost ends as `outcome_unknown`.
import path from "node:path";
import { resolvePrithaRoot, resolvePrithaStateRoot } from "../lib/paths.mjs";
import { LIMITS, PeerError, canonicalJson, peerError, validateAgainstSchema } from "./contracts.mjs";
import { describeCapability, discoverCapabilities, resolveBinding } from "./directory.mjs";
import { TASK_KIND, admitDelegation, hostSwitch, listGrants, verifyPeerToken } from "./policy.mjs";
import { PayloadStoreError, PAYLOAD_MEDIA_TYPE, readPayload, writePayload } from "./artifacts.mjs";
import {
  capabilityResource, claimDetail, claimOwner, receiptFor, reconcilePeerTasks, resultFor, settleTask, taskKey, terminalPatch,
} from "./task-projection.mjs";
import { executeApiProcess, observeApiProcess } from "./adapters/api-process.mjs";

const TASK_REF = /^[a-f0-9]{64}$/;
const UNKNOWN_USAGE = Object.freeze({ tokens: null, known: false });
const isPlainObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
/** Coordinator databases already reconciled by this process. */
const reconciled = new Set();

function context(options = {}) {
  const root = path.resolve(options.root || resolvePrithaRoot());
  const stateRoot = resolvePrithaStateRoot({ ...options, root });
  return { ...options, root, stateRoot };
}

/** What the specialist's answer means for the task. `sent: false` means the
 * product request certainly never left, so the reservation can be released. */
function verdictOf(outcome, abortedBy, descriptor) {
  const failed = (code, reason, extra = {}) => ({ state: "failed", error: peerError(code, reason), sent: true, ...extra });
  switch (outcome.kind) {
    case "output": {
      const output = outcome.output;
      const invalid = reason => failed("peer_result_invalid", reason, { validation: "failed" });
      if (!isPlainObject(output)) return invalid("output_not_object");
      let bytes;
      try { bytes = Buffer.byteLength(canonicalJson(output), "utf8"); } catch { return invalid("output_not_json"); }
      if (bytes > Math.min(descriptor.portable.limits.max_output_bytes, LIMITS.maxOutputBytes)) return invalid("output_too_large");
      if (validateAgainstSchema(descriptor.portable.output_schema, output).length) return invalid("output_schema");
      return { state: "completed", validation: "passed", output, sent: true };
    }
    case "http_error": return failed("peer_executor_error", `http_${Number.isSafeInteger(outcome.status) ? outcome.status : 0}`);
    case "aborted":
      if (abortedBy === "cancel") return { state: "canceled", sent: true };
      return abortedBy === "deadline" ? failed("peer_deadline_exceeded") : failed("peer_executor_error", "timeout");
    case "invalid_response": return failed("peer_result_invalid", outcome.reason === "output_too_large" ? "output_too_large" : "response_invalid", { validation: "failed" });
    case "not_sent": return { state: "failed", error: peerError("peer_unavailable", "not_running"), sent: false };
    case "input_unavailable": return { state: "failed", error: peerError("peer_executor_error", "input_unavailable"), sent: false };
    default: return failed("peer_executor_error", "unavailable");
  }
}

/** Options: `coordinator` (required), the instance (`root`, `stateRoot`,
 * `agentParent`), `usageMeter` (`begin(provider_agent_id)` → handle or null,
 * `end(handle)` → `{tokens, known}`; without it usage is unknown and the
 * reservation stays charged), `onInternalError`, and for tests `now`,
 * `readiness`, `orphanGraceMs`, `hooks.beforeDispatch`, `observeExecutor`,
 * `executeExecutor`. */
export function createCommunicator(options = {}) {
  const base = context(options);
  const { coordinator } = base;
  if (!coordinator) throw new Error("communication_coordinator_required");
  const observe = options.observeExecutor || observeApiProcess;
  const execute = options.executeExecutor || executeApiProcess;
  const meter = options.usageMeter || null;
  /** Dispatches owned by this process: task id → `{controller, abortedBy, done}`. */
  const inflight = new Map();

  const nowMs = () => (base.now === undefined ? Date.now() : Date.parse(base.now));
  const iso = () => new Date(nowMs()).toISOString();
  const internal = error => { try { options.onInternalError?.(error); } catch { /* reporting must not change the outcome */ } };

  function reconcileOnce() {
    if (reconciled.has(coordinator.file)) return;
    try { reconcilePeerTasks(base); } catch (error) { internal(error); throw peerError("peer_unavailable", "host_recovering"); }
    reconciled.add(coordinator.file);
  }

  /** Moves a task out of one of `from` states against its current revision.
   * `moved: false` returns the task as someone else left it: a terminal state
   * is final, and an owner whose claim is gone writes nothing. */
  function transition(task, from, patch, lease) {
    const key = taskKey(task);
    for (let attempt = 0; attempt < 8; attempt++) {
      const current = coordinator.getIntent(key);
      if (!current || !from.includes(current.state)) return { task: current, moved: false };
      if (lease) {
        try { lease.assertOwned(); }
        catch (error) { if (error.code !== "execution_owner_changed") throw error; return { task: current, moved: false }; }
      }
      try { return { task: coordinator.updateIntent(key, typeof patch === "function" ? patch(current) : patch, current.revision), moved: true }; }
      catch (error) { if (error.code !== "execution_revision_conflict") throw error; }
    }
    throw new Error("communication_task_contended");
  }

  /** True while the task is still dispatching under this owner's claim. */
  function stillOwner(task, lease) {
    if (coordinator.getIntent(taskKey(task))?.state !== "dispatching") return false;
    try { lease.assertOwned(); return true; }
    catch (error) { if (error.code !== "execution_owner_changed") throw error; return false; }
  }

  /** Writes a terminal record, then settles its budget reservation. A failure
   * between the two leaves the reservation charged, which is the safe side. */
  function end(task, from, state, fields, lease) {
    const ended = transition(task, from, terminalPatch(state, { at: iso(), ...fields }), lease);
    if (ended.moved) { try { settleTask(ended.task, base); } catch (error) { internal(error); } }
    return ended;
  }

  function usageBegin(provider) {
    if (!meter) return null;
    try { return meter.begin(provider) ?? null; } catch (error) { internal(error); return null; }
  }
  function usageEnd(handle) {
    if (handle === null) return UNKNOWN_USAGE;
    try {
      const value = meter.end(handle);
      if (value?.known === true && Number.isSafeInteger(value.tokens) && value.tokens >= 0 && value.tokens <= LIMITS.maxReservedTokens) return { tokens: value.tokens, known: true };
    } catch (error) { internal(error); }
    return UNKNOWN_USAGE;
  }

  function ownedTask(token, taskRef) {
    const { caller_agent_id: caller } = verifyPeerToken(token, base);
    if (typeof taskRef !== "string" || !TASK_REF.test(taskRef)) throw peerError("peer_input_invalid", "invalid:task_ref");
    const task = coordinator.getIntentById(taskRef);
    // Another caller's task is indistinguishable from one that does not exist.
    if (!task || task.kind !== TASK_KIND || task.caller_agent_id !== caller) throw peerError("peer_authorization_denied", "task_not_found");
    return task;
  }

  function project(task) {
    let result;
    if (task.state === "completed") {
      try { result = readPayload("result", task.result_sha256, base).data; }
      catch (error) { throw peerError("peer_artifact_rejected", error instanceof PayloadStoreError && error.code === "payload_missing" ? "result_expired" : "result_unreadable"); }
    }
    return resultFor(task, result);
  }

  // -------------------------------------------------------------------------
  // Dispatch: one request, owned by this process until its terminal record.

  function startDispatch(task, lease, binding, runtime, descriptor) {
    const entry = { controller: new AbortController(), abortedBy: null, done: null };
    inflight.set(task.id, entry);
    entry.done = run().catch(internal).finally(() => {
      inflight.delete(task.id);
      try { lease.release(); } catch (error) { internal(error); }
    });

    async function run() {
      if (options.hooks?.beforeDispatch) await options.hooks.beforeDispatch(task);
      const remaining = Date.parse(task.envelope.deadline_at) - nowMs();
      if (remaining <= 0) { end(task, ["admitted"], "failed", { error: peerError("peer_deadline_exceeded"), settlement: "released" }, lease); return; }
      // Stored before the request leaves: from here a lost owner means an unknown outcome.
      const started = transition(task, ["admitted"], { state: "dispatching", dispatchedAt: iso() }, lease);
      if (!started.moved) return; // canceled or reconciled first: nothing is sent
      const usageHandle = usageBegin(task.provider_agent_id);
      const timer = setTimeout(() => { entry.abortedBy ||= "deadline"; entry.controller.abort(); }, remaining);
      let outcome;
      try {
        let input;
        try { input = readPayload("input", task.envelope.input_refs[0].sha256, base).data; } catch (error) { internal(error); }
        outcome = input === undefined ? { kind: "input_unavailable" }
          : await execute({ projectPath: binding.projectPath, upstream: runtime.upstream, route: binding.route, input, signal: entry.controller.signal }, base);
      } catch (error) { internal(error); outcome = { kind: "unavailable" }; }
      finally { clearTimeout(timer); }
      const usage = usageEnd(usageHandle);

      let verdict = verdictOf(outcome, entry.abortedBy, descriptor);
      const extra = {};
      // An owner that has lost the task keeps nothing of a late answer.
      if (verdict.state === "completed" && stillOwner(started.task, lease)) {
        try { extra.result_sha256 = writePayload("result", { media_type: PAYLOAD_MEDIA_TYPE, data: verdict.output }, { ...base, maxBytes: descriptor.portable.limits.max_output_bytes }).sha256; }
        catch (error) { internal(error); verdict = { state: "failed", error: peerError("peer_executor_error", "result_not_stored"), sent: true }; }
      }
      const settlement = !verdict.sent ? "released" : usage.known ? "measured" : "unknown";
      end(started.task, ["dispatching"], verdict.state, {
        error: verdict.error || null, validation: verdict.validation || null, settlement, usage: verdict.sent ? usage : UNKNOWN_USAGE, extra,
      }, lease);
    }
  }

  // -------------------------------------------------------------------------
  // The five operations.

  async function discover({ token, query } = {}) {
    const { caller_agent_id: caller } = verifyPeerToken(token, base);
    if (!isPlainObject(query)) throw peerError("peer_input_invalid", "invalid:query");
    if (Object.hasOwn(query, "caller_agent_id")) throw peerError("peer_input_invalid", "host_owned_field:caller_agent_id");
    return discoverCapabilities({ ...query, caller_agent_id: caller }, { ...base, grants: listGrants(base) });
  }

  async function describe({ token, query } = {}) {
    const { caller_agent_id: caller } = verifyPeerToken(token, base);
    if (!isPlainObject(query)) throw peerError("peer_input_invalid", "invalid:query");
    if (Object.hasOwn(query, "caller_agent_id")) throw peerError("peer_input_invalid", "host_owned_field:caller_agent_id");
    return describeCapability({ ...query, caller_agent_id: caller }, { ...base, grants: listGrants(base) });
  }

  /** Returns a receipt. A refusal before a task exists throws a typed error;
   * once the task exists, a refusal is its terminal state in the receipt.
   * `expect` is what a binding expects of the admission (see `admitDelegation`). */
  async function delegate({ token, contextHeader, body, expect } = {}) {
    reconcileOnce();
    // The host switch and a drain refuse before any task exists; records and
    // existing tasks are untouched and stay readable.
    if (!hostSwitch(base).enabled) throw peerError("peer_unavailable", "disabled");
    if (!coordinator.admission().enabled) throw peerError("peer_unavailable", "host_draining");
    const admitted = await admitDelegation({ token, contextHeader, body, expect }, base);
    const task = admitted.intent;
    if (!admitted.created) return receiptFor(task, false);
    const { descriptor, request } = admitted;
    // A refused task is terminal and its reservation returns. If something else
    // ended it first, the receipt reports that state.
    const reject = error => {
      const ended = end(task, ["reserved"], "rejected", { error, settlement: "released" });
      if (!ended.task) throw peerError("peer_unavailable", "admission_failed");
      return receiptFor(ended.task, true);
    };
    let lease = null, handedOver = false;
    try {
      // The task is reserved first, so a prune that runs now sees its owner.
      writePayload("input", request.inputs[0], { ...base, maxBytes: descriptor.portable.limits.max_input_bytes });
      try { lease = coordinator.claim([capabilityResource(task)], claimOwner(task), { kind: "turn", detail: claimDetail(task) }); }
      catch (error) {
        if (error.code !== "execution_draining") throw error;
        return reject(peerError("peer_unavailable", "host_draining"));
      }
      if (!lease) return reject(peerError("peer_busy", "provider_busy"));
      const binding = await resolveBinding(task.binding_ref, base);
      const runtime = binding ? await observe(binding.projectPath, base) : { running: false };
      if (!runtime.running) return reject(peerError("peer_unavailable", "not_running"));
      const admittedTask = transition(task, ["reserved"], { state: "admitted", admittedAt: iso() }, lease);
      if (!admittedTask.moved) return receiptFor(admittedTask.task, true);
      startDispatch(admittedTask.task, lease, binding, runtime, descriptor);
      handedOver = true;
      return receiptFor(admittedTask.task, true);
    } catch (error) {
      if (error instanceof PeerError && error.code === "peer_artifact_rejected") return reject(error);
      internal(error);
      return reject(peerError("peer_unavailable", "admission_failed"));
    } finally {
      if (lease && !handedOver) { try { lease.release(); } catch (error) { internal(error); } }
    }
  }

  async function get({ token, task_ref: taskRef } = {}) {
    reconcileOnce();
    return project(ownedTask(token, taskRef));
  }

  /** Before dispatch the task ends as `canceled`. During dispatch the request
   * is aborted and `cancel_requested` is stored: the task ends as `canceled`
   * only if the abort is observed before a response; a response that arrives
   * anyway is kept and stays flagged. A terminal task is returned unchanged. */
  async function cancel({ token, task_ref: taskRef } = {}) {
    reconcileOnce();
    let task = ownedTask(token, taskRef);
    if (task.state === "admitted") {
      const ended = end(task, ["admitted"], "canceled", { settlement: "released" });
      task = ended.task;
    }
    if (task.state === "dispatching") {
      const flagged = transition(task, ["dispatching"], { cancel_requested: true });
      task = flagged.task;
      const entry = flagged.moved ? inflight.get(task.id) : null;
      if (entry) { entry.abortedBy ||= "cancel"; entry.controller.abort(); }
    }
    return project(task);
  }

  return {
    discover, describe, delegate, get, cancel,
    /** Admin and startup: ends tasks whose owner is gone. */
    reconcile: () => reconcilePeerTasks(base),
    // For a binding in this process, about a task the caller was just shown:
    // what the documents of `get` do not say.
    /** Resolves when this process has no dispatch of the task in flight. */
    settled: async taskRef => { await inflight.get(taskRef)?.done; },
    /** The root task a task belongs to, or null. */
    rootRef: taskRef => { const task = coordinator.getIntentById(taskRef); return task?.kind === TASK_KIND ? task.root_ref : null; },
    /** Resolves when no dispatch owned by this process is in flight. */
    idle: async () => { while (inflight.size) await Promise.allSettled([...inflight.values()].map(entry => entry.done)); },
  };
}
