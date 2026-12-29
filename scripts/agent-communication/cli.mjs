import {openOperatorSession} from "../lib/operator-session.mjs";
// `node scripts/pritha.mjs communication <command>`: the admin surface of agent
// communication. Read commands change nothing. Every command that changes
// something prints its plan first and applies only with `--yes`. The two
// commands that give authority are bound to the user and to the exact plan
// they reviewed: `enroll` needs `--reviewed-by user`, `grant` and `enable`
// need `--approved-by user`, and `enroll` and `grant` need the plan's
// `--plan-lock`. An agent, a model or the factory must never pass those flags
// on its own: creation authority is not a grant.
//
// Output is one JSON document. It carries identifiers, states and hashes; no
// token, payload, goal text or host path.
import fs from "node:fs";
import path from "node:path";
import { ExecutionCoordinator } from "../lib/execution-coordinator.mjs";
import { parseLongArgs } from "../lib/cli-args.mjs";
import { readBoundedRegularFile } from "../lib/safe-file-read.mjs";
import { resolvePrithaRoot, resolvePrithaStateRoot } from "../lib/paths.mjs";
import { CommunicationContractError, PeerError, canonicalHash } from "./contracts.mjs";
import {
  CommunicationDirectoryError, acceptedContractRevision, activeGrants, enrollmentDirectory, grantState, hostDescriptor, listCapabilities,
  planEnrollment, publicDescriptor, readEnrollments, writeEnrollment,
} from "./directory.mjs";
import { TASK_KIND, createGrant, hostSwitch, listGrants, listPeerTokens, revokeGrant, setHostSwitch, taskReservation } from "./policy.mjs";
import { readAgentResultReadiness } from "../agents-mother/result-readiness.mjs";
import { applyRetention, planRetention } from "./retention.mjs";

export const COMMANDS = Object.freeze(["operator-session", "status", "describe", "plan-enroll", "enroll", "grant", "revoke", "disable", "enable", "prune"]);
export const USAGE = Object.freeze([
  "communication operator-session (open an hour of owner access in the Connections page)",
  "communication status",
  "communication describe <agent-id>",
  "communication plan-enroll <declaration.json> [--replace]",
  "communication enroll <declaration.json> --plan-lock <sha256:…> --reviewed-by user --yes [--replace]",
  "communication grant --caller <agent-id> --provider <agent-id> --capability <id> --categories <a,b> --max-reserved-tokens <N> --valid-days <N> [--major <N>] [--max-calls 10] [--window-ms 600000] [--deadline-ms 60000] [--max-subtasks 3] [--plan-lock <sha256:…> --approved-by user --yes]",
  "communication revoke <grant-id> [--yes]",
  "communication disable [--yes]",
  "communication enable [--approved-by user --yes]",
  "communication prune [--yes]",
]);

const PLAN_LOCK = /^sha256:[a-f0-9]{64}$/;
const AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/;
const DAY = 86400000;

class CliError extends Error {
  constructor(code, reason) { super(code); this.code = code; if (reason) this.reason = reason; }
}
const refuse = (code, reason) => { throw new CliError(code, reason); };
const lock = value => `sha256:${canonicalHash(value)}`;

function integer(options, name, { min, max, fallback } = {}) {
  const raw = options[name];
  if (raw === undefined) { if (fallback === undefined) refuse("communication_option_required", name); return fallback; }
  if (typeof raw !== "string" || !/^\d{1,12}$/.test(raw)) refuse("communication_option_invalid", name);
  const value = Number(raw);
  if (value < min || value > max) refuse("communication_option_invalid", name);
  return value;
}
function text(options, name, pattern) {
  const raw = options[name];
  if (raw === undefined) refuse("communication_option_required", name);
  if (typeof raw !== "string" || (pattern && !pattern.test(raw))) refuse("communication_option_invalid", name);
  return raw;
}

function executionExists(ctx) { return fs.existsSync(path.join(ctx.stateRoot, "execution", "execution.sqlite")); }
/** Runs `use` with the instance's coordinator and closes it. */
function withCoordinator(ctx, use) {
  if (ctx.coordinator) return use(ctx.coordinator);
  const coordinator = new ExecutionCoordinator({ stateRoot: ctx.stateRoot });
  try { return use(coordinator); } finally { coordinator.close(); }
}

// ---------------------------------------------------------------------------
// Read commands.

