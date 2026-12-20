import { closeSync, constants, existsSync, openSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { privateStateFile } from "../../../../../scripts/lib/private-state-path.mjs";
import { resolvePrithaRoot, resolvePrithaStatePathFrom, resolvePrithaStateRoot } from "../../../../../scripts/lib/paths.mjs";

import type { ScheduledTask } from "./schedule";

export class ScheduledTaskError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export function withStore<T>(write: boolean, work: (db: DatabaseSync) => T): T | null {
  const root = resolvePrithaRoot();
  const stateRoot = resolvePrithaStateRoot({ root });
  const location = resolvePrithaStatePathFrom({ root, stateRoot }, "private", "proactivity", "tasks.sqlite");
  const file = privateStateFile(stateRoot, location, { createDirectory: write });
  if (!file || (!write && !existsSync(file))) return null;
  for (const suffix of ["-journal", "-wal", "-shm"]) privateStateFile(stateRoot, file + suffix, { createDirectory: false });
  if (write) closeSync(openSync(file, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600));
  const db = new DatabaseSync(file, { readOnly: !write });
  try {
    db.exec("PRAGMA busy_timeout=2000");
    db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
    const version = db.prepare("PRAGMA user_version").get()?.user_version;
    if (version === 0 && !db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()) {
      // Another request may have opened the file before its first successful save.
      if (!write) return null;
      db.exec(`CREATE TABLE tasks (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
        CREATE TABLE runs (id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), payload TEXT NOT NULL);
        CREATE INDEX runs_by_task ON runs(task_id);
        PRAGMA user_version=1;`);
    } else if (version !== 1) {
      throw new ScheduledTaskError(503, "The scheduled task store needs review.");
    }
    const value = work(db);
    db.exec("COMMIT");
    return value;
  } finally { db.close(); } // Closing also rolls back a failed transaction.
}

export function storedTask(db: DatabaseSync, id: string): ScheduledTask | null {
  const row = db.prepare("SELECT payload FROM tasks WHERE id=?").get(id);
  return row ? JSON.parse(String(row.payload)) : null;
}
