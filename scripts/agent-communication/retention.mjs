// Retention for agent-communication records (plan section 8). A read-only plan
// and an apply that needs `yes: true`; nothing here runs on a timer.
//
// - payloads: inputs 7 days and results 14 days after their tasks ended (the
//   payload store's own rules);
// - task contexts: 24 hours after expiry;
// - task records (the dedupe records): 30 days after a terminal state, and
//   never while the task is open, its grant is still active or its context has
//   not expired;
// - root budget records: with their tasks, 30 days after their last change.
// A task whose outcome is unknown, and everything it owns, is never deleted
// here. Coordinator events (the audit trail), grants, enrollments and peer
// tokens are not touched.
import fs from "node:fs";
import path from "node:path";
import { privateStateDirectory } from "../lib/private-state-path.mjs";
import { readBoundedRegularFile } from "../lib/safe-file-read.mjs";
import { resolvePrithaRoot, resolvePrithaStatePathFrom, resolvePrithaStateRoot } from "../lib/paths.mjs";
import { TERMINAL_STATES, parseDocument } from "./contracts.mjs";
import { activeGrants } from "./directory.mjs";
import { ROOT_KIND, TASK_KIND, listGrants } from "./policy.mjs";
import { PayloadStoreError, applyPayloadPrune, planPayloadPrune } from "./artifacts.mjs";

export const RETENTION = Object.freeze({ contextAfterExpiryMs: 24 * 3600000, recordMs: 30 * 86400000 });
export const RETENTION_PLAN_SCHEMA = "pritha-communication-prune-plan-v1";
/** The coordinator lists at most this many intents, oldest first. */
const LISTING_BOUND = 1000;
const CONTEXT_FILE = /^(ctx_[A-Za-z0-9_-]{16,96})\.json$/;
const PRUNABLE_TASK_STATES = Object.freeze(TERMINAL_STATES.filter(state => state !== "outcome_unknown"));
const NOT_PRUNED = Object.freeze(["coordinator events", "grants", "enrollments", "peer tokens", "tasks with an unknown outcome"]);

function context(options = {}) {
  const root = path.resolve(options.root || resolvePrithaRoot());
  const stateRoot = resolvePrithaStateRoot({ ...options, root });
  if (!options.coordinator) throw new Error("communication_coordinator_required");
  const now = options.now === undefined ? Date.now() : Date.parse(options.now);
  if (!Number.isFinite(now)) throw new Error("communication_time_invalid");
  return { ...options, root, stateRoot, nowMs: now };
}
const count = (map, reason) => { map[reason] = (map[reason] || 0) + 1; };

/** Stored task contexts by id; files that are not contexts are counted, never deleted. */
function readContexts(ctx) {
  const directory = privateStateDirectory(ctx.stateRoot, resolvePrithaStatePathFrom(ctx, "private", "communication", "contexts"), { create: false });
  const byId = new Map();
  let skipped = 0;
  if (!directory) return { directory, byId, skipped };
  for (const name of fs.readdirSync(directory).sort()) {
    const match = name.match(CONTEXT_FILE);
    if (!match) { if (!name.endsWith(".lock") && !name.endsWith(".tmp")) skipped++; continue; }
    try {
      const value = parseDocument("taskContext", readBoundedRegularFile(path.join(directory, name), { allowedRoots: [directory], maxBytes: 8192 }).text);
      if (value.context_id === match[1]) byId.set(value.context_id, value); else skipped++;
    } catch { skipped++; }
  }
  return { directory, byId, skipped };
}

