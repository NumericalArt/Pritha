import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { processGroupExited } from "./owned-process.mjs";

function executionDatabase() {
  // Keep native loading at runtime: Turbopack rewrites createRequire(node:sqlite)
  // into an unsupported URL external in the production server bundle.
  const DatabaseSync = process.getBuiltinModule?.("node:sqlite")?.DatabaseSync;
  if (!DatabaseSync) throw new ExecutionConflict("execution_runtime_unsupported", "Task execution requires Node.js 22.13 or newer.");
  return DatabaseSync;
}

export function executionRuntimeReady() {
  let db;
  try {
    const DatabaseSync = executionDatabase();
    db = new DatabaseSync(":memory:");
    return db.prepare("SELECT 1 AS ready").get().ready === 1;
  } catch { return false; }
  finally { db?.close(); }
}

const processGeneration = randomUUID();
const digest = value => createHash("sha256").update(String(value)).digest("hex");
const now = () => new Date().toISOString();

export class ExecutionConflict extends Error {
  constructor(code, message = "The operation is waiting for its execution owner.") {
    super(message);
    this.name = "ExecutionConflict";
    this.code = code;
  }
}

function processStamp(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return null;
  try {
    return execFileSync("/bin/ps", ["-p", String(pid), "-o", "lstart="], {
      encoding: "utf8", timeout: 1000, stdio: ["ignore", "pipe", "ignore"],
    }).trim() || null;
  } catch { return null; }
}

const ownStamp = processStamp(process.pid);

function metadataOwnerGone(row) {
  if (Number(row.pid) === process.pid) return row.process_stamp !== ownStamp && row.process_stamp != null && ownStamp != null;
  try { process.kill(Number(row.pid), 0); }
  catch (error) { return error.code === "ESRCH"; }
  const stamp = processStamp(Number(row.pid));
  return stamp != null && row.process_stamp != null && stamp !== row.process_stamp;
}

function privateDatabase(stateRoot, directory) {
  mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
  const canonicalRoot = realpathSync(stateRoot);
  const target = path.resolve(directory);
  if (target !== path.resolve(stateRoot) && !target.startsWith(`${path.resolve(stateRoot)}${path.sep}`)) {
    throw new ExecutionConflict("execution_store_outside_state");
  }
  mkdirSync(target, { recursive: true, mode: 0o700 });
  const realTarget = realpathSync(target);
  if (realTarget !== canonicalRoot && !realTarget.startsWith(`${canonicalRoot}${path.sep}`)) {
    throw new ExecutionConflict("execution_store_symlink_escape");
  }
  chmodSync(realTarget, 0o700);
  const file = path.join(realTarget, "execution.sqlite");
  for (const name of [file, `${file}-wal`, `${file}-shm`]) {
    // SQLite removes idle WAL/SHM files as other owners close. One lstat both
    // validates present entries and tolerates that normal disappearance; an
    // exists-then-stat pair races and also misses dangling symlinks.
    let info;
    try { info = lstatSync(name); }
    catch (error) { if (error.code === "ENOENT") continue; throw error; }
    if (!info.isFile() || info.isSymbolicLink()) {
      throw new ExecutionConflict("execution_store_invalid_file");
    }
  }
  return file;
}

function validKey(value) {
  if (typeof value !== "string" || !value || value.length > 2048) throw new ExecutionConflict("execution_key_invalid");
  return digest(value);
}

function decoded(row) { return row ? JSON.parse(row.value) : null; }

const thenable = value => value !== null && (typeof value === "object" || typeof value === "function") && typeof value.then === "function";

/** Runs inside an open transaction; callers own BEGIN/COMMIT. */
function writeIntent(coordinator, id, patch, expectedRevision) {
  const current = decoded(coordinator.db.prepare("SELECT value FROM execution_intents WHERE key=?").get(id));
  if (!current) throw new ExecutionConflict("execution_not_found");
  if (expectedRevision !== undefined && current.revision !== expectedRevision) throw new ExecutionConflict("execution_revision_conflict");
  const value = { ...current, ...patch, id, hash: current.hash, kind: current.kind, revision: current.revision + 1, updatedAt: now() };
  coordinator.db.prepare("UPDATE execution_intents SET state=?,revision=?,value=? WHERE key=?")
    .run(value.state, value.revision, JSON.stringify(value), id);
  coordinator.appendEvent({ executionId: id, chatId: value.chatId || null, taskId: value.taskId || null, nativeThreadId: value.nativeThreadId || null, storage: value.storage || value.stateIdentityHash || null, state: value.state, revision: value.revision });
  return value;
}

