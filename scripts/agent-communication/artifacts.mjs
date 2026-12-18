// Private, content-addressed store for delegation inputs and results (plan
// 6.4, 8). A payload is inline JSON only. It is stored as its canonical JSON,
// so the file name, the envelope's `input_refs[].sha256` and the sha256 of the
// stored bytes are the same value, and every read proves it again. The store
// never resolves anything: a reference is a content address, never a URL, a
// `file:` URI or a path, and nothing inside a payload is ever dereferenced.
//
// Ownership and retention come from the coordinator's `peer-task` intents: an
// input belongs to the tasks whose envelope lists it, a result to the tasks
// whose `result_sha256` names it. Pruning is a plan first; applying it needs
// `yes: true` and re-checks each file under its lock, so a task that starts
// using a payload after the plan keeps it. The service must reserve a task
// intent before it writes that task's payloads (S6).
import fs from "node:fs";
import path from "node:path";
import { atomicWriteFile, withFileLock } from "../lib/atomic-file.mjs";
import { privateStateDirectory, privateStateFile } from "../lib/private-state-path.mjs";
import { readBoundedRegularFile } from "../lib/safe-file-read.mjs";
import { resolvePrithaRoot, resolvePrithaStatePathFrom, resolvePrithaStateRoot } from "../lib/paths.mjs";
import { LIMITS, TERMINAL_STATES, canonicalHash, canonicalJson, peerError, sha256Hex } from "./contracts.mjs";

export const PAYLOAD_KINDS = Object.freeze({
  input: { directory: "inputs", maxBytes: LIMITS.maxInputBytes, retentionMs: 7 * 86400000 },
  result: { directory: "results", maxBytes: LIMITS.maxOutputBytes, retentionMs: 14 * 86400000 },
});
export const PAYLOAD_MEDIA_TYPE = "application/json";
export const PRUNE_PLAN_SCHEMA = "pritha-payload-prune-plan-v1";
const TASK_KIND = "peer-task"; // same value as policy.TASK_KIND, kept local to avoid a cycle
const MAX_TASKS = 1000; // coordinator listing bound; a fuller store refuses to plan
const MAX_FILES = 10000;
const CONTENT_ADDRESS = /^[a-f0-9]{64}$/;
const PAYLOAD_FILE = /^([a-f0-9]{64})\.json$/;
// Store-owned helper files: the lock beside a payload and atomic-write temporaries.
const STORE_FILE = /^(?:[a-f0-9]{64}\.json\.lock(?:\.stale\..+)?|\.[a-f0-9]{64}\.json\..+\.tmp)$/;
const INLINE_PART_FIELDS = new Set(["media_type", "data_category", "data"]);
const NEVER_PRUNED = new Set(["outcome_unknown"]);
const TERMINAL = new Set(TERMINAL_STATES);

export class PayloadStoreError extends Error {
  constructor(code) {
    super(`The payload store refused the operation: ${code}.`);
    this.name = "PayloadStoreError";
    this.code = code;
  }
}
const rejected = reason => peerError("peer_artifact_rejected", reason);

function context(options = {}) {
  const root = path.resolve(options.root || resolvePrithaRoot());
  const stateRoot = resolvePrithaStateRoot({ ...options, root });
  return { ...options, root, stateRoot };
}
const nowOf = options => {
  const value = options.now === undefined ? Date.now() : Date.parse(options.now);
  if (!Number.isFinite(value)) throw new PayloadStoreError("time_invalid");
  return value;
};
const kindOf = kind => {
  if (!Object.hasOwn(PAYLOAD_KINDS, kind)) throw new PayloadStoreError("kind_invalid");
  return PAYLOAD_KINDS[kind];
};
const directoryOf = (ctx, kind) => resolvePrithaStatePathFrom(ctx, "private", "communication", "payloads", kindOf(kind).directory);
export const payloadDirectory = (kind, options = {}) => directoryOf(context(options), kind);

/** A reference is accepted only as a bare sha256 content address. URLs,
 * `file:` URIs, absolute and relative paths are refused before any file
 * system access. */
export function contentAddress(reference) {
  if (typeof reference !== "string") throw rejected("reference_invalid");
  if (CONTENT_ADDRESS.test(reference)) return reference;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(reference)) throw rejected("reference_is_uri");
  if (reference.includes("/") || reference.includes("\\") || reference.startsWith("~") || reference.includes("..")) throw rejected("reference_is_path");
  throw rejected("reference_invalid");
}