async function status(ctx) {
  const nowIso = new Date(ctx.nowMs).toISOString();
  const { rows, issues } = await listCapabilities(ctx);
  const revisions = new Map(rows.map(row => [`${row.agent_id}\n${row.capability_id}`, row.descriptor_revision]));
  const grants = listGrants(ctx).map(grant => ({
    grant_id: grant.grant_id, caller_agent_id: grant.caller_agent_id, provider_agent_id: grant.provider_agent_id, capability_id: grant.capability_id,
    version_major: grant.version_major, state: grantState(grant, nowIso), expires_at: grant.expires_at,
    pin: revisions.get(`${grant.provider_agent_id}\n${grant.capability_id}`) === grant.pinned_descriptor_revision ? "current" : "stale",
  }));
  // A status never creates the execution database.
  let tasks = { total: 0, by_state: {}, open: [] };
  if (executionExists(ctx) || ctx.coordinator) {
    tasks = withCoordinator(ctx, coordinator => {
      const listed = coordinator.listIntents({ kind: TASK_KIND, limit: 1000 });
      const byState = {};
      for (const task of listed) byState[task.state] = (byState[task.state] || 0) + 1;
      return {
        total: listed.length, ...(listed.length >= 1000 ? { truncated: true } : {}), by_state: byState,
        open: listed.filter(task => ["reserved", "admitted", "dispatching"].includes(task.state)).slice(0, 20)
          .map(task => ({ task_ref: task.id, state: task.state, caller_agent_id: task.caller_agent_id, provider_agent_id: task.provider_agent_id, created_at: task.createdAt })),
      };
    });
  }
  return { switch: hostSwitch(ctx), capabilities: rows, issues, grants, tokens: listPeerTokens(ctx), tasks };
}

async function describe(ctx, options) {
  const agentId = options._[1];
  if (typeof agentId !== "string" || !AGENT_ID.test(agentId)) refuse("communication_option_required", "agent-id");
  const records = readEnrollments(ctx).records.filter(record => record.agent_id === agentId);
  if (!records.length) refuse("communication_not_enrolled");
  const nowIso = new Date(ctx.nowMs).toISOString();
  const capabilities = [];
  for (const record of records) {
    const projected = await hostDescriptor(agentId, record.portable.capability_id, ctx);
    const grants = listGrants(ctx).filter(grant => grant.provider_agent_id === agentId && grant.capability_id === record.portable.capability_id);
    capabilities.push(projected.issue
      ? { capability_id: record.portable.capability_id, declared: true, excluded: projected.issue }
      : {
        capability_id: record.portable.capability_id, declared: true, excluded: null,
        evidence: { status: projected.descriptor.evidence.status, reason: projected.reason }, availability: projected.descriptor.availability.state,
        descriptor: publicDescriptor(projected.descriptor),
        grants: grants.map(grant => ({ grant_id: grant.grant_id, caller_agent_id: grant.caller_agent_id, state: grantState(grant, nowIso), pin: grant.pinned_descriptor_revision === projected.descriptor.descriptor_revision ? "current" : "stale" })),
      });
  }
  return { agent_id: agentId, capabilities };
}

// ---------------------------------------------------------------------------
// Enrollment.

export function enrollmentPlan(ctx, portable) {
  const { record } = planEnrollment(portable, ctx);
  const exists = fs.existsSync(path.join(enrollmentDirectory(ctx), `${record.agent_id}.json`));
  const nowIso = new Date(ctx.nowMs).toISOString();
  // Replacing a declaration changes the descriptor revision, so grants pinned to it stop matching.
  const affected = exists ? activeGrants(listGrants(ctx), nowIso).filter(grant => grant.provider_agent_id === record.agent_id && grant.capability_id === record.portable.capability_id).map(grant => grant.grant_id) : [];
  // The lock covers what the user reviews; the enrollment time is not part of it.
  const { enrolled_at: _enrolledAt, reviewed_by: _reviewedBy, ...reviewed } = record;
  return {
    record,
    plan: {
      agent_id: record.agent_id, capability_id: record.portable.capability_id, capability_version: record.portable.capability_version,
      route: record.binding.route, contract_revision: record.contract_revision, evidence_revision: record.evidence_revision,
      data_categories: record.portable.data_categories, limits: record.portable.limits, side_effect_class: record.portable.side_effect_class,
      replaces_existing: exists, grants_that_need_reissue: affected, plan_lock: lock(reviewed),
    },
  };
}

