// Host-owned authority for delegation: peer tokens, task contexts, grants and
// the per-root budget, and the admission checks (plan 6.9 steps 1-8) that run
// before any executor is involved. Secrets are stored only as hashes in the
// instance's private state; a child never supplies identity, grant or budget.
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { atomicWriteFile, withFileLock } from "../lib/atomic-file.mjs";
import { privateStateDirectory, privateStateFile } from "../lib/private-state-path.mjs";
import { readBoundedRegularFile } from "../lib/safe-file-read.mjs";
import { resolvePrithaRoot, resolvePrithaStatePathFrom, resolvePrithaStateRoot } from "../lib/paths.mjs";
import {
  LIMITS, SCHEMAS, buildTaskEnvelope, canonicalJson, idempotencyScope, newRef, parseDelegationRequest, parseDocument,
  peerError, sha256Hex, validateAgainstSchema,
} from "./contracts.mjs";
import { acceptedContractRevision, activeGrants, hostDescriptor } from "./directory.mjs";

export const CONTEXT_HEADER = "x-pritha-task-context";
export const TASK_KIND = "peer-task";
export const ROOT_KIND = "peer-root";
/** Coordinator states that hold a caller's single concurrent delegation. */
export const ACTIVE_TASK_STATES = Object.freeze(["admitted", "dispatching"]);
const MAX_RECORDS = 1000;
const TOKEN = /^[a-f0-9]{64}$/;
const CONTEXT_TOKEN = /^(ctx_[A-Za-z0-9_-]{16,96})\.([a-f0-9]{64})$/;
const AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/;
const GRANT_FILE = /^grant_[A-Za-z0-9_-]{16,96}\.json$/;

const denied = reason => peerError("peer_authorization_denied", reason);
const hashOf = secret => sha256Hex(secret);
const sameHash = (left, right) => left.length === right.length && timingSafeEqual(Buffer.from(left), Buffer.from(right));
const iso = value => new Date(value).toISOString();

function context(options = {}) {
  const root = path.resolve(options.root || resolvePrithaRoot());
  const stateRoot = resolvePrithaStateRoot({ ...options, root });
  return { ...options, root, stateRoot };
}
const nowOf = options => (options.now === undefined ? Date.now() : Date.parse(options.now));
const directoryOf = (ctx, kind) => resolvePrithaStatePathFrom(ctx, "private", "communication", kind);
const fileOf = (ctx, kind, name) => privateStateFile(ctx.stateRoot, path.join(directoryOf(ctx, kind), name));
const readJson = file => JSON.parse(readBoundedRegularFile(file, { allowedRoots: [path.dirname(file)], maxBytes: 65536 }).text);
const writeJson = (file, value) => withFileLock(file, () => { atomicWriteFile(file, `${JSON.stringify(value)}\n`); fs.chmodSync(file, 0o600); });

function listFiles(ctx, kind, pattern) {
  const directory = privateStateDirectory(ctx.stateRoot, directoryOf(ctx, kind), { create: false });
  if (!directory) return [];
  return fs.readdirSync(directory).filter(name => pattern.test(name)).sort().slice(0, MAX_RECORDS).map(name => path.join(directory, name));
}

// ---------------------------------------------------------------------------
// Host switch: delegation is off until the user turns it on, and turning it
// off again is the rollback. It refuses new delegations only; every record
// stays, and existing tasks stay readable.

const switchPath = (ctx, create) => privateStateFile(ctx.stateRoot, path.join(resolvePrithaStatePathFrom(ctx, "private", "communication"), "switch.json"), { createDirectory: create });

/** `{enabled, state, changed_at}`. A missing or unreadable record is off. */
export function hostSwitch(options = {}) {
  const ctx = context(options);
  let file;
  try { file = switchPath(ctx, false); } catch { return { enabled: false, state: "unreadable", changed_at: null }; }
  if (!file || !fs.existsSync(file)) return { enabled: false, state: "never_enabled", changed_at: null };
  try {
    const value = readJson(file);
    if (value?.version === 1 && typeof value.enabled === "boolean" && typeof value.changed_at === "string") return { enabled: value.enabled, state: value.enabled ? "enabled" : "disabled", changed_at: value.changed_at };
  } catch { /* unreadable is off */ }
  return { enabled: false, state: "unreadable", changed_at: null };
}