/** Counts intents of one kind, optionally by state, one top-level field and a
 * creation window (inclusive). Runs inside the caller's transaction. */
function countIntents(coordinator, { kind, states, field, value, createdSince } = {}) {
  if (typeof kind !== "string" || !kind) throw new ExecutionConflict("execution_count_invalid");
  const clauses = ["kind=?"], parameters = [kind];
  if (states !== undefined) {
    if (!Array.isArray(states) || !states.length || states.some(state => typeof state !== "string")) throw new ExecutionConflict("execution_count_invalid");
    clauses.push(`state IN (${states.map(() => "?").join(",")})`); parameters.push(...states);
  }
  if (field !== undefined) {
    // The field name is interpolated into the JSON path, so only plain identifiers pass.
    if (typeof field !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(field) || !["string", "number"].includes(typeof value)) throw new ExecutionConflict("execution_count_invalid");
    clauses.push(`json_extract(value, '$.${field}')=?`); parameters.push(value);
  }
  if (createdSince !== undefined) {
    const since = new Date(createdSince);
    if (typeof createdSince !== "string" || !Number.isFinite(since.getTime())) throw new ExecutionConflict("execution_count_invalid");
    clauses.push("json_extract(value, '$.createdAt')>=?"); parameters.push(since.toISOString());
  }
  return Number(coordinator.db.prepare(`SELECT COUNT(*) AS count FROM execution_intents WHERE ${clauses.join(" AND ")}`).get(...parameters).count);
}

/** A view of the open transaction for a synchronous callback. It may read
 * intents and update at most one, always against an expected revision. It
 * stops working once the callback returns, so an asynchronous continuation can
 * never write outside the transaction. */
function transactionScope(coordinator) {
  let open = true, updated = false;
  const check = () => { if (!open) throw new ExecutionConflict("execution_scope_closed"); };
  return {
    api: Object.freeze({
      getIntent: key => { check(); return decoded(coordinator.db.prepare("SELECT value FROM execution_intents WHERE key=?").get(validKey(key))); },
      countIntents: options => { check(); return countIntents(coordinator, options); },
      updateIntent: (key, patch, expectedRevision) => {
        check();
        if (updated) throw new ExecutionConflict("execution_scope_update_limit");
        if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw new ExecutionConflict("execution_revision_required");
        const value = writeIntent(coordinator, validKey(key), patch, expectedRevision);
        updated = true;
        return value;
      },
    }),
    close: () => { open = false; },
  };
}

/** Calls `callback(...args, scope)` and refuses an asynchronous result; the
 * enclosing transaction then rolls back everything the callback wrote. */
function runInScope(coordinator, callback, args, code) {
  const scope = transactionScope(coordinator);
  let result;
  try { result = callback(...args, scope.api); }
  finally { scope.close(); }
  if (thenable(result)) {
    result.then(undefined, () => {}); // Its writes are refused or rolled back below.
    throw new ExecutionConflict(code);
  }
  return result;
}

/** The only kinds `deleteIntents` accepts: records of agent communication. */
const DELETABLE_KINDS = new Set(["peer-task", "peer-root"]);

