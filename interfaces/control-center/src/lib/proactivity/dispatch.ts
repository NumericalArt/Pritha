import type { DueTask } from "./scheduler-state";
import type { TaskReport, ScheduledTask } from "./schedule";

// Time spent asleep or waiting for admission counts against the same deadline.
const grace = 5 * 60_000;
const retry = 5_000;
type Dispatch = {
  now: () => number;
  acquire: (job: DueTask) => { release(): void } | null;
  authorized: (job: DueTask) => boolean;
  observe: (task: ScheduledTask, id: string) => Promise<TaskReport>;
  finish: (job: DueTask, report: TaskReport, after: number) => unknown;
};

export async function dispatchOccurrence(job: DueTask, dependencies: Dispatch): Promise<number> {
  const { task, due } = job;
  const { now, acquire, observe, finish } = dependencies;
  const scheduledFor = new Date(due).toISOString();
  const id = "scheduled/" + task.id + "/" + scheduledFor;
  const remaining = () => due + grace - now();
  function record(disposition: "missed" | "failed", note: string) {
    const time = now();
    const report: TaskReport = {
      id, taskId: task.id, title: task.draft.title, revision: task.revision, calendar: task.draft.calendar,
      observedAt: new Date(time).toISOString(), trigger: "scheduled", scheduledFor, disposition, note,
      results: task.targets.map(target => ({ ...target, outcome: "unavailable", reason: note, checks: [] })),
    };
    // Collapse expired dates after a long sleep, but keep a newer occurrence
    // inside its grace period eligible for execution.
    finish(job, report, disposition === "missed" ? time - grace : time);
    return 0;
  }
  if (now() < due) return due - now();
  const missed = () => record("missed", "The five-minute dispatch window expired. Older missed dates are skipped.");
  if (remaining() <= 0) return missed();
  const lease = acquire(job);
  if (!lease) return Math.max(1, Math.min(retry, remaining()));
  try {
    if (!dependencies.authorized(job)) return 0;
    let report: TaskReport;
    try { report = await observe(task, id); }
    catch { return record("failed", "Pritha could not complete the readiness check."); }
    if (remaining() <= 0) return missed();
    finish(job, { ...report, trigger: "scheduled", scheduledFor }, now());
    return 0;
  } finally { lease.release(); }
}