/** Admin: turning delegation on is the user's decision; anything may turn it off. */
export function setHostSwitch(enabled, options = {}) {
  const ctx = context(options);
  if (typeof enabled !== "boolean") throw new Error("communication_switch_invalid");
  if (enabled && options.actor !== "user") throw denied("enable_requires_user");
  writeJson(switchPath(ctx, true), { version: 1, enabled, changed_at: iso(nowOf(ctx)) });
  return hostSwitch(ctx);
}

// ---------------------------------------------------------------------------
// Peer tokens: issued at Start for one agent and its accepted Contract.

/** Issues a fresh token (replacing any earlier one) and returns it once. */
export function issuePeerToken({ agent_id: agentId }, options = {}) {
  const ctx = context(options);
  if (!AGENT_ID.test(agentId || "")) throw denied("agent_invalid");
  const contract = acceptedContractRevision(agentId, ctx);
  if (!contract) throw denied("contract_not_accepted");
  const token = randomBytes(32).toString("hex");
  writeJson(fileOf(ctx, "tokens", `${agentId}.json`), { version: 1, agent_id: agentId, contract_revision: contract, token_sha256: hashOf(token), issued_at: iso(nowOf(ctx)), revoked_at: null });
  return token;
}

export function revokePeerToken(agentId, options = {}, expectedToken) {
  const ctx = context(options);
  if (!AGENT_ID.test(agentId || "")) return false;
  // Stop revokes for every agent; one that never had a token must leave no trace.
  const file = privateStateFile(ctx.stateRoot, path.join(directoryOf(ctx, "tokens"), `${agentId}.json`), { createDirectory: false });
  if (!file || !fs.existsSync(file)) return false;
  return withFileLock(file, () => { const value = readJson(file); if (expectedToken !== undefined && value.token_sha256 !== hashOf(expectedToken)) return false; if (!value.revoked_at) value.revoked_at = iso(nowOf(ctx)); atomicWriteFile(file, `${JSON.stringify(value)}\n`); fs.chmodSync(file, 0o600); return true; });
}

/** Admin view: which agents hold a token, never the token or its hash. */
export function listPeerTokens(options = {}) {
  const ctx = context(options);
  const tokens = [];
  for (const file of listFiles(ctx, "tokens", /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}\.json$/)) {
    let value;
    try { value = readJson(file); } catch { continue; }
    if (path.basename(file) !== `${value?.agent_id}.json`) continue;
    tokens.push({ agent_id: value.agent_id, state: value.revoked_at ? "revoked" : "live", issued_at: value.issued_at ?? null });
  }
  return tokens;
}

/** Step 1: the caller identity comes only from a live token whose Contract is
 * still the accepted one. */
export function verifyPeerToken(token, options = {}) {
  const ctx = context(options);
  if (typeof token !== "string" || !TOKEN.test(token)) throw denied("token_invalid");
  const digest = hashOf(token);
  for (const file of listFiles(ctx, "tokens", /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}\.json$/)) {
    let value;
    try { value = readJson(file); } catch { continue; }
    if (typeof value.token_sha256 !== "string" || !sameHash(value.token_sha256, digest)) continue;
    if (value.revoked_at) throw denied("token_revoked");
    if (path.basename(file) !== `${value.agent_id}.json`) throw denied("token_invalid");
    if (acceptedContractRevision(value.agent_id, ctx) !== value.contract_revision) throw denied("contract_changed");
    return { caller_agent_id: value.agent_id };
  }
  throw denied("token_invalid");
}

// ---------------------------------------------------------------------------
// Grants: created only by an explicit user decision.

