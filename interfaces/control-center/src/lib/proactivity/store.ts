import type { DatabaseSync } from "node:sqlite";
import { buildManualCheckResult, readManualAuditEvidence, resolveManualAuditTargets } from "../control-center/server";
import type { AgentObservation, TaskReport, ScheduledTask, TaskDraft, TaskLibrary } from "./schedule";
import { ScheduledTaskError, storedTask, withStore } from "./database";
import { disarmEditedSchedule, readControl, taskSchedule } from "./scheduler-state";
export { ScheduledTaskError } from "./database";

export function listScheduledTasks(agent: string | null, task: string | null, before: number | null): TaskLibrary {
  return withStore(false, db => {
    const tasks: ScheduledTask[] = db.prepare("SELECT payload FROM tasks ORDER BY rowid DESC").all()
      .map(row => {
        const task: ScheduledTask = JSON.parse(String(row.payload));
        return { ...task, schedule: taskSchedule(db, task) };
      });
    const rows = db.prepare(`SELECT rowid, payload FROM runs
      WHERE (? IS NULL OR rowid < ?) AND (? IS NULL OR task_id = ?)
        AND (? IS NULL OR EXISTS (SELECT 1 FROM json_each(runs.payload, '$.results')
          WHERE json_extract(value, '$.id') = ?))
      ORDER BY rowid DESC LIMIT 21`).all(before, before, task, task, agent, agent);
    const runs: TaskReport[] = rows.slice(0, 20).map(row => JSON.parse(String(row.payload)));
    return {
      scheduler: readControl(db),
      tasks: agent ? tasks.filter(item => item.targets.some(target => target.id === agent)) : tasks,
      runs: agent ? runs.map(run => ({ ...run, results: run.results.filter(result => result.id === agent) })) : runs,
      nextBefore: rows.length > 20 ? Number(rows[19].rowid) : null,
    };
  }) ?? { tasks: [], runs: [], nextBefore: null, scheduler: readControl() };
}

const changedDraft = () => new ScheduledTaskError(409, "This draft changed. Reopen the saved version before trying again.");

export function saveScheduledTask(id: string, revision: number, draft: TaskDraft) {
  const available = resolveManualAuditTargets(draft.agentIds);
  return withStore(true, db => {
    const current = storedTask(db, id);
    if (current?.revision === revision + 1 && JSON.stringify(current.draft) === JSON.stringify(draft)) return current;
    if ((current?.revision ?? 0) !== revision) throw changedDraft();
    const targets = draft.agentIds.map(agentId => {
      const agent = available.find(item => item.id === agentId);
      if (!agent) throw new ScheduledTaskError(409, "Review the selected agents. An agent is unavailable in this instance.");
      return agent;
    });
    const task: ScheduledTask = { id, revision: revision + 1, draft, targets };
    db.prepare("INSERT INTO tasks(id,payload) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload").run(id, JSON.stringify(task));
    disarmEditedSchedule(db, task);
    return task;
  });
}

export type RunRequest = { taskId: string; revision: number; runId: string };

function runState(db: DatabaseSync, input: RunRequest) {
  const row = db.prepare("SELECT payload FROM runs WHERE id=?").get(input.runId);
  if (row) {
    const run: TaskReport = JSON.parse(String(row.payload));
    if (run.taskId !== input.taskId || run.revision !== input.revision) {
      throw new ScheduledTaskError(409, "This run identifier belongs to another request.");
    }
    return { run };
  }
  const task = storedTask(db, input.taskId);
  if (!task) throw new ScheduledTaskError(404, "The saved task could not be found.");
  if (task.revision !== input.revision) throw changedDraft();
  return { task };
}

function observe(task: ScheduledTask, status: Awaited<ReturnType<typeof readManualAuditEvidence>>): AgentObservation[] {
  return task.targets.map(target => {
    const agent = status.agents.get(target.id);
    if (!agent) {
      const reason = status.agents.has(target.id) ? "Pritha could not read this agent's readiness evidence." : "The agent's identity could not be confirmed in this instance.";
      return { ...target, outcome: "unavailable", reason, checks: [] };
    }
    const result = buildManualCheckResult(status, agent, status.generatedAt);
    // Store check names and outcomes. Detailed operator diagnostics can contain local paths and endpoints.
    const checks = result.checks.map(({ label, status }) => ({ label, status }));
    const health = { failed: "Health probe failed", ok: "Health probe passed", unknown: "Health is unknown", not_checked: "Health has not been checked" };
    const identityIssues = {
      port_conflict: "Multiple agents declare this port. Service identity cannot be confirmed.",
      identity_mismatch: "The health endpoint responded with a different agent identity.",
    };
    const reasons = [agent.health.issue ? identityIssues[agent.health.issue] : health[agent.health.status] + "."];
    if (agent.projectStage === "contract_draft") reasons.unshift("Contract draft. Project creation is pending.");
    else if (agent.projectStage === "scaffold") reasons.unshift("Scaffold. Product implementation or installation is pending.");
    if (agent.operations.autostart === "disabled") reasons.push("Autostart is disabled.");
    else if (agent.operations.autostart === "optional") reasons.push("Autostart is optional.");
    if (agent.operations.serviceMode === "screen") reasons.push("Runtime uses a screen session.");
    if (agent.folder.status === "missing" && agent.projectStage !== "contract_draft") reasons.unshift("Agent folder is missing.");
    const issues = checks.filter(check => check.status !== "pass" && check.label !== "Health probe" && check.label !== "Child folder");
    if (issues.length) reasons.push(`Review ${issues.map(check => check.label).join(", ")}.`);
    const reason = reasons.join(" ");
    return { id: agent.id, name: agent.name, outcome: result.status, reason, checks };
  });
}

export async function collectReadinessReport(task: ScheduledTask, id: string): Promise<TaskReport> {
  const status = await readManualAuditEvidence(task.draft.agentIds);
  return { id, taskId: task.id, revision: task.revision, title: task.draft.title,
    observedAt: status.generatedAt, calendar: task.draft.calendar, results: observe(task, status) };
}

export async function runScheduledTaskOnce(input: RunRequest) {
  const state = withStore(false, db => runState(db, input));
  if (!state) throw new ScheduledTaskError(404, "The saved task could not be found.");
  if (state.run) return state.run;
  const report = await collectReadinessReport(state.task, input.runId);
  // The audit rows are part of the report. One commit records every target, including missing targets.
  return withStore(true, db => {
    const current = runState(db, input);
    if (current.run) return current.run;
    db.prepare("INSERT INTO runs(id,task_id,payload) VALUES(?,?,?)").run(report.id, current.task.id, JSON.stringify(report));
    return report;
  });
}
