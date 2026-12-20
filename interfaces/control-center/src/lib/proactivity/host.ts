import { nativeExecutionCoordinator } from "../codex-chat/native-turn-coordinator";
import { collectReadinessReport } from "./store";
import { dispatchOccurrence } from "./dispatch";
import { finishOccurrence, nextScheduledTask, occurrenceAuthorized, scheduleControl, schedulerHost, type DueTask } from "./scheduler-state";

const executionKind = "readiness-report-http";
type Host = { timer?: NodeJS.Timeout; running: boolean; changed: boolean; reconciled: boolean };
const globals = globalThis as typeof globalThis & { prithaReadinessScheduler?: Host };
const host: Host = globals.prithaReadinessScheduler ??= { running: false, changed: false, reconciled: false };

function acquire(job: DueTask) {
  const coordinator = nativeExecutionCoordinator();
  const { capacity } = coordinator.admission();
  try {
    const lease = coordinator.claim(["schedule:readiness"], "schedule:" + job.task.id + ":" + job.due, {
      kind: "turn", capacity, detail: { executionKind },
    });
    if (!lease) coordinator.reconcileHttpClaims(executionKind, () => {});
    return lease;
  } catch (error) {
    if ((error as { code?: string }).code === "execution_draining") return null;
    throw error;
  }
}

function arm(delay: number) {
  clearTimeout(host.timer);
  // Recheck the wall clock while waiting for an actual scheduled occurrence.
  host.timer = setTimeout(tick, Math.min(60_000, Math.max(0, delay)));
  host.timer.unref();
}

async function tick() {
  host.running = true;
  host.changed = false;
  let delay: number | null = null;
  try {
    if (!host.reconciled) {
      // These probes perform only local reads. A proven process exit leaves
      // their durable occurrence pending and frees that process's task slot.
      if (scheduleControl().version) nativeExecutionCoordinator().reconcileHttpClaims(executionKind, () => {});
      host.reconciled = true;
    }
    const job = nextScheduledTask();
    if (job) {
      delay = await dispatchOccurrence(job, { now: Date.now, acquire, authorized: occurrenceAuthorized, observe: collectReadinessReport, finish: finishOccurrence });
    }
  } catch {
    // A busy or unavailable private database leaves the durable cursor intact.
    delay = 30_000;
  } finally {
    host.running = false;
    if (host.changed) arm(0);
    else if (delay !== null) arm(delay);
  }
}

export function wakeScheduler() {
  if (!schedulerHost()) return;
  if (host.running) host.changed = true;
  else arm(0);
}