/** Admin: creates a grant for one caller, provider and capability major. The
 * pin must be the provider's current verified descriptor, and the terms must
 * stay within what it declares. Only `actor: "user"` may grant. */
export async function createGrant(input, options = {}) {
  const ctx = context(options);
  if (options.actor !== "user") throw denied("grant_requires_user");
  const projected = await hostDescriptor(input.provider_agent_id, input.capability_id, ctx);
  if (projected.issue) throw denied(`provider_${projected.issue}`);
  const { descriptor } = projected;
  if (descriptor.evidence.status !== "verified") throw peerError("peer_evidence_stale", "provider_not_verified");
  if (input.pinned_descriptor_revision !== descriptor.descriptor_revision) throw peerError("peer_evidence_stale", "pin_not_current");
  if (Number(descriptor.portable.capability_version.split(".")[0]) !== input.version_major) throw peerError("peer_version_mismatch");
  if (!Array.isArray(input.data_categories) || !input.data_categories.every(category => descriptor.portable.data_categories.includes(category))) throw denied("data_category");
  if (input.deadline_ms > descriptor.portable.limits.max_deadline_ms) throw denied("deadline_above_limit");
  const now = nowOf(ctx);
  const grant = parseDocument("grant", {
    schema: SCHEMAS.grant, grant_id: newRef("grant"),
    caller_agent_id: input.caller_agent_id, provider_agent_id: input.provider_agent_id, capability_id: input.capability_id,
    version_major: input.version_major, pinned_descriptor_revision: input.pinned_descriptor_revision, data_categories: input.data_categories,
    quota: input.quota, deadline_ms: input.deadline_ms, root_budget: input.root_budget,
    issued_by: "user", issued_at: iso(now), expires_at: iso(now + input.valid_for_ms), revoked_at: null,
  });
  const target = fileOf(ctx, "grants", `${grant.grant_id}.json`);
  const pair = [grant.caller_agent_id, grant.provider_agent_id, grant.capability_id, grant.version_major];
  withFileLock(path.join(path.dirname(target), hashOf(JSON.stringify(pair))), () => {
    if (ctx.reviewedCallerRevision && acceptedContractRevision(grant.caller_agent_id, ctx) !== ctx.reviewedCallerRevision) {
      throw denied("caller_contract_changed");
    }
    if (ctx.singleActiveGrant && activeGrants(listGrants(ctx), iso(now)).some(item => item.caller_agent_id === grant.caller_agent_id &&
        item.provider_agent_id === grant.provider_agent_id && item.capability_id === grant.capability_id && item.version_major === grant.version_major)) {
      throw denied("grant_exists");
    }
    writeJson(target, grant);
  });
  return grant;
}

export function revokeGrant(grantId, options = {}) {
  const ctx = context(options);
  const file = fileOf(ctx, "grants", `${grantId}.json`);
  if (!GRANT_FILE.test(`${grantId}.json`) || !fs.existsSync(file)) return null;
  let revoked;
  withFileLock(file, () => {
    const grant = parseDocument("grant", readJson(file));
    if (!grant.revoked_at) grant.revoked_at = iso(Math.max(nowOf(ctx), Date.parse(grant.issued_at)));
    revoked = parseDocument("grant", grant);
    atomicWriteFile(file, `${JSON.stringify(revoked)}\n`); fs.chmodSync(file, 0o600);
  });
  return revoked;
}

/** All well-formed stored grants. A file that does not parse, for example one
 * not issued by the user, is never a grant. */
export function listGrants(options = {}) {
  const ctx = context(options);
  const grants = [];
  for (const file of listFiles(ctx, "grants", GRANT_FILE)) {
    try {
      const grant = parseDocument("grant", readJson(file));
      if (`${grant.grant_id}.json` === path.basename(file)) grants.push(grant);
    } catch { /* not a grant */ }
  }
  return grants;
}

// ---------------------------------------------------------------------------
// Task contexts and the root budget.

