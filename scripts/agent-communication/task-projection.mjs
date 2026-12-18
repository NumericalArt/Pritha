// What a `peer-task` intent means to each reader: the receipt and result a
// caller gets, the A2A task state (stage 3), and what becomes of a task whose
// owner process is gone. Pure projections plus the reconciliation that runs on
// the first communicator call of a process.
//
// Internal states: `reserved` (never shown) → `admitted` → `dispatching` →
// `completed | failed | rejected | canceled | outcome_unknown`. `dispatching`
// is stored before the request leaves the host, so a task that never reached
// it was certainly not sent, and one lost in it is `outcome_unknown`: never
// sent again, its reservation still charged.
import { PUBLIC_STATES, SCHEMAS, idempotencyScope, parseDocument, peerError, peerErrorDocument } from "./contracts.mjs";
import { TASK_KIND, settleRootBudget } from "./policy.mjs";

/** Claim detail kind of a peer dispatch; `reconcileHttpClaims` needs the suffix. */
export const CLAIM_KIND = "peer-http";
export const OPEN_STATES = Object.freeze(["reserved", "admitted", "dispatching"]);
/** A task with no owner claim is given this long before it counts as abandoned. */
export const ORPHAN_GRACE_MS = 30000;
const UNKNOWN_USAGE = Object.freeze({ tokens: null, known: false });

/** The coordinator key of a task, rebuilt from its envelope. */
export const taskKey = task => idempotencyScope({ caller_agent_id: task.envelope.caller_agent_id, root_ref: task.envelope.root_ref, idempotency_key: task.envelope.idempotency_key });
/** One execution owner per specialist capability. */
export const capabilityResource = task => `peer-capability:${task.provider_agent_id}:${task.envelope.capability_id}`;
export const claimOwner = task => `peer-task:${task.id}`;
// `taskId` has a meaning of its own in coordinator claims, so the task is named differently here.
export const claimDetail = task => ({ executionKind: CLAIM_KIND, peerTaskId: task.id, taskKey: taskKey(task) });

const admissionInProgress = () => peerError("peer_busy", "admission_in_progress");

/** The fields of a terminal record. `settlement` says what became of the
 * budget reservation: `released`, `measured` or `unknown`. */
export function terminalPatch(state, { at, error = null, settlement, usage = null, validation = null, extra = {} }) {
  return {
    state, finishedAt: at, settlement, usage: usage || UNKNOWN_USAGE,
    ...(validation ? { validation } : {}), ...(error ? { error: peerErrorDocument(error) } : {}), ...extra,
  };
}

/** `pritha-peer-receipt-v1` of a visible task. */
export function receiptFor(task, created) {
  if (!PUBLIC_STATES.includes(task.state)) throw admissionInProgress();
  return parseDocument("receipt", {
    schema: SCHEMAS.receipt, task_ref: task.id, state: task.state,
    descriptor_revision: task.envelope.descriptor_revision, deadline_at: task.envelope.deadline_at,
    budget_reserved: task.settlement === "released" ? { subtasks: 0, tokens: 0 } : { subtasks: task.reservation.subtasks, tokens: task.reservation.tokens },
    created, ...(task.error ? { error: task.error } : {}),
  });
}

/** `pritha-peer-result-v1` of a visible task. `result` is the stored output
 * of a completed task, read by the caller of this function. Every other field
 * comes from the host's own record, never from the specialist's output. */
export function resultFor(task, result) {
  if (!PUBLIC_STATES.includes(task.state)) throw admissionInProgress();
  const usage = task.usage || UNKNOWN_USAGE;
  return parseDocument("result", {
    schema: SCHEMAS.result, task_ref: task.id, state: task.state, cancel_requested: task.cancel_requested === true,
    ...(task.state === "completed" ? { result } : {}),
    ...(task.error ? { error: task.error } : {}),
    provenance: {
      provider_agent_id: task.provider_agent_id,
      implementation_revision: task.provenance?.implementation_revision ?? null,
      evidence_revision: task.provenance?.evidence_revision ?? null,
      descriptor_revision: task.envelope.descriptor_revision,
    },
    validation: { output_schema: task.validation || "not_run" },
    incomplete: false,
    // The reservation is charged until it is released; measured use is reported beside it.
    usage: { specialist_tokens: usage.known ? usage.tokens : null, usage_known: usage.known === true, reserved_charged: task.settlement === "released" ? 0 : task.reservation.tokens },
    timing: { admitted_at: task.admittedAt ?? null, dispatched_at: task.dispatchedAt ?? null, finished_at: task.finishedAt ?? null },
  });
}