/** Instance-local coordination, never a generated memory database. No RPC runs inside a transaction. */
export class ExecutionCoordinator {
  #voiceCliExitTimer;
  constructor({ stateRoot, directory = path.join(stateRoot, "execution") }) {
    const DatabaseSync = executionDatabase();
    this.file = privateDatabase(stateRoot, directory);
    this.db = new DatabaseSync(this.file);
    chmodSync(this.file, 0o600);
    const tables = () => this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('execution_meta','execution_claims','execution_intents','execution_events')").all();
    const checked = () => {
      const rows = tables();
      if (!rows.some(row => row.name === 'execution_meta')) return false;
      const meta = this.db.prepare("SELECT key,value FROM execution_meta WHERE key IN ('schema','admission','capacity')").all();
      if (meta.find(row => row.key === 'schema')?.value !== "1") throw new ExecutionConflict("execution_schema_unsupported");
      return rows.length === 4 && meta.length === 3;
    };
    // Normal opens, including progress reads, need no schema writes. Several
    // first-time owners may race to set WAL; only initialization retries BUSY.
    const deadline = Date.now() + 2000;
    try {
      this.db.exec("PRAGMA busy_timeout=200; PRAGMA synchronous=FULL;");
      for (;;) {
        let transaction = false;
        try {
          const ready = checked();
          if (this.db.prepare("PRAGMA journal_mode").get().journal_mode !== 'wal') this.db.exec("PRAGMA journal_mode=WAL");
          if (!ready) {
            this.db.exec("BEGIN IMMEDIATE"); transaction = true;
            if (!checked()) {
              this.db.exec(`
                CREATE TABLE IF NOT EXISTS execution_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                INSERT OR IGNORE INTO execution_meta VALUES ('schema', '1');
                CREATE TABLE IF NOT EXISTS execution_claims (
                  resource TEXT NOT NULL, owner TEXT NOT NULL, mode TEXT NOT NULL,
                  kind TEXT NOT NULL, pid INTEGER NOT NULL, process_stamp TEXT,
                  generation TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(resource, owner)
                );
                CREATE TABLE IF NOT EXISTS execution_intents (
                  key TEXT PRIMARY KEY, hash TEXT NOT NULL, kind TEXT NOT NULL,
                  state TEXT NOT NULL, revision INTEGER NOT NULL, value TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS execution_events (
                  sequence INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT NOT NULL
                );
              `);
              this.db.prepare("INSERT OR IGNORE INTO execution_meta VALUES ('admission',?)").run(['primary','replica'].includes(process.env.PRITHA_INSTANCE_ROLE)?'paused':'enabled');
              this.db.prepare("INSERT OR IGNORE INTO execution_meta VALUES ('capacity','3')").run();
            }
            this.db.exec("COMMIT"); transaction = false;
          }
          break;
        } catch (error) {
          if (transaction) this.db.exec("ROLLBACK");
          if (![5,6].includes(error.errcode) || Date.now() >= deadline) throw error;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
        }
      }
      // Concurrent writers can hold the lock through process-identity checks.
      // Let SQLite wait briefly, including when releasing a completed mutation;
      // an uncontended write stays immediate and the operation is never replayed.
      this.db.exec("PRAGMA busy_timeout=2000;");
    } catch (error) { this.db.close(); throw error; }
  }

  admission() {
    return {enabled:this.db.prepare("SELECT value FROM execution_meta WHERE key='admission'").get()?.value==='enabled',capacity:Number(this.db.prepare("SELECT value FROM execution_meta WHERE key='capacity'").get()?.value || 3)};
  }
  /** True when every task slot is taken, so a refused claim means "wait", not "this chat is busy". */
  capacityFull() {
    const count = Number(this.db.prepare("SELECT COUNT(DISTINCT owner) AS count FROM execution_claims WHERE kind='turn'").get().count);
    return count >= this.admission().capacity;
  }
  setAdmission(enabled,capacity=this.admission().capacity) {
    if(!Number.isSafeInteger(capacity) || capacity<1 || capacity>16)throw new ExecutionConflict('execution_capacity_invalid');
    return this.transaction(()=>{
      this.db.prepare("INSERT OR REPLACE INTO execution_meta VALUES ('admission',?)").run(enabled?'enabled':'paused');
      this.db.prepare("INSERT OR REPLACE INTO execution_meta VALUES ('capacity',?)").run(String(capacity));
      this.appendEvent({state:enabled?'admission_enabled':'admission_paused',capacity});
      return this.admission();
    });
  }