/** The payload's path; a symlinked or hard-linked file or directory on the way is refused. */
function fileFor(ctx, kind, sha256, create) {
  try { return privateStateFile(ctx.stateRoot, path.join(directoryOf(ctx, kind), `${sha256}.json`), { createDirectory: create }); }
  catch (error) { if (error.code === "provider_state_path_invalid") throw new PayloadStoreError("payload_unsafe"); throw error; }
}

/** Canonical bytes of an inline JSON part, with the boundary checks. */
function inlineBytes(kind, part, maxBytes) {
  if (!part || typeof part !== "object" || Array.isArray(part)) throw rejected("part_invalid");
  // An A2A file or URL part, or any field beyond the inline shape, is not stored.
  for (const field of Object.keys(part)) if (!INLINE_PART_FIELDS.has(field)) throw rejected("part_not_inline");
  if (part.media_type !== PAYLOAD_MEDIA_TYPE) throw rejected("media_type");
  if (!part.data || typeof part.data !== "object" || Array.isArray(part.data)) throw rejected("data_not_object");
  let text;
  try { text = canonicalJson(part.data); } catch { throw rejected("data_not_json"); }
  const limit = Math.min(kindOf(kind).maxBytes, maxBytes ?? Infinity);
  if (Buffer.byteLength(text, "utf8") > limit) throw rejected("too_large");
  return text;
}

/** Reads and proves one stored payload; `null` when it does not exist. */
function readVerified(file, sha256, limit) {
  let read;
  try { read = readBoundedRegularFile(file, { allowedRoots: [path.dirname(file)], maxBytes: limit }); }
  catch (error) {
    if (error.code === "ENOENT") return null;
    if (error.message === "file_size_limit_exceeded") throw new PayloadStoreError("payload_too_large");
    throw new PayloadStoreError("payload_unsafe");
  }
  if (sha256Hex(read.text) !== sha256) throw new PayloadStoreError("payload_hash_mismatch");
  let data;
  try { data = JSON.parse(read.text); } catch { throw new PayloadStoreError("payload_hash_mismatch"); }
  if (canonicalJson(data) !== read.text) throw new PayloadStoreError("payload_not_canonical");
  return { sha256, media_type: PAYLOAD_MEDIA_TYPE, bytes: read.size, data };
}

/** Stores an inline part's data. Idempotent: the same content returns the
 * same address with `created: false`. An existing file that fails its proof is
 * an error and is never silently replaced. */
export function writePayload(kind, part, options = {}) {
  const ctx = context(options);
  const text = inlineBytes(kind, part, options.maxBytes);
  const sha256 = sha256Hex(text);
  const file = fileFor(ctx, kind, sha256, true);
  return withFileLock(file, () => {
    if (readVerified(file, sha256, kindOf(kind).maxBytes)) return { sha256, bytes: Buffer.byteLength(text, "utf8"), created: false };
    atomicWriteFile(file, text);
    fs.chmodSync(file, 0o600);
    return { sha256, bytes: Buffer.byteLength(text, "utf8"), created: true };
  });
}

/** Returns `{sha256, media_type, bytes, data}`. A missing payload, a size above
 * the limit, a symlink or a hash mismatch is an error, never a partial value. */
export function readPayload(kind, reference, options = {}) {
  const ctx = context(options);
  const sha256 = contentAddress(reference);
  const limit = Math.min(kindOf(kind).maxBytes, options.maxBytes ?? Infinity);
  const file = fileFor(ctx, kind, sha256, false);
  const payload = file === null ? null : readVerified(file, sha256, limit);
  if (!payload) throw new PayloadStoreError("payload_missing");
  return payload;
}

/** Content hash of a part's data, equal to the envelope's input reference. */
export const payloadAddress = data => canonicalHash(data);

// ---------------------------------------------------------------------------
// Retention.

const terminalAt = task => Date.parse(task.finishedAt || task.updatedAt);

/** Payload address → tasks that own it, for one kind. */
function owners(tasks, kind) {
  const map = new Map();
  const add = (sha256, task) => { if (typeof sha256 === "string" && CONTENT_ADDRESS.test(sha256)) map.set(sha256, [...(map.get(sha256) || []), task]); };
  for (const task of tasks) {
    if (kind === "input") for (const ref of task.envelope?.input_refs || []) add(ref.sha256, task);
    else add(task.result_sha256, task);
  }
  return map;
}