/** Plan section 7: public state → A2A 1.0 task state, with the `peer_*` code
 * that travels in status metadata. No state is invented for A2A. */
export const A2A_STATES = Object.freeze({
  admitted: "TASK_STATE_SUBMITTED", dispatching: "TASK_STATE_WORKING", completed: "TASK_STATE_COMPLETED",
  failed: "TASK_STATE_FAILED", rejected: "TASK_STATE_REJECTED", canceled: "TASK_STATE_CANCELED", outcome_unknown: "TASK_STATE_FAILED",
});
export function a2aStatus(result) {
  const code = result.state === "dispatching" && result.cancel_requested ? "peer_cancellation_pending" : result.error?.code;
  return { state: A2A_STATES[result.state], ...(code ? { code } : {}) };
}

// ---------------------------------------------------------------------------
// Reconciliation.

/** What an open task becomes once nothing owns it. */
function lostOwnerPatch(task, at, reason) {
  if (task.state === "dispatching") return terminalPatch("outcome_unknown", { at, error: peerError("peer_outcome_unknown"), settlement: "unknown" });
  if (task.state === "admitted") return terminalPatch("failed", { at, error: peerError("peer_unavailable", reason), settlement: "released" });
  if (task.state === "reserved") return terminalPatch("rejected", { at, error: peerError("peer_unavailable", reason), settlement: "released" });
  return null;
}

/** Settles a terminal task's budget reservation; idempotent per task. */
export function settleTask(task, options) {
  if (!task?.settlement) return;
  settleRootBudget(task, { outcome: task.settlement, tokens: task.settlement === "measured" ? task.usage.tokens : null }, options);
}

/** Ends every task whose owner is provably gone and releases its claim in the
 * same transaction; then ends open tasks that no claim owns at all (a host
 * that stopped between reservation and claim). Nothing is sent again. Live
 * owners are never touched: a claim is released only on the coordinator's
 * process-exit proof, and an unowned task only after the grace period. */
export function reconcilePeerTasks(options = {}) {
  const { coordinator } = options;
  if (!coordinator) throw new Error("communication_coordinator_required");
  const now = options.now === undefined ? Date.now() : Date.parse(options.now);
  const at = new Date(now).toISOString();
  const grace = options.orphanGraceMs ?? ORPHAN_GRACE_MS;
  const ended = [];
  const releasedClaims = coordinator.reconcileHttpClaims(CLAIM_KIND, (detail, scope) => {
    if (typeof detail.taskKey !== "string") return;
    const task = scope.getIntent(detail.taskKey);
    const patch = task?.kind === TASK_KIND ? lostOwnerPatch(task, at, "host_restarted") : null;
    if (patch) ended.push(scope.updateIntent(detail.taskKey, patch, task.revision));
  });
  const owned = new Set(coordinator.claims().filter(row => row.detail.executionKind === CLAIM_KIND).map(row => row.detail.peerTaskId));
  for (const task of coordinator.listIntents({ kind: TASK_KIND, states: OPEN_STATES, limit: 1000 })) {
    if (owned.has(task.id) || !(Date.parse(task.updatedAt) + grace <= now)) continue;
    try { ended.push(coordinator.updateIntent(taskKey(task), lostOwnerPatch(task, at, "admission_interrupted"), task.revision)); }
    catch (error) { if (error.code !== "execution_revision_conflict") throw error; }
  }
  const tasks = {};
  for (const task of ended) {
    tasks[task.state] = (tasks[task.state] || 0) + 1;
    settleTask(task, options);
  }
  return { released_claims: releasedClaims, tasks };
}