export function reviewedEnrollment(ctx, portable, options, apply) {
  const { record, plan } = enrollmentPlan(ctx, portable);
  if (!apply) return { applied: false, plan, next: "review the plan, then run `enroll` with --plan-lock <plan_lock> --reviewed-by user --yes" };
  if (options.yes !== true) return { applied: false, plan, next: "add --yes to apply" };
  if (options["reviewed-by"] !== "user") refuse("communication_user_review_required");
  if (!PLAN_LOCK.test(options["plan-lock"] || "")) refuse("communication_plan_lock_required");
  if (options["plan-lock"] !== plan.plan_lock) refuse("communication_plan_changed");
  if (plan.replaces_existing && options.replace !== true) throw new CommunicationDirectoryError("enrollment-exists");
  writeEnrollment(record, { ...ctx, replace: options.replace === true });
  return { applied: true, plan };
}

function enroll(ctx, options, apply) {
  const file = options._[1];
  if (typeof file !== "string" || !file) refuse("communication_option_required", "declaration");
  let portable;
  try { portable = JSON.parse(readBoundedRegularFile(path.resolve(file), { maxBytes: 65536 }).text); }
  catch { refuse("communication_declaration_unreadable"); }
  return reviewedEnrollment(ctx, portable, options, apply);
}

// ---------------------------------------------------------------------------
// Grants and the host switch.

async function grant(ctx, options) {
  const caller = text(options, "caller", AGENT_ID), provider = text(options, "provider", AGENT_ID);
  const capabilityId = text(options, "capability", /^[a-z][a-z0-9.-]{0,255}$/);
  const categories = text(options, "categories", /^[a-z][a-z0-9-]{0,63}(,[a-z][a-z0-9-]{0,63}){0,7}$/).split(",");
  if (!acceptedContractRevision(caller, ctx)) refuse("communication_caller_unavailable");
  const projected = await hostDescriptor(provider, capabilityId, ctx);
  if (projected.issue) refuse("communication_provider_unavailable", projected.issue);
  const { descriptor } = projected;
  const declaredMajor = Number(descriptor.portable.capability_version.split(".")[0]);
  const terms = {
    caller_agent_id: caller, provider_agent_id: provider, capability_id: capabilityId,
    version_major: integer(options, "major", { min: 0, max: 999999, fallback: declaredMajor }),
    pinned_descriptor_revision: descriptor.descriptor_revision, data_categories: categories,
    quota: { max_calls: integer(options, "max-calls", { min: 1, max: 1000, fallback: 10 }), window_ms: integer(options, "window-ms", { min: 1000, max: DAY, fallback: 600000 }) },
    deadline_ms: integer(options, "deadline-ms", { min: 1000, max: 180000, fallback: Math.min(60000, descriptor.portable.limits.max_deadline_ms) }),
    root_budget: { max_subtasks: integer(options, "max-subtasks", { min: 1, max: 16, fallback: 3 }), max_reserved_tokens: integer(options, "max-reserved-tokens", { min: 1, max: 10_000_000 }) },
    valid_for_ms: integer(options, "valid-days", { min: 1, max: 365 }) * DAY,
  };
  const nowIso = new Date(ctx.nowMs).toISOString();
  const existing = activeGrants(listGrants(ctx), nowIso).filter(item => item.caller_agent_id === caller && item.provider_agent_id === provider && item.capability_id === capabilityId && item.version_major === terms.version_major);
  const plan = {
    terms, tokens_reserved_per_subtask: taskReservation(terms.root_budget),
    provider: { evidence: descriptor.evidence.status, reason: projected.reason, availability: descriptor.availability.state },
    existing_active_grants: existing.map(item => item.grant_id), plan_lock: lock(terms),
  };
  if (options.yes !== true) return { applied: false, plan, next: "review the plan, then add --plan-lock <plan_lock> --approved-by user --yes" };
  if (options["approved-by"] !== "user") refuse("communication_user_approval_required");
  if (!PLAN_LOCK.test(options["plan-lock"] || "")) refuse("communication_plan_lock_required");
  if (options["plan-lock"] !== plan.plan_lock) refuse("communication_plan_changed");
  // One active grant per caller, provider, capability and major: a second one would double the quota.
  if (existing.length) refuse("communication_grant_exists");
  const created = await createGrant(terms, { ...ctx, actor: "user", singleActiveGrant: true });
  return { applied: true, plan, grant: { grant_id: created.grant_id, issued_at: created.issued_at, expires_at: created.expires_at } };
}

function revoke(ctx, options) {
  const grantId = options._[1];
  const found = typeof grantId === "string" ? listGrants(ctx).find(item => item.grant_id === grantId) : null;
  if (!found) refuse("communication_grant_not_found");
  const plan = { grant_id: found.grant_id, caller_agent_id: found.caller_agent_id, provider_agent_id: found.provider_agent_id, capability_id: found.capability_id, already_revoked: Boolean(found.revoked_at) };
  if (options.yes !== true) return { applied: false, plan, next: "add --yes to revoke" };
  const revoked = revokeGrant(found.grant_id, ctx);
  return { applied: true, plan, grant: { grant_id: revoked.grant_id, revoked_at: revoked.revoked_at } };
}