  transaction(operation) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      if (result && typeof result.then === "function") throw new Error("execution_transaction_must_be_synchronous");
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch { /* Preserve the original failure. */ }
      throw error;
    }
  }

  /** `guard(intent, scope)` runs only when a new intent would be created, after
   * the limit check and inside the same transaction. It can veto by throwing,
   * or update one other intent (for example a shared budget) with an expected
   * revision; a veto rolls both back. A replay of the same key never runs it. */
  reserveIntent(key, hash, value, { limit, initialState = "reserved", guard } = {}) {
    if (!["reserved","queued"].includes(initialState)) throw new ExecutionConflict("execution_initial_state_invalid");
    if (guard !== undefined && typeof guard !== "function") throw new ExecutionConflict("execution_guard_invalid");
    const id = validKey(key);
    if (typeof hash !== "string" || !hash) throw new ExecutionConflict("execution_hash_invalid");
    return this.transaction(() => {
      const existing = this.db.prepare("SELECT hash,value FROM execution_intents WHERE key=?").get(id);
      if (existing) {
        if (existing.hash !== hash) throw new ExecutionConflict("idempotency_conflict");
        return { created: false, intent: decoded(existing) };
      }
      if (limit) {
        if (!Number.isSafeInteger(limit.max) || limit.max < 1 || !Array.isArray(limit.states) || !limit.states.length) throw new ExecutionConflict("execution_limit_invalid");
        const states = [...new Set(["reserved", ...limit.states])];
        const rows = this.db.prepare(`SELECT value FROM execution_intents WHERE kind=? AND state IN (${states.map(()=>"?").join(",")})`).all(value.kind, ...states).map(decoded);
        if (rows.length >= limit.max || (limit.scopeField && rows.filter(row=>row[limit.scopeField]===value[limit.scopeField]).length >= limit.scopeMax)) throw new ExecutionConflict("execution_queue_full");
      }
      const intent = { ...value, id, hash, state: initialState, revision: 1, createdAt: now(), updatedAt: now() };
      // The guard sees exactly what will be stored and cannot change it.
      if (guard) runInScope(this, guard, [JSON.parse(JSON.stringify(intent))], "execution_guard_must_be_synchronous");
      this.db.prepare("INSERT INTO execution_intents VALUES (?,?,?,?,?,?)")
        .run(id, hash, String(value.kind || "operation"), intent.state, intent.revision, JSON.stringify(intent));
      if(initialState!=="reserved") this.appendEvent({executionId:id,chatId:value.chatId || null,taskId:value.taskId || null,state:initialState,revision:1});
      return { created: true, intent };
    });
  }

  getIntent(key) { return decoded(this.db.prepare("SELECT value FROM execution_intents WHERE key=?").get(validKey(key))); }
  getIntentById(id) {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new ExecutionConflict("execution_id_invalid");
    return decoded(this.db.prepare("SELECT value FROM execution_intents WHERE key=?").get(id));
  }

  updateIntent(key, patch, expectedRevision) {
    const id = validKey(key);
    return this.transaction(() => writeIntent(this, id, patch, expectedRevision));
  }

  /** In creation order; `newestFirst` reverses it, so a bounded listing holds
   * the most recent intents instead of the oldest. */
  listIntents({ states, kind, chatId, turnId, limit = 200, newestFirst = false } = {}) {
    const clauses = [], parameters = [];
    if (states?.length) { clauses.push(`state IN (${states.map(() => "?").join(",")})`); parameters.push(...states); }
    if (kind) { clauses.push("kind=?"); parameters.push(kind); }
    if (chatId) { clauses.push("json_extract(value, '$.chatId')=?"); parameters.push(chatId); }
    if (turnId) { clauses.push("json_extract(value, '$.turnId')=?"); parameters.push(turnId); }
    return this.db.prepare(`SELECT value FROM execution_intents${clauses.length ? ` WHERE ${clauses.join(" AND ")}` : ""} ORDER BY rowid${newestFirst === true ? " DESC" : ""} LIMIT ?`)
      .all(...parameters, Math.max(1, Math.min(limit, 1000))).map(decoded);
  }

  /** Retention for communication records, which own no execution once they
   * are settled: deletes intents of one `peer-*` kind by id, each only while it
   * is in one of `states`. Chat and provider intents can never be deleted
   * here. Events stay as the audit trail. Returns the ids deleted. */
  deleteIntents(kind, ids, { states } = {}) {
    if (!DELETABLE_KINDS.has(kind)) throw new ExecutionConflict("execution_delete_kind_invalid");
    if (!Array.isArray(ids) || ids.length > 1000 || ids.some(id => typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id))) throw new ExecutionConflict("execution_id_invalid");
    if (!Array.isArray(states) || !states.length || states.some(state => typeof state !== "string" || !state)) throw new ExecutionConflict("execution_delete_states_invalid");
    return this.transaction(() => {
      const statement = this.db.prepare(`DELETE FROM execution_intents WHERE key=? AND kind=? AND state IN (${states.map(() => "?").join(",")})`);
      return ids.filter(id => Number(statement.run(id, kind, ...states).changes) > 0);
    });
  }

  appendEvent(value) {
    this.db.prepare("INSERT INTO execution_events(value) VALUES (?)").run(JSON.stringify({ ...value, timestamp: now() }));
    this.db.prepare("DELETE FROM execution_events WHERE sequence < (SELECT MAX(sequence)-2000 FROM execution_events)").run();
  }

  events(after = 0) {
    return this.db.prepare("SELECT sequence,value FROM execution_events WHERE sequence>? ORDER BY sequence LIMIT 250")
      .all(after).map(row => ({ sequence: Number(row.sequence), ...decoded(row) }));
  }

  eventWindow() {
    const row=this.db.prepare("SELECT MIN(sequence) AS oldest, MAX(sequence) AS newest FROM execution_events").get();
    return {oldest:Number(row.oldest || 0),newest:Number(row.newest || 0)};
  }

  workspaceConflict(resources, mode, owner, generation) {
    const paths=resources.filter(resource=>resource.startsWith("workspace:")).map(resource=>resource.slice(10));
    if (!paths.length) return false;
    return this.claims().some(row=> {
      if ((row.owner===owner && row.generation===generation) || (row.mode==="read" && mode==="read"))return false;
      const held=row.detail.workspacePath;
      return typeof held==="string" && paths.some(candidate=>candidate===held || candidate.startsWith(held+path.sep) || held.startsWith(candidate+path.sep))
        && !(row.kind==="metadata" && metadataOwnerGone(row));
    });
  }

  claims() {
    return this.db.prepare("SELECT resource,owner,mode,kind,pid,process_stamp,generation,value FROM execution_claims")
      .all().map(row => ({ ...row, pid: Number(row.pid), detail: JSON.parse(row.value) }));
  }

  /** Execution claims never expire automatically; a dead dispatcher may have a live native turn. */
  claim(resources, owner, { kind = "turn", detail = {}, capacity, mode = "write" } = {}) {
    if (!Array.isArray(resources) || resources.length === 0 || !owner) throw new ExecutionConflict("execution_claim_invalid");
    const ownerHash = validKey(owner);
    const keys = [...new Set(resources.map(validKey))].sort();
    const generation = randomUUID();
    const acquire = this.transaction(() => {
      const continuing=kind==='turn' && detail.taskId && this.getIntent(`voice-workflow:${detail.taskId}`)?.state==='running';
      if(kind!=='metadata' && !this.admission().enabled && !continuing)throw new ExecutionConflict('execution_draining','New tasks are paused for a managed update. Existing task controls remain available.');
      if (this.workspaceConflict(resources,mode,ownerHash,generation)) return false;
      if (capacity !== undefined) {
        if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 64) throw new ExecutionConflict("execution_capacity_invalid");
        const count = Number(this.db.prepare("SELECT COUNT(DISTINCT owner) AS count FROM execution_claims WHERE kind='turn'").get().count);
        if (count >= capacity) return false;
      }
      for (const key of keys) {
        const rows = this.db.prepare("SELECT * FROM execution_claims WHERE resource=?").all(key);
        for (const row of rows) {
          // Only metadata locks can recover on owner-process exit; never native/workspace execution.
          if (row.kind === "metadata" && metadataOwnerGone(row)) {
            this.db.prepare("DELETE FROM execution_claims WHERE resource=? AND owner=? AND generation=?").run(key, row.owner, row.generation);
            continue;
          }
          if (mode !== "read" || row.mode !== "read") return false;
        }
      }
      for (const key of keys) this.db.prepare("INSERT INTO execution_claims VALUES (?,?,?,?,?,?,?,?)")
        .run(key, ownerHash, mode, kind, process.pid, ownStamp, generation, JSON.stringify({ ...detail, processGeneration, createdAt: now(),workspacePath:resources.find(resource=>validKey(resource)===key && resource.startsWith("workspace:"))?.slice(10) }));
      if(kind!=='metadata')this.db.prepare("INSERT OR REPLACE INTO execution_meta VALUES ('runtime_floor','1')").run();
      return true;
    });
    if (!acquire) return null;
    let released = false;
    return {
      owner: ownerHash,
      generation,
      assertOwned: () => {
        if (released || keys.some(key => !this.db.prepare("SELECT 1 FROM execution_claims WHERE resource=? AND owner=? AND generation=?").get(key, ownerHash, generation))) {
          throw new ExecutionConflict("execution_owner_changed");
        }
      },
      release: () => {
        if (released) return;
        this.transaction(() => this.db.prepare("DELETE FROM execution_claims WHERE owner=? AND generation=?").run(ownerHash, generation));
        released = true;
      },
    };
  }

  reconcileRelease(owner, generation) {
    return this.transaction(() => Number(this.db.prepare("DELETE FROM execution_claims WHERE owner=? AND generation=?").run(owner, generation).changes));
  }

  /** A closed CLI leader can leave descendants in its group. Persist the close
   * receipt immediately. Complete both intents and retire their exact leases
   * together only when the OS confirms the group is gone. */
  reconcileVoiceCliExit(taskId, round, receipt) {
    return this.transaction(() => {
      const cli = this.getIntent(`voice-cli:${taskId}:${round}`);
      const workflow = this.getIntent(`voice-workflow:${taskId}`);
      if (cli?.kind !== "voice-cli" || workflow?.kind !== "voice-workflow" ||
          cli.taskId !== taskId || workflow.taskId !== taskId || cli.round !== round || workflow.round !== round) return "unconfirmed";
      if (cli.owner !== cli.id || workflow.owner !== workflow.id || !cli.generation || !workflow.generation ||
          (cli.workflowGeneration !== undefined && cli.workflowGeneration !== workflow.generation)) return "unconfirmed";
      if (!cli.processGeneration || !cli.processBirth || !Number.isSafeInteger(cli.pid) || cli.pid <= 1 ||
          cli.processGroup !== cli.pid || (receipt && receipt.processGeneration !== cli.processGeneration)) return "unconfirmed";
      if (cli.state === "completed" && workflow.state === "completed") return "completed";
      if (!["running", "unknown"].includes(workflow.state)) return "unconfirmed";
      // Older versions also stored code and signal on the closed 'unknown' attempt.
      // Unknown delivery without a leader exit receipt is never enough.
      if (cli.state !== (receipt ? "running" : "unknown")) return "unconfirmed";
      const {code, signal} = receipt ?? cli;
      const exitedNormally = Number.isSafeInteger(code) && code >= 0 && signal === null;
      const exitedBySignal = code === null && typeof signal === "string" && /^SIG[A-Z0-9]+$/.test(signal);
      if (!exitedNormally && !exitedBySignal) return "unconfirmed";
      const held = this.db.prepare("SELECT 1 FROM execution_claims WHERE owner=? AND generation=? AND kind=? LIMIT 1");
      if (!held.get(cli.owner, cli.generation, "turn") || !held.get(workflow.owner, workflow.generation, "voice-workflow")) return "unconfirmed";

      const gone = processGroupExited(cli.processGroup);
      const state = gone ? "completed" : "unknown";
      if (receipt || gone) writeIntent(this, cli.id, {state, code, signal}, cli.revision);
      if (workflow.state !== state) writeIntent(this, workflow.id, {state}, workflow.revision);
      if (!gone) return "pending";
      const release = this.db.prepare("DELETE FROM execution_claims WHERE owner=? AND generation=?");
      release.run(cli.owner, cli.generation);
      release.run(workflow.owner, workflow.generation);
      return "completed";
    });
  }

  /** Observe only outstanding CLI slot owners. One unref'ed timer per database
   * connection backs off while a group drains and stops when no exit is pending. */
  watchVoiceCliExits() {
    if (this.#voiceCliExitTimer) return;
    let delay = 100;
    const schedule = () => {
      this.#voiceCliExitTimer = setTimeout(() => {
        this.#voiceCliExitTimer = undefined;
        let pending = false;
        try {
          for (const {kind, detail} of this.claims()) {
            if (kind !== "turn" || typeof detail.intentKey !== "string" || !detail.intentKey.startsWith("voice-cli:")) continue;
            const cli = this.getIntent(detail.intentKey);
            if (cli?.kind === "voice-cli" && cli.state === "unknown" &&
                this.reconcileVoiceCliExit(cli.taskId, cli.round) === "pending") pending = true;
          }
        } catch (error) {
          if (error.errcode !== 5 && error.errcode !== 6) {
            console.error("Could not reconcile Voice CLI exit receipts.", error.code ?? error.name);
            return;
          }
          pending = true;
        }
        delay = Math.min(delay * 2, 5000);
        if (pending) schedule();
      }, delay);
      this.#voiceCliExitTimer.unref();
    };
    schedule();
  }

  /** HTTP work the host sends itself has no subprocess that can outlive its
   * server owner, so a proven owner-process exit ends it. Native/provider CLI
   * leases still require their separate process-tree proof, hence the `-http`
   * suffix. `recordOutcome(detail, scope)` records the uncertain outcome in the
   * same transaction before the claim is released; if it throws, nothing is
   * released. */
  reconcileHttpClaims(executionKind, recordOutcome) {
    if (typeof executionKind !== "string" || !/^[a-z][a-z0-9-]{0,58}-http$/.test(executionKind)) throw new ExecutionConflict("execution_kind_invalid");
    if (typeof recordOutcome !== "function") throw new ExecutionConflict("execution_reconcile_invalid");
    return this.transaction(() => {
      const released = new Set();
      for (const row of this.claims()) {
        if (row.kind !== "turn" || row.detail.executionKind !== executionKind || released.has(row.owner) || !metadataOwnerGone(row)) continue;
        runInScope(this, recordOutcome, [row.detail], "execution_reconcile_must_be_synchronous");
        this.db.prepare("DELETE FROM execution_claims WHERE owner=? AND generation=?").run(row.owner, row.generation);
        released.add(row.owner);
      }
      return released.size;
    });
  }

  reconcileVoiceHttpRequests(recordOutcome) { return this.reconcileHttpClaims("voice-http", recordOutcome); }

  /** Add resources to an already verified logical owner without releasing earlier claims. */
  extend(owner, generation, resources, { mode = "write" } = {}) {
    const keys = [...new Set(resources.map(validKey))].sort();
    return this.transaction(() => {
      const source = this.db.prepare("SELECT * FROM execution_claims WHERE owner=? AND generation=? LIMIT 1").get(owner, generation);
      if (!source) throw new ExecutionConflict("execution_owner_changed");
      if (this.workspaceConflict(resources,mode,owner,generation)) return false;
      for (const key of keys) {
        const rows = this.db.prepare("SELECT owner,generation,mode FROM execution_claims WHERE resource=?").all(key);
        if (rows.some(row => !(row.owner === owner && row.generation === generation) && (mode !== "read" || row.mode !== "read"))) return false;
      }
      for (const key of keys) {
        this.db.prepare("INSERT OR IGNORE INTO execution_claims VALUES (?,?,?,?,?,?,?,?)")
          .run(key, owner, mode, source.kind, source.pid, source.process_stamp, generation, JSON.stringify({...JSON.parse(source.value),workspacePath:resources.find(resource=>validKey(resource)===key && resource.startsWith("workspace:"))?.slice(10)}));
        // A successful read-to-write upgrade must be visible to other workers.
        if (mode === "write") this.db.prepare("UPDATE execution_claims SET mode='write' WHERE resource=? AND owner=? AND generation=?").run(key, owner, generation);
      }
      return true;
    });
  }

  async withMutation(key, operation, { timeoutMs = 5000 } = {}) {
    const owner = `metadata:${processGeneration}:${randomUUID()}`;
    const deadline = Date.now() + timeoutMs;
    let lease;
    do {
      try { lease = this.claim([`metadata:${key}`], owner, { kind: "metadata" }); }
      catch (error) {
        if (error.errcode !== 5 && error.errcode !== 6) throw error;
      }
      if (lease) break;
      if (Date.now() >= deadline) throw new ExecutionConflict("execution_metadata_busy");
      await new Promise(resolve => setTimeout(resolve, 15));
    } while (true);
    try { lease.assertOwned(); return await operation(); }
    finally { lease.release(); }
  }

  close() { clearTimeout(this.#voiceCliExitTimer); this.db.close(); }
}
