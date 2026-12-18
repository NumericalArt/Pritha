// What the agent cards of one instance say about communication between
// agents: the role the accepted Contract declares, the capability an agent is
// enrolled for, the grants it holds and the grants that name it, and its
// recent delegated tasks. Everything here reads. No record, token, grant or
// task is created or changed, and an instance without an execution database
// does not get one.
//
// Declared, verified and available stay three facts, as in the directory, and
// `ready` needs all of them and the user's authority: a running process alone
// never makes an agent ready.
import fs from "node:fs";
import path from "node:path";
import { ExecutionCoordinator } from "../lib/execution-coordinator.mjs";
import { resolvePrithaRoot, resolvePrithaStateRoot } from "../lib/paths.mjs";
import { contractCommunicationRoles, grantState, listCapabilities, readEnrollments } from "./directory.mjs";
import { TASK_KIND, hostSwitch, listGrants } from "./policy.mjs";

/** Grants shown per list; the rest is counted. */
export const MAX_CARD_GRANTS = 20;
/** Tasks, and refused tasks, shown per agent. */
export const MAX_CARD_TASKS = 10;
/** The newest tasks of the instance that are looked at. */
export const TASK_SCAN_LIMIT = 200;
const GRANT_ORDER = ["active", "not_yet_valid", "expired", "revoked"];

function context(options = {}) {
  const root = path.resolve(options.root || resolvePrithaRoot());
  return { ...options, root, stateRoot: resolvePrithaStateRoot({ ...options, root }) };
}

const reference = (capabilityId, major) => `${capabilityId}@${major}`;
const majorOf = version => Number(version.split(".")[0]);

/** The newest peer tasks, newest first, as identifiers, states and codes: no
 * goal, input, result or token. Without an execution database there are none.
 * Task records that cannot be read do not hide the grants: the view then says
 * that its task lists are unavailable. */
function recentTasks(ctx) {
  const read = coordinator => coordinator.listIntents({ kind: TASK_KIND, limit: TASK_SCAN_LIMIT, newestFirst: true });
  let listed = [];
  try {
    // Opening a coordinator creates its database, so a missing one is not opened.
    if (fs.existsSync(path.join(ctx.stateRoot, "execution", "execution.sqlite"))) {
      const coordinator = new ExecutionCoordinator({ stateRoot: ctx.stateRoot });
      try { listed = read(coordinator); } finally { coordinator.close(); }
    }
  } catch { return { unavailable: true, truncated: false, rows: [] }; }
  return {
    unavailable: false,
    truncated: listed.length >= TASK_SCAN_LIMIT,
    rows: listed.map(task => ({
      taskRef: task.id, state: task.state, callerAgentId: task.caller_agent_id, providerAgentId: task.provider_agent_id,
      reference: reference(task.envelope.capability_id, majorOf(task.envelope.capability_version)),
      ...(task.error ? { error: task.error.code, ...(task.error.reason ? { reason: task.error.reason } : {}) } : {}),
      createdAt: task.createdAt, finishedAt: task.finishedAt ?? null,
    })),
  };
}

/** Grants in force first, then the newest; equal ones stay in the order of their IDs, as the store lists them. */
function limited(rows, key) {
  const sorted = [...rows].sort((a, b) => GRANT_ORDER.indexOf(a.state) - GRANT_ORDER.indexOf(b.state) || b.issuedAt.localeCompare(a.issuedAt));
  return { [key]: sorted.slice(0, MAX_CARD_GRANTS), ...(sorted.length > MAX_CARD_GRANTS ? { [`${key}NotShown`]: sorted.length - MAX_CARD_GRANTS } : {}) };
}

/** The agent as a provider: its enrollment and who may call it. */
function providerSide(agentId, role, row, version, grants, nowIso) {
  const callers = grants.filter(grant => grant.provider_agent_id === agentId);
  const declaresRole = role?.mode === "provider" || role?.mode === "both";
  if (!row && !declaresRole && !callers.length) return null;
  const blockers = [];
  if (!row) blockers.push({ code: "not-enrolled" });
  else if (row.excluded) blockers.push({ code: "enrollment-excluded", reason: row.excluded });
  else {
    if (row.evidence.status !== "verified") blockers.push({ code: row.evidence.status === "stale" ? "verification-stale" : "not-verified", ...(row.evidence.reason ? { reason: row.evidence.reason } : {}) });
    if (row.availability !== "running") blockers.push({ code: "not-running" });
  }
  return {
    capabilityId: row?.capability_id ?? role?.provides ?? null,
    capabilityVersion: version,
    declared: Boolean(row),
    verified: row?.evidence?.status ?? null,
    ...(row?.evidence?.reason ? { verifiedReason: row.evidence.reason } : {}),
    available: row?.availability ?? null,
    ...(row?.excluded ? { excluded: row.excluded } : {}),
    ...limited(callers.map(grant => ({
      grantId: grant.grant_id, callerAgentId: grant.caller_agent_id, reference: reference(grant.capability_id, grant.version_major),
      state: grantState(grant, nowIso), pin: pinOf(grant, row), issuedAt: grant.issued_at, expiresAt: grant.expires_at,
    })), "callers"),
    ready: blockers.length === 0, blockers,
  };
}

/** A grant is pinned to the provider's descriptor as the user reviewed it. The
 * descriptor revision covers the declaration and the evidence, and a grant is
 * issued only for a verified provider: a current pin therefore also means the
 * same capability and a verified provider. */