/** The most restrictive root budget over the caller's active grants. */
function rootBudgetFor(grants) {
  return {
    max_subtasks: Math.min(...grants.map(grant => grant.root_budget.max_subtasks)),
    max_reserved_tokens: Math.min(...grants.map(grant => grant.root_budget.max_reserved_tokens)),
  };
}

/** Per-task token reservation: an even share of the root budget, so a root
 * task can always reserve every subtask it is allowed. */
export const taskReservation = budget => Math.floor(budget.max_reserved_tokens / budget.max_subtasks);
export const rootKey = rootRef => `${ROOT_KIND}:${rootRef}`;

/** Mints the context for one host-routed request to a caller, with its root
 * budget intent. Returns null when the caller holds no active grant: such a
 * request cannot delegate. The header value is returned once; only its hash is
 * stored. */
export function mintTaskContext({ caller_agent_id: caller, ttl_ms: ttl }, options = {}) {
  const ctx = context(options);
  if (!AGENT_ID.test(caller || "")) throw denied("agent_invalid");
  if (!Number.isSafeInteger(ttl) || ttl < LIMITS.minDeadlineMs || ttl > LIMITS.maxTaskContextMs) throw denied("context_ttl_invalid");
  const now = nowOf(ctx);
  const grants = activeGrants(listGrants(ctx), iso(now)).filter(grant => grant.caller_agent_id === caller);
  if (!grants.length) return null;
  const secret = randomBytes(32).toString("hex");
  const value = parseDocument("taskContext", {
    schema: SCHEMAS.taskContext, context_id: newRef("ctx"), root_ref: newRef("root"), caller_agent_id: caller, depth: 0,
    issued_at: iso(now), expires_at: iso(now + ttl), root_budget: rootBudgetFor(grants), token_sha256: hashOf(secret),
  });
  ctx.coordinator.reserveIntent(rootKey(value.root_ref), value.context_id, {
    kind: ROOT_KIND, root_ref: value.root_ref, caller_agent_id: caller, ...value.root_budget,
    subtasks: 0, reserved_tokens: 0, consumed_tokens: 0, unknown_tokens: 0, settled: {},
  });
  writeJson(fileOf(ctx, "contexts", `${value.context_id}.json`), value);
  return { header: `${value.context_id}.${secret}`, context: value };
}

/** Step 2: the context must be this caller's, unexpired and at depth 0. */
export function verifyTaskContext(header, callerId, options = {}) {
  const ctx = context(options);
  if (header === undefined || header === null || header === "") throw denied("context_missing");
  const match = typeof header === "string" ? header.match(CONTEXT_TOKEN) : null;
  if (!match) throw denied("context_invalid");
  let value;
  try { value = parseDocument("taskContext", readJson(fileOf(ctx, "contexts", `${match[1]}.json`))); }
  catch { throw denied("context_invalid"); }
  if (!sameHash(value.token_sha256, hashOf(match[2]))) throw denied("context_invalid");
  if (value.caller_agent_id !== callerId) throw denied("context_other_caller");
  if (Date.parse(value.expires_at) <= nowOf(ctx)) throw denied("context_expired");
  if (value.depth !== 0) throw denied("depth_exceeded");
  return value;
}

// ---------------------------------------------------------------------------
// Admission, plan 6.9 steps 1-8. Steps 9-11 (claim, availability, admitted)
// belong to the service.

const conflictToPeer = error => {
  if (error?.code === "idempotency_conflict") return peerError("peer_idempotency_conflict");
  if (error?.code === "execution_queue_full") return peerError("peer_busy", "caller_concurrency");
  return error;
};

/** Returns the reserved task intent and its envelope, or throws a typed
 * `peer_*` error. Nothing here contacts an executor.
 *
 * `expect` is for a binding that addresses one provider and repeats what its
 * client was shown (A2A): `provider_agent_id`, `root_ref` and
 * `descriptor_revision`. Each one can only refuse a request that the host
 * would otherwise admit; none of them selects a caller, a grant or a budget. */
