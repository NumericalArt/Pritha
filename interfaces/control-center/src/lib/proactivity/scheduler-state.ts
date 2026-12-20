import type { DatabaseSync } from "node:sqlite";
import { ScheduledTaskError, storedTask, withStore } from "./database";
import { upcomingDates, type ScheduledTask, type ScheduleControl, type TaskReport, type TaskSchedule } from "./schedule";

export function schedulerHost() {
  const instance = process.env.PRITHA_INSTANCE_ID;
  // Child tools can inherit the manager's environment. Only its direct server may dispatch.
  return Boolean(instance && process.env.PRITHA_SCHEDULE_HOST === `${instance}:${process.ppid}`);
}

function hasControls(db: DatabaseSync) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='schedule_control'").get());
}

function ensureControls(db: DatabaseSync) {
  // Additive tables keep old manual drafts, reports and the previous release readable.
  db.exec(`CREATE TABLE IF NOT EXISTS schedule_control (
      id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL, version INTEGER NOT NULL);
    INSERT OR IGNORE INTO schedule_control VALUES(1,0,0);
    CREATE TABLE IF NOT EXISTS task_schedules (
      task_id TEXT PRIMARY KEY REFERENCES tasks(id), revision INTEGER NOT NULL, version INTEGER NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('active','paused','complete')), next_due INTEGER);
    CREATE INDEX IF NOT EXISTS schedules_by_due ON task_schedules(state,next_due);`);
}

export function readControl(db?: DatabaseSync): ScheduleControl {
  const row = db && hasControls(db) ? db.prepare("SELECT enabled,version FROM schedule_control WHERE id=1").get() : undefined;
  return { available: schedulerHost(), enabled: Boolean(row?.enabled), version: Number(row?.version ?? 0) };
}

export function scheduleControl() {
  return withStore(false, readControl) ?? readControl();
}

export function taskSchedule(db: DatabaseSync, task: ScheduledTask): TaskSchedule {
  const row = hasControls(db) ? db.prepare("SELECT * FROM task_schedules WHERE task_id=?").get(task.id) : undefined;
  const trial = Boolean(db.prepare(`SELECT 1 FROM runs WHERE task_id=? AND json_extract(payload,'$.revision')=?
    AND COALESCE(json_extract(payload,'$.trigger'),'manual')='manual' LIMIT 1`).get(task.id, task.revision));
  return {
    state: row?.revision === task.revision ? row.state as TaskSchedule["state"] : "draft",
    version: Number(row?.version ?? 0), trial,
    nextDue: row?.revision === task.revision && typeof row.next_due === "number" ? new Date(row.next_due).toISOString() : null,
  };
}

export function disarmEditedSchedule(db: DatabaseSync, task: ScheduledTask) {
  if (hasControls(db)) db.prepare("UPDATE task_schedules SET state='paused',next_due=NULL,revision=?,version=version+1 WHERE task_id=?")
    .run(task.revision, task.id);
}

export type ScheduleChange = { scope: "instance"; enabled: boolean; version: number } |
  { scope: "task"; taskId: string; revision: number; enabled: boolean; version: number };

const conflict = (message: string) => new ScheduledTaskError(409, message);
function nextDue(task: ScheduledTask, after: number) {
  const date = upcomingDates(task.draft.calendar, after)[0];
  return date ? Date.parse(date) : null;
}

function advance(db: DatabaseSync, task: ScheduledTask, after: number) {
  const due = nextDue(task, after);
  db.prepare("UPDATE task_schedules SET state=?,next_due=? WHERE task_id=? AND revision=?")
    .run(due === null ? "complete" : "active", due, task.id, task.revision);
}