/** Read-only. Names records by id only; no payload, goal or token appears. */
export function planRetention(options = {}) {
  const ctx = context(options);
  const now = ctx.nowMs;
  const contexts = readContexts(ctx);
  const liveContexts = new Set(), liveRoots = new Set();
  const contextPlan = { delete: [], keep: 0, skipped: contexts.skipped };
  for (const value of contexts.byId.values()) {
    const expires = Date.parse(value.expires_at);
    if (expires > now) { liveContexts.add(value.context_id); liveRoots.add(value.root_ref); }
    if (expires + RETENTION.contextAfterExpiryMs <= now) contextPlan.delete.push(value.context_id); else contextPlan.keep++;
  }

  const activeGrantIds = new Set(activeGrants(listGrants(ctx), new Date(now).toISOString()).map(grant => grant.grant_id));
  const tasks = ctx.coordinator.listIntents({ kind: TASK_KIND, limit: LISTING_BOUND });
  const truncated = tasks.length >= LISTING_BOUND;
  const taskPlan = { delete: [], keep: {}, ...(truncated ? { truncated: true } : {}) };
  const rootsWithTasks = new Set();
  for (const task of tasks) {
    const ended = Date.parse(task.finishedAt || task.updatedAt);
    const reason = !TERMINAL_STATES.includes(task.state) ? "open"
      : task.state === "outcome_unknown" ? "outcome_unknown"
      : !(ended + RETENTION.recordMs <= now) ? "within_retention"
      : activeGrantIds.has(task.grant_id) ? "grant_active"
      : liveContexts.has(task.context_id) ? "context_active"
      : null;
    if (reason) { count(taskPlan.keep, reason); rootsWithTasks.add(task.root_ref); } else taskPlan.delete.push(task.id);
  }

  // A root is kept while any task of it is kept. A truncated task listing
  // could hide such a task, so roots are then left alone.
  const rootPlan = { delete: [], keep: {} };
  if (truncated) rootPlan.refused = "too_many_tasks";
  else {
    for (const root of ctx.coordinator.listIntents({ kind: ROOT_KIND, limit: LISTING_BOUND })) {
      const reason = rootsWithTasks.has(root.root_ref) ? "has_tasks"
        : liveRoots.has(root.root_ref) ? "context_active"
        : !(Date.parse(root.updatedAt) + RETENTION.recordMs <= now) ? "within_retention"
        : null;
      if (reason) count(rootPlan.keep, reason); else rootPlan.delete.push(root.id);
    }
  }

  let payloads;
  try { payloads = planPayloadPrune(ctx); }
  catch (error) {
    if (!(error instanceof PayloadStoreError) || error.code !== "too_many_tasks") throw error;
    payloads = { refused: "too_many_tasks" }; // prune task records first, then run again
  }
  return {
    schema: RETENTION_PLAN_SCHEMA, planned_at: new Date(now).toISOString(),
    retention_ms: { context_after_expiry: RETENTION.contextAfterExpiryMs, record: RETENTION.recordMs },
    payloads, contexts: contextPlan, tasks: taskPlan, roots: rootPlan, not_pruned: NOT_PRUNED,
  };
}

/** Applies the retention rules as they stand now. Payloads go first, while
 * their owning task records still exist; every delete re-checks its record. */
export function applyRetention(options = {}) {
  if (options.yes !== true) throw new Error("communication_confirmation_required");
  const ctx = context(options);
  const plan = planRetention(ctx);
  const deleted = { payloads: 0, tasks: 0, roots: 0, contexts: 0 };
  if (!plan.payloads.refused) deleted.payloads = applyPayloadPrune(plan.payloads, { ...ctx, yes: true }).deleted.length;
  if (plan.tasks.delete.length) deleted.tasks = ctx.coordinator.deleteIntents(TASK_KIND, plan.tasks.delete, { states: PRUNABLE_TASK_STATES }).length;
  // A root's state never changes after its reservation.
  if (plan.roots.delete.length) deleted.roots = ctx.coordinator.deleteIntents(ROOT_KIND, plan.roots.delete, { states: ["reserved"] }).length;
  const { directory, byId } = readContexts(ctx);
  for (const id of plan.contexts.delete) {
    const value = byId.get(id);
    if (!value || !(Date.parse(value.expires_at) + RETENTION.contextAfterExpiryMs <= ctx.nowMs)) continue;
    try { fs.unlinkSync(path.join(directory, `${id}.json`)); deleted.contexts++; } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  return { plan, deleted };
}