export async function admitDelegation({ token, contextHeader, body, expect = {} }, options = {}) {
  const ctx = context(options);
  const { caller_agent_id: caller } = verifyPeerToken(token, ctx); // 1
  const taskContext = verifyTaskContext(contextHeader, caller, ctx); // 2
  if (expect.root_ref !== undefined && expect.root_ref !== taskContext.root_ref) throw peerError("peer_input_invalid", "invalid:context_id");
  const request = parseDelegationRequest(body); // 3
  const { capability_id: capabilityId, version_major: major } = request.capability_ref;
  const now = nowOf(ctx);

  // 4. Grant for caller x capability x major, its validity and data policy.
  const all = listGrants(ctx).filter(grant => grant.caller_agent_id === caller && grant.capability_id === capabilityId
    && (expect.provider_agent_id === undefined || grant.provider_agent_id === expect.provider_agent_id));
  if (!all.length) throw denied("no_grant");
  const active = activeGrants(all, iso(now));
  if (!active.length) throw denied(all.some(grant => grant.revoked_at) ? "grant_revoked" : "grant_expired");
  const granted = active.filter(grant => grant.version_major === major);
  if (!granted.length) throw peerError("peer_version_mismatch");
  const categories = request.inputs.map(part => part.data_category);
  const allowed = granted.filter(grant => categories.every(category => grant.data_categories.includes(category)));
  if (!allowed.length) throw denied("data_category");
  allowed.sort((a, b) => a.provider_agent_id.localeCompare(b.provider_agent_id) || a.grant_id.localeCompare(b.grant_id));
  const grant = allowed[0];

  // 5. Current descriptor against the grant pin.
  const projected = await hostDescriptor(grant.provider_agent_id, capabilityId, ctx);
  if (projected.issue) throw peerError("peer_unavailable", "identity_conflict");
  const { descriptor } = projected;
  if (Number(descriptor.portable.capability_version.split(".")[0]) !== major) throw peerError("peer_version_mismatch");
  if (descriptor.evidence.status !== "verified" || descriptor.descriptor_revision !== grant.pinned_descriptor_revision) throw peerError("peer_evidence_stale");
  if (expect.descriptor_revision !== undefined && expect.descriptor_revision !== descriptor.descriptor_revision) throw peerError("peer_evidence_stale", "descriptor_changed");

  // 6. Inputs against the descriptor; the deadline fits grant, descriptor and context.
  const [part] = request.inputs;
  if (!categories.every(category => descriptor.portable.data_categories.includes(category))) throw denied("data_category");
  if (Buffer.byteLength(canonicalJson(part.data)) > descriptor.portable.limits.max_input_bytes) throw peerError("peer_input_invalid", "input_too_large");
  if (validateAgainstSchema(descriptor.portable.input_schema, part.data).length) throw peerError("peer_input_invalid", "input_schema");
  const limit = Math.min(grant.deadline_ms, descriptor.portable.limits.max_deadline_ms, Date.parse(taskContext.expires_at) - now);
  const deadline = Math.min(request.deadline_ms ?? limit, limit);
  if (deadline < LIMITS.minDeadlineMs) throw denied("context_expired");

  // 7-8. Idempotency and one transaction: task intent, per-caller concurrency,
  // quota window and root budget.
  const scope = idempotencyScope({ caller_agent_id: caller, root_ref: taskContext.root_ref, idempotency_key: request.idempotency_key });
  const reservation = taskReservation(taskContext.root_budget);
  const envelope = buildTaskEnvelope(request, {
    now, root_ref: taskContext.root_ref, delegation_ref: newRef("del"), caller_agent_id: caller, receiver_agent_id: grant.provider_agent_id,
    capability_version: descriptor.portable.capability_version, descriptor_revision: descriptor.descriptor_revision, deadline_ms: deadline,
    grant_ref: grant.grant_id, budget_reservation_ref: sha256Hex(rootKey(taskContext.root_ref)), trace_ref: newRef("trace"),
  });
  const windowStart = iso(now - grant.quota.window_ms);
  const guard = (intent, tx) => {
    if (tx.countIntents({ kind: TASK_KIND, field: "grant_id", value: grant.grant_id, createdSince: windowStart }) >= grant.quota.max_calls) throw peerError("peer_budget_exhausted", "quota");
    const root = tx.getIntent(rootKey(taskContext.root_ref));
    if (!root || root.caller_agent_id !== caller) throw denied("context_invalid");
    if (root.subtasks + 1 > root.max_subtasks) throw peerError("peer_budget_exhausted", "root_subtasks");
    if (rootCharged(root) + reservation > root.max_reserved_tokens) throw peerError("peer_budget_exhausted", "root_tokens");
    tx.updateIntent(rootKey(taskContext.root_ref), { subtasks: root.subtasks + 1, reserved_tokens: root.reserved_tokens + reservation }, root.revision);
  };
  let reserved;
  try {
    reserved = ctx.coordinator.reserveIntent(scope, envelope.payload_hash, {
      kind: TASK_KIND, caller_agent_id: caller, provider_agent_id: grant.provider_agent_id, grant_id: grant.grant_id,
      root_ref: taskContext.root_ref, context_id: taskContext.context_id, binding_ref: descriptor.binding_ref,
      provenance: { implementation_revision: descriptor.evidence.implementation_revision, evidence_revision: descriptor.evidence.evidence_revision },
      reservation: { subtasks: 1, tokens: reservation }, envelope,
    }, { limit: { max: 256, states: ACTIVE_TASK_STATES, scopeField: "caller_agent_id", scopeMax: 1 }, guard });
  } catch (error) { throw conflictToPeer(error); }
  // A repeated key returns its task. For a binding that addresses one provider, the task of another
  // provider is not what was asked for again: the key is in use.
  if (expect.provider_agent_id !== undefined && reserved.intent.provider_agent_id !== expect.provider_agent_id) throw peerError("peer_idempotency_conflict");
  // The descriptor is the one admission checked; the service validates the output against it.
  return { created: reserved.created, intent: reserved.intent, envelope: reserved.intent.envelope, request, descriptor };
}