export function changeSchedule(change: ScheduleChange, now = Date.now()) {
  if (!schedulerHost()) throw new ScheduledTaskError(503, "Scheduling is available in the managed Control Center.");
  return withStore(true, db => {
    ensureControls(db);
    const control = readControl(db);
    if (change.scope === "instance") {
      if (control.version === change.version + 1 && control.enabled === change.enabled) return control;
      if (control.version !== change.version) throw conflict("Scheduling changed. Refresh and try again.");
      if (control.enabled === change.enabled) return control;
      if (change.enabled) {
        const rows = db.prepare("SELECT t.payload FROM tasks t JOIN task_schedules s ON s.task_id=t.id WHERE s.state='active'").all();
        for (const row of rows) advance(db, JSON.parse(String(row.payload)), now);
      }
      db.prepare("UPDATE schedule_control SET enabled=?,version=version+1 WHERE id=1").run(Number(change.enabled));
      return readControl(db);
    }
    const task = storedTask(db, change.taskId);
    if (!task || task.revision !== change.revision) throw conflict("The task changed. Review the saved version first.");
    const current = taskSchedule(db, task);
    const active = current.state === "active";
    if (current.version === change.version + 1 && active === change.enabled) return current;
    if (current.version !== change.version) throw conflict("This schedule changed. Refresh and try again.");
    if (active === change.enabled) return current;
    if (change.enabled && !control.enabled) throw conflict("Enable automatic scheduling first.");
    if (change.enabled && !current.trial) throw conflict("Run this version once and review its report before activation.");
    const due = change.enabled ? nextDue(task, now) : null;
    if (change.enabled && due === null) throw conflict("The calendar has no future dates.");
    db.prepare(`INSERT INTO task_schedules(task_id,revision,version,state,next_due) VALUES(?,?,?,?,?)
      ON CONFLICT(task_id) DO UPDATE SET revision=excluded.revision,version=excluded.version,state=excluded.state,next_due=excluded.next_due`)
      .run(task.id, task.revision, current.version + 1, change.enabled ? "active" : "paused", due);
    return taskSchedule(db, task);
  });
}

export type DueTask = { task: ScheduledTask; due: number; version: number; controlVersion: number };

export function nextScheduledTask(): DueTask | null {
  return withStore(false, db => {
    const control = readControl(db);
    if (!control.available || !control.enabled) return null;
    const row = db.prepare(`SELECT t.payload,s.next_due,s.version FROM task_schedules s JOIN tasks t ON s.task_id=t.id
      WHERE s.state='active' AND s.next_due IS NOT NULL AND s.revision=json_extract(t.payload,'$.revision')
      ORDER BY s.next_due,s.task_id LIMIT 1`).get();
    return row ? { task: JSON.parse(String(row.payload)), due: Number(row.next_due), version: Number(row.version), controlVersion: control.version } : null;
  });
}

// Commit the report and its next occurrence together. A pause, edit or another
// dispatcher that completed this occurrence invalidates the snapshot.
function currentOccurrence(db: DatabaseSync, job: DueTask) {
  const control = readControl(db);
  if (!control.available || !control.enabled || control.version !== job.controlVersion) return false;
  return Boolean(db.prepare(`SELECT 1 FROM task_schedules s JOIN tasks t ON t.id=s.task_id WHERE s.task_id=?
      AND s.revision=? AND json_extract(t.payload,'$.revision')=s.revision AND s.version=? AND s.state='active' AND s.next_due=?`)
      .get(job.task.id, job.task.revision, job.version, job.due));
}

export function occurrenceAuthorized(job: DueTask) {
  return withStore(false, db => currentOccurrence(db, job)) === true;
}

export function finishOccurrence(job: DueTask, report: TaskReport, after: number) {
  return withStore(true, db => {
    if (!currentOccurrence(db, job)) return false;
    db.prepare("INSERT INTO runs(id,task_id,payload) VALUES(?,?,?) ON CONFLICT(id) DO NOTHING").run(report.id, job.task.id, JSON.stringify(report));
    advance(db, job.task, Math.max(after, job.due));
    return true;
  });
}