const pinOf = (grant, row) => (row?.descriptor_revision === grant.pinned_descriptor_revision ? "current" : "stale");

/** The agent as a caller: what the user granted it, and whether it can use it now. */
function callerSide(agentId, role, facts, grants, switchState, nowIso) {
  const held = grants.filter(grant => grant.caller_agent_id === agentId);
  const delegates = role?.mode === "client" || role?.mode === "both";
  if (!delegates && !held.length) return null;
  const granted = held.map(grant => {
    const row = facts.get(grant.provider_agent_id);
    const enrolled = row?.capability_id === grant.capability_id ? row : null;
    return {
      grantId: grant.grant_id, providerAgentId: grant.provider_agent_id, reference: reference(grant.capability_id, grant.version_major),
      state: grantState(grant, nowIso), pin: pinOf(grant, row), issuedAt: grant.issued_at, expiresAt: grant.expires_at,
      declared: Boolean(enrolled), verified: enrolled?.evidence?.status ?? null, available: enrolled?.availability ?? null,
    };
  });
  const consumes = role?.consumes ?? [];
  const blockers = [];
  if (!delegates) blockers.push({ code: "contract-role" });
  if (switchState !== "enabled") blockers.push({ code: "delegation-switch-off" });
  // Each capability the Contract consumes needs its own grant; an agent whose Contract names none needs any one.
  for (const wanted of consumes.length ? consumes : [null]) {
    const active = granted.filter(grant => grant.state === "active" && (wanted === null || grant.reference === wanted));
    const usable = active.filter(grant => grant.pin === "current");
    const named = wanted === null ? {} : { reference: wanted };
    if (!usable.length) blockers.push({ code: active.length ? "grant-stale" : "grant-missing", ...named });
    else if (!usable.some(grant => grant.available === "running")) blockers.push({ code: "provider-not-running", ...named });
  }
  return { delegationSwitch: switchState, consumes, ...limited(granted, "grantedCapabilities"), ready: blockers.length === 0, blockers };
}

function tasksOf(agentId, tasks) {
  const own = tasks.rows.filter(task => task.callerAgentId === agentId || task.providerAgentId === agentId).map(({ callerAgentId, providerAgentId, ...task }) => ({
    ...task, role: callerAgentId === agentId ? "caller" : "provider", peerAgentId: callerAgentId === agentId ? providerAgentId : callerAgentId,
  }));
  return {
    recentTasks: own.slice(0, MAX_CARD_TASKS),
    // A refusal is on record only once a task exists: a request refused before
    // admission (no grant, quota, budget, stale evidence) leaves no task.
    recentRefusals: own.filter(task => task.state === "rejected").slice(0, MAX_CARD_TASKS),
    ...(tasks.truncated ? { tasksTruncated: true } : {}),
    ...(tasks.unavailable ? { tasksUnavailable: true } : {}),
  };
}

/** Agent ID → the communication view of that agent, for every agent that has
 * a declared role, an enrollment or a grant. Every other agent has no entry;
 * for an instance without any of the three nothing is verified or observed.
 * Options: the instance (`root`, `stateRoot`, `agentParent`), the directory's
 * `readiness` and `observeRuntime` readers, and for tests `now`. */
export async function agentCommunicationViews(options = {}) {
  const ctx = context(options);
  const nowIso = new Date(ctx.now ?? Date.now()).toISOString();
  const roles = contractCommunicationRoles(ctx);
  const grants = listGrants(ctx);
  const enrollments = readEnrollments(ctx).records;
  const views = new Map();
  const facts = new Map((await listCapabilities(ctx)).rows.map(row => [row.agent_id, row]));
  const versions = new Map(enrollments.map(record => [record.agent_id, record.portable.capability_version]));
  const switchState = hostSwitch(ctx).state;
  const tasks = recentTasks(ctx);
  const agentIds = new Set([...roles.keys(), ...facts.keys(), ...grants.flatMap(grant => [grant.caller_agent_id, grant.provider_agent_id])]);
  for (const agentId of agentIds) {
    const role = roles.get(agentId);
    views.set(agentId, {
      mode: role?.mode ?? null,
      provider: providerSide(agentId, role, facts.get(agentId), versions.get(agentId) ?? null, grants, nowIso),
      caller: callerSide(agentId, role, facts, grants, switchState, nowIso),
      ...tasksOf(agentId, tasks),
    });
  }
  return views;
}

/** For the Control Center status: the built agent cards with `communication`
 * added to each identified agent that has a view. The result readiness a card
 * already holds is the one its capability is judged by, so nothing is verified
 * twice; `options.readiness` is asked only about an enrolled agent that has no
 * card. A failure never fails the status: the cards come back unchanged with
 * `issue: "communication-unreadable"`. */
export async function withAgentCommunication(cards, options = {}) {
  // Only an identified agent stands for its authored ID: a card in conflict has none here.
  const authoredId = card => (card.identity?.status === "identified" ? card.identity.agentId : null);
  const known = new Map(cards.flatMap(card => (card.resultReadiness ? [[authoredId(card), card.resultReadiness]] : [])));
  const fallback = options.readiness;
  let views;
  try {
    views = await agentCommunicationViews({ ...options, readiness: (agent, ctx) => known.get(agent.agentId) ?? fallback?.(agent, ctx) });
  } catch { return { cards, issue: "communication-unreadable" }; }
  return { cards: cards.map(card => (views.has(authoredId(card)) ? { ...card, communication: views.get(authoredId(card)) } : card)), issue: null };
}