// ---------------------------------------------------------------------------
// Root budget settlement. Idempotent per task; a lost or unknown outcome keeps
// its reservation charged, because unknown usage is never zero.

/** `outcome`: `released` (never dispatched: the subtask and its tokens are
 * returned), `measured` (tokens used; the rest of the reservation returns) or
 * `unknown` (the reservation stays charged). */
export function settleRootBudget(task, { outcome, tokens = null }, options = {}) {
  const ctx = context(options);
  if (!["released", "measured", "unknown"].includes(outcome)) throw new Error("communication_settlement_invalid");
  if (outcome === "measured" && (!Number.isSafeInteger(tokens) || tokens < 0)) throw new Error("communication_settlement_invalid");
  const key = rootKey(task.root_ref);
  for (let attempt = 0; attempt < 8; attempt++) {
    const root = ctx.coordinator.getIntent(key);
    if (!root) throw new Error("communication_root_missing");
    if (root.settled[task.id]) return root;
    const reserved = task.reservation.tokens;
    const patch = { settled: { ...root.settled, [task.id]: outcome } };
    if (outcome === "released") Object.assign(patch, { subtasks: root.subtasks - 1, reserved_tokens: root.reserved_tokens - reserved });
    if (outcome === "measured") Object.assign(patch, { reserved_tokens: root.reserved_tokens - reserved, consumed_tokens: root.consumed_tokens + tokens });
    if (outcome === "unknown") Object.assign(patch, { unknown_tokens: root.unknown_tokens + reserved });
    try { return ctx.coordinator.updateIntent(key, patch, root.revision); }
    catch (error) { if (error.code !== "execution_revision_conflict") throw error; }
  }
  throw new Error("communication_settlement_contended");
}

/** Charged tokens of a root: measured use plus every reservation still held. */
export const rootCharged = root => root.consumed_tokens + root.reserved_tokens;
