import type { DatabaseSync } from "node:sqlite";
import type { AgentObservation, AgentRef, TaskReport } from "./schedule";

type CheckStatus = AgentObservation["checks"][number]["status"];
const severity = { pass: 0, warn: 1, fail: 2 } as const;
type CheckChange = { label: string; from: CheckStatus; to: CheckStatus; agents: AgentRef[] };

export type ReportChanges = {
  baseline: { id: string; observedAt: string; agentCount: number } | null;
  agentCount: number;
  matched: number;
  compared: number;
  newFailures: AgentRef[];
  recovered: AgentRef[];
  improved: CheckChange[];
  worsened: CheckChange[];
  failedChecks: { label: string; agents: AgentRef[] }[];
  unavailable: AgentRef[];
  added: AgentRef[];
  missing: AgentRef[];
  ambiguous: AgentRef[];
};

export type HistoryReport = TaskReport & { changes: ReportChanges | null };

function indexAgents(rows: AgentObservation[]) {
  const agents = new Map<string, AgentObservation>();
  const duplicates = new Set<string>();
  for (const row of rows) {
    if (agents.has(row.id)) duplicates.add(row.id);
    agents.set(row.id, row);
  }
  return { agents, duplicates };
}

function compareReports(run: TaskReport, previous: TaskReport | null): ReportChanges {
  const current = indexAgents(run.results);
  const prior = indexAgents(previous?.results ?? []);
  const changes: ReportChanges = {
    baseline: previous && { id: previous.id, observedAt: previous.observedAt, agentCount: prior.agents.size },
    agentCount: current.agents.size, matched: 0, compared: 0,
    newFailures: [], recovered: [], improved: [], worsened: [], failedChecks: [],
    unavailable: [], added: [], missing: [], ambiguous: [],
  };
  const transitions = new Map<string, CheckChange>();
  const failures = new Map<string, AgentRef[]>();
  for (const row of current.agents.values()) {
    const ref = { id: row.id, name: row.name };
    const old = prior.agents.get(row.id);
    if (old) changes.matched++;
    else if (previous) changes.added.push(ref);
    if (current.duplicates.has(row.id)) {
      changes.ambiguous.push(ref);
      continue;
    }
    if (row.outcome === "unavailable") changes.unavailable.push(ref);
    if (row.outcome === "failed") {
      for (const check of row.checks.filter(check => check.status === "fail")) {
        const group = failures.get(check.label) ?? [];
        group.push(ref);
        failures.set(check.label, group);
      }
    }
    if (prior.duplicates.has(row.id)) {
      changes.ambiguous.push(ref);
      continue;
    }
    if (!old || old.outcome === "unavailable" || row.outcome === "unavailable") continue;
    changes.compared++;
    if (row.outcome === "failed" && old.outcome !== "failed") changes.newFailures.push(ref);
    if (old.outcome === "failed" && row.outcome !== "failed") changes.recovered.push(ref);
    const oldChecks = new Map(old.checks.map(check => [check.label, check.status]));
    for (const { label, status: to } of row.checks) {
      const from = oldChecks.get(label);
      if (!from || from === to) continue;
      const key = JSON.stringify([label, from, to]);
      const change: CheckChange = transitions.get(key) ?? { label, from, to, agents: [] };
      change.agents.push(ref);
      transitions.set(key, change);
    }
  }
  for (const { id, name } of prior.agents.values()) {
    if (!current.agents.has(id)) changes.missing.push({ id, name });
  }
  for (const change of transitions.values()) {
    const group = severity[change.to] < severity[change.from] ? changes.improved : changes.worsened;
    group.push(change);
  }
  changes.failedChecks = Array.from(failures, ([label, agents]) => ({ label, agents }));
  return changes;
}

export function readReportHistory(db: DatabaseSync, agent: string | null, task: string | null, before: number | null) {
  const rows = db.prepare(`SELECT rowid, payload FROM runs
    WHERE (? IS NULL OR rowid < ?) AND (? IS NULL OR task_id = ?)
      AND (? IS NULL OR EXISTS (SELECT 1 FROM json_each(runs.payload, '$.results')
        WHERE json_extract(value, '$.id') = ?))
    ORDER BY rowid DESC LIMIT 21`).all(before, before, task, task, agent, agent);
  // The baseline can be on another page. Missed dispatches have placeholder
  // results and are never evidence that an agent failed or recovered.
  const baseline = db.prepare(`SELECT payload FROM runs WHERE task_id = ? AND rowid < ?
    AND json_extract(payload, '$.revision') = ? AND json_extract(payload, '$.disposition') IS NULL
    AND json_extract(payload, '$.observedAt') <= ?
    ORDER BY rowid DESC LIMIT 1`);
  function scoped(payload: unknown): TaskReport {
    const run: TaskReport = JSON.parse(String(payload));
    if (agent) run.results = run.results.filter(result => result.id === agent);
    return run;
  }
  const runs: HistoryReport[] = rows.slice(0, 20).map(row => {
    const run = scoped(row.payload);
    if (run.disposition) return { ...run, changes: null };
    const prior = baseline.get(run.taskId, row.rowid, run.revision, run.observedAt);
    return { ...run, changes: compareReports(run, prior ? scoped(prior.payload) : null) };
  });
  return { runs, nextBefore: rows.length > 20 ? Number(rows[19].rowid) : null };
}