function listTasks(ctx) {
  if (!ctx.coordinator) throw new PayloadStoreError("coordinator_required");
  const tasks = ctx.coordinator.listIntents({ kind: TASK_KIND, limit: MAX_TASKS });
  // The listing is bounded; a payload owned by an unlisted task could look orphaned.
  if (tasks.length >= MAX_TASKS) throw new PayloadStoreError("too_many_tasks");
  return tasks;
}

/** Why one payload is kept, or `null` when it may be deleted. */
function keepReason(kind, sha256, file, ownersByKind, now) {
  const retention = kindOf(kind).retentionMs;
  const tasks = ownersByKind[kind].get(sha256) || [];
  if (!tasks.length) {
    let modified;
    try { modified = fs.lstatSync(file).mtimeMs; } catch { return "unreadable"; }
    return modified + retention <= now ? null : "orphan_within_retention";
  }
  if (tasks.some(task => NEVER_PRUNED.has(task.state))) return "outcome_unknown";
  if (tasks.some(task => !TERMINAL.has(task.state))) return "task_not_terminal";
  if (tasks.some(task => !Number.isFinite(terminalAt(task)) || terminalAt(task) + retention > now)) return "within_retention";
  return null;
}

function scan(ctx, kind) {
  const directory = privateStateDirectory(ctx.stateRoot, directoryOf(ctx, kind), { create: false });
  if (!directory) return { directory: null, names: [] };
  const names = fs.readdirSync(directory).sort();
  if (names.length > MAX_FILES) throw new PayloadStoreError("too_many_files");
  return { directory, names };
}

/** Read-only prune plan. It names payloads by kind, address and size only;
 * it never contains payload content. Unknown files are reported, not deleted. */
export function planPayloadPrune(options = {}) {
  const ctx = context(options);
  const now = nowOf(ctx);
  const tasks = listTasks(ctx);
  const ownersByKind = { input: owners(tasks, "input"), result: owners(tasks, "result") };
  const remove = [], keep = {}, skipped = [];
  for (const kind of Object.keys(PAYLOAD_KINDS)) {
    const { directory, names } = scan(ctx, kind);
    for (const name of names) {
      const match = name.match(PAYLOAD_FILE);
      if (!match) { if (!STORE_FILE.test(name)) skipped.push({ kind, reason: "unknown_file" }); continue; }
      const file = path.join(directory, name);
      const info = fs.lstatSync(file);
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) { skipped.push({ kind, sha256: match[1], reason: "not_regular_file" }); continue; }
      const reason = keepReason(kind, match[1], file, ownersByKind, now);
      if (reason) keep[reason] = (keep[reason] || 0) + 1;
      else remove.push({ kind, sha256: match[1], bytes: info.size, owned: ownersByKind[kind].has(match[1]) });
    }
  }
  const body = {
    schema: PRUNE_PLAN_SCHEMA, planned_at: new Date(now).toISOString(),
    retention_ms: Object.fromEntries(Object.entries(PAYLOAD_KINDS).map(([kind, value]) => [kind, value.retentionMs])),
    delete: remove, keep, skipped,
  };
  return { ...body, plan_sha256: canonicalHash(body) };
}

/** Deletes what a plan lists, only with `yes: true`. Each file is re-checked
 * under its lock against the coordinator at apply time; anything that is no
 * longer prunable, or changed, is kept and reported. */
export function applyPayloadPrune(plan, options = {}) {
  const ctx = context(options);
  if (options.yes !== true) throw new PayloadStoreError("confirmation_required");
  const { plan_sha256: digest, ...body } = plan || {};
  if (body.schema !== PRUNE_PLAN_SCHEMA || !Array.isArray(body.delete) || digest !== canonicalHash(body)) throw new PayloadStoreError("plan_invalid");
  const now = nowOf(ctx);
  const deleted = [], kept = [];
  for (const entry of body.delete) {
    const kind = entry.kind;
    kindOf(kind);
    const sha256 = contentAddress(entry.sha256);
    const file = fileFor(ctx, kind, sha256, false);
    if (!file || !fs.existsSync(file)) { kept.push({ kind, sha256, reason: "missing" }); continue; }
    withFileLock(file, () => {
      const tasks = listTasks(ctx);
      const reason = keepReason(kind, sha256, file, { input: owners(tasks, "input"), result: owners(tasks, "result") }, now);
      if (reason) { kept.push({ kind, sha256, reason }); return; }
      if (fs.lstatSync(file).size !== entry.bytes) { kept.push({ kind, sha256, reason: "changed" }); return; }
      fs.unlinkSync(file);
      deleted.push({ kind, sha256, bytes: entry.bytes });
    });
  }
  return { plan_sha256: digest, deleted, kept };
}