function switchCommand(ctx, options, enabled) {
  const current = hostSwitch(ctx);
  const plan = { from: current.state, to: enabled ? "enabled" : "disabled", effect: enabled ? "new delegations are admitted again" : "new delegations are refused; grants, enrollments and tasks are kept and stay readable" };
  if (options.yes !== true) return { applied: false, plan, next: enabled ? "add --approved-by user --yes to enable" : "add --yes to disable" };
  if (enabled && options["approved-by"] !== "user") refuse("communication_user_approval_required");
  return { applied: true, plan, switch: setHostSwitch(enabled, { ...ctx, ...(enabled ? { actor: "user" } : {}) }) };
}

function prune(ctx, options) {
  // Without a coordinator database there are no task records, and creating one is not a status operation.
  if (!executionExists(ctx) && !ctx.coordinator) return { applied: false, plan: null, reason: "no_execution_store" };
  return withCoordinator(ctx, coordinator => {
    const scoped = { ...ctx, coordinator };
    if (options.yes !== true) return { applied: false, plan: summary(planRetention(scoped)), next: "add --yes to delete what the plan lists" };
    const { plan, deleted } = applyRetention({ ...scoped, yes: true });
    return { applied: true, plan: summary(plan), deleted };
  });
}

/** Counts instead of id lists: the plan can be long, and ids add nothing for a reader. */
function summary(plan) {
  const payloads = plan.payloads.refused
    ? { refused: plan.payloads.refused }
    : { delete: plan.payloads.delete.length, bytes: plan.payloads.delete.reduce((total, entry) => total + entry.bytes, 0), keep: plan.payloads.keep, skipped: plan.payloads.skipped.length };
  const records = section => ({ delete: section.delete.length, keep: section.keep, ...(section.refused ? { refused: section.refused } : {}), ...(section.truncated ? { truncated: true } : {}), ...(section.skipped !== undefined ? { skipped: section.skipped } : {}) });
  return { planned_at: plan.planned_at, retention_ms: plan.retention_ms, payloads, contexts: records(plan.contexts), tasks: records(plan.tasks), roots: records(plan.roots), not_pruned: plan.not_pruned };
}

// ---------------------------------------------------------------------------

/** Runs one command. Returns `{exitCode, result}` and prints the result as one
 * JSON document. `options` selects the instance; tests also pass `readiness`,
 * `observeRuntime`, `now`, `coordinator` and `print`. */
export async function runCommunicationCommand(argv, options = {}) {
  const print = options.print || (value => console.log(JSON.stringify(value, null, 2)));
  const args = parseLongArgs(Array.isArray(argv) ? argv : []);
  const command = args._[0] || "status";
  let result, exitCode = 0;
  try {
    if (!COMMANDS.includes(command)) refuse("communication_command_unknown");
    const root = path.resolve(options.root || resolvePrithaRoot());
    const nowMs = options.now === undefined ? Date.now() : Date.parse(options.now);
    // The command line reads result readiness in process; the Control Center has its own reader.
    const ctx = { readiness: (agent, scope) => readAgentResultReadiness(agent.agentId, scope), ...options, root, stateRoot: resolvePrithaStateRoot({ ...options, root }), nowMs };
    delete ctx.print;
    switch (command) {
      case "operator-session": result = openOperatorSession(ctx.stateRoot,ctx.root); break;
      case "status": result = await status(ctx); break;
      case "describe": result = await describe(ctx, args); break;
      case "plan-enroll": result = enroll(ctx, args, false); break;
      case "enroll": result = enroll(ctx, args, true); break;
      case "grant": result = await grant(ctx, args); break;
      case "revoke": result = revoke(ctx, args); break;
      case "disable": result = switchCommand(ctx, args, false); break;
      case "enable": result = switchCommand(ctx, args, true); break;
      default: result = prune(ctx, args);
    }
    result = { command, ...result };
  } catch (error) {
    exitCode = 1;
    if (error instanceof CliError || error instanceof PeerError) result = { command, error: error.code, ...(error.reason ? { reason: error.reason } : {}) };
    else if (error instanceof CommunicationDirectoryError) result = { command, error: error.code, reason: error.reason };
    else if (error instanceof CommunicationContractError) result = { command, error: "communication_document_invalid", document: error.document, path: error.path, keyword: error.keyword };
    else throw error;
    if (!COMMANDS.includes(command)) result.usage = USAGE;
  }
  print(result);
  return { exitCode, result };
}
