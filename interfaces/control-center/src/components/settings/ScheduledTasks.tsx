"use client";

import { ArrowLeft, ChevronDown, Clock3, Play, Plus } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useControlCenterStatus } from "@/components/shell/ControlCenterStatusProvider";
import { describeCalendar, type TaskReport, type ScheduledTask, type TaskDraft, type TaskLibrary } from "@/lib/proactivity/schedule";
import type { HistoryReport } from "@/lib/proactivity/report-history";
import { ReadinessChanges } from "./ReadinessChanges";
import { ScheduledTaskEditor } from "./ScheduledTaskEditor";
import styles from "./ScheduledTasks.module.css";

const endpoint = "/api/proactivity/tasks";
class RequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) throw new RequestError(response.status, body?.error || "Could not read the response. Try again.");
  return body;
}

function RunHistory({ run, expanded, language }: { run: HistoryReport; expanded: boolean; language: "en" | "ru" }) {
  const attention = run.results.filter(result => result.outcome !== "passed").length;
  return <details className={styles.report} open={expanded || undefined}>
    <summary>
      <ChevronDown size={16} aria-hidden="true" />
      <span><strong>{run.title}</strong><small>{run.trigger === "scheduled" ? "Scheduled run" : "Manual run"} · Revision {run.revision} · <time dateTime={run.observedAt}>{new Date(run.observedAt).toLocaleString()}</time></small></span>
      <span className={styles.outcome} data-tone={attention ? "warn" : "pass"}>{run.disposition === "missed" ? "Missed" : run.disposition === "failed" ? "Failed" : attention === 1 ? "1 needs attention" : attention ? `${attention} need attention` : "Passed"}</span>
    </summary>
    <p>{describeCalendar(run.calendar)}</p>
    {run.scheduledFor && <p>Scheduled for <time dateTime={run.scheduledFor}>{new Date(run.scheduledFor).toLocaleString("en-GB", { timeZone: run.calendar.timeZone })}</time> {run.calendar.timeZone}</p>}
    {run.note && <p>{run.note}</p>}
    <ReadinessChanges run={run} language={language} />
    <div className={styles.observations}>{run.results.map(result => (
      <section key={result.id}>
        <div className={styles.heading}><h4>{result.name}</h4><span className={styles.outcome} data-tone={result.outcome}>{result.outcome}</span></div>
        <p>{result.reason}</p>
        {result.checks.length > 0 && <ul className={styles.checks}>{result.checks.map((check, index) =>
          <li key={index}><span>{check.label}</span><span className={styles.outcome} data-tone={check.status}>{check.status}</span></li>)}</ul>}
      </section>
    ))}</div>
  </details>;
}

export function ScheduledTasks({ agent, reportLanguage }: { agent: string; reportLanguage?: "en" | "ru" }) {
  const { status } = useControlCenterStatus();
  const agents = status.childAgents.filter(item => item.identityStatus !== "conflict");
  const [historyTask, setHistoryTask] = useState("");
  const [before, setBefore] = useState<number | null>(null);
  const [version, setVersion] = useState(0);
  const [loaded, setLoaded] = useState<{ query: string; data: TaskLibrary } | null>(null);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editor, setEditor] = useState<ScheduledTask | null>(null);
  const [busy, setBusy] = useState("");
  const [lastRun, setLastRun] = useState("");
  const pendingRuns = useRef(new Map<string, string>());
  const params = new URLSearchParams();
  if (agent) params.set("agent", agent);
  if (historyTask) params.set("task", historyTask);
  if (before) params.set("before", String(before));
  const query = endpoint + "?" + params.toString();
  const library = loaded?.query === query ? loaded.data : null;
  useEffect(() => {
    if (!library?.scheduler.enabled) return;
    const dates = library.tasks.flatMap(task => task.schedule?.nextDue ? [Date.parse(task.schedule.nextDue)] : []);
    if (!dates.length) return;
    const timer = window.setTimeout(() => setVersion(v => v + 1), Math.min(3_600_000, Math.max(5_000, Math.min(...dates) - Date.now() + 2_000)));
    return () => window.clearTimeout(timer);
  }, [library]);
  useEffect(() => {
    const controller = new AbortController();
    setLoadError("");
    request<TaskLibrary>(query, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setLoaded({ query, data });
    }).catch(() => { if (!controller.signal.aborted) setLoadError("Saved tasks and history could not be loaded."); });
    return () => controller.abort();
  }, [query, version]);

  function edit(task?: ScheduledTask) {
    setError(""); setNotice("");
    setEditor(task || {
      id: crypto.randomUUID(), revision: 0, targets: [],
      draft: { kind: "readiness_report", title: "Weekday readiness check", agentIds: agents.some(item => item.id === agent) ? [agent] : [],
        calendar: { days: [1, 2, 3, 4, 5], time: "09:00", timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, startDate: "", endDate: "" } },
    });
  }

  function failed(cause: unknown) {
    setError(cause instanceof RequestError ? cause.message : "The request could not be confirmed. Retry to check its result.");
    if (cause instanceof RequestError && cause.status === 409) setVersion(v => v + 1);
  }
  async function save(draft: TaskDraft) {
    if (!editor || busy) return;
    setBusy("save"); setError(""); setNotice("");
    try {
      await request<ScheduledTask>(endpoint, { method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: editor.id, revision: editor.revision, draft }) });
      setEditor(null); setNotice("Draft saved."); setHistoryTask(""); setBefore(null); setVersion(v => v + 1);
    } catch (cause) { failed(cause); } finally { setBusy(""); }
  }
  async function runOnce(task: ScheduledTask) {
    if (busy) return;
    const key = task.id + "/" + task.revision;
    const runId = pendingRuns.current.get(key) || crypto.randomUUID();
    pendingRuns.current.set(key, runId);
    setBusy(task.id); setError(""); setNotice("");
    try {
      const report = await request<TaskReport>(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ taskId: task.id, revision: task.revision, runId }) });
      pendingRuns.current.delete(key);
      setLastRun(report.id); setBefore(null); setHistoryTask(task.id); setVersion(v => v + 1);
      setNotice("Manual report saved.");
    } catch (cause) { failed(cause); } finally { setBusy(""); }
  }
  async function toggleSchedule(task?: ScheduledTask) {
    if (!library || busy) return;
    const active = task ? task.schedule?.state === "active" : library.scheduler.enabled;
    const change = task ? { scope: "task", taskId: task.id, revision: task.revision, version: task.schedule?.version ?? 0 }
      : { scope: "instance", version: library.scheduler.version };
    setBusy("schedule"); setError(""); setNotice("");
    try {
      await request(endpoint, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...change, enabled: !active }) });
      setVersion(v => v + 1);
      const message = task ? "Task schedule" : "Automatic scheduling";
      setNotice(message + (active ? " paused." : " enabled."));
    } catch (cause) { failed(cause); } finally { setBusy(""); }
  }
  const agentName = agents.find(item => item.id === agent)?.name || library?.runs[0]?.results[0]?.name || agent;
  return <div className={styles.page}>
    <Link href="/settings" className={styles.back}><ArrowLeft size={15} /> Settings</Link>
    <header className={styles.header}>
      <div><h1>Scheduled Tasks</h1><p>Pritha checks the selected agents and keeps their reports here.</p></div>
      <div className={styles.actions}>
        {library && <span className={styles.mode}><Clock3 size={15} />{library.scheduler.enabled && library.scheduler.available ? "Scheduling on" : "Manual only"}</span>}
        {library?.scheduler.available && <button className="outline-button small" type="button" disabled={Boolean(busy) || Boolean(editor)} onClick={() => toggleSchedule()}>{library.scheduler.enabled ? "Pause all schedules" : "Enable scheduling"}</button>}
      </div>
    </header>
    {agent && <div className={styles.filter}><strong>{agentName}</strong><Link href="/settings/scheduled-tasks">Show all agents</Link></div>}
    {loadError && <p role="alert" className={styles.error}>{loadError} <button type="button" onClick={() => setVersion(v => v + 1)}>Retry</button></p>}
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {notice && <p role="status" className={styles.notice}>{notice}</p>}
    {editor && <ScheduledTaskEditor key={editor.id + "/" + editor.revision} task={editor} agents={agents}
      saving={Boolean(busy)} onSave={save} onCancel={() => { setEditor(null); setError(""); }} />}
    <section className={styles.panel}>
      <div className={styles.heading}><h2>Saved tasks</h2>
        {!editor && <button className="outline-button small" disabled={Boolean(busy) || !library} type="button" onClick={() => edit()}><Plus size={16} /> New task</button>}
      </div>
      {!library && !loadError && <p>Loading saved tasks…</p>}
      {library && library.tasks.length === 0 && <p>No saved tasks{agent ? " for this agent" : ""}.</p>}
      {library?.tasks.map(task => <article key={task.id} className={styles.task}>
        <div><h3>{task.draft.title}</h3>
          <p>{task.targets.map(item => item.name).join(", ")}</p>
          <small>{describeCalendar(task.draft.calendar)}</small>
          {task.schedule?.state === "active" && <p>{library.scheduler.enabled && task.schedule.nextDue
            ? <>Next run · <time dateTime={task.schedule.nextDue}>{new Date(task.schedule.nextDue).toLocaleString("en-GB", { timeZone: task.draft.calendar.timeZone })}</time> {task.draft.calendar.timeZone}</>
            : "Paused with all schedules"}</p>}
          {task.schedule?.state === "paused" && <p>Schedule paused.</p>}
          {task.schedule?.state === "complete" && <p>Schedule complete.</p>}
          {library.scheduler.enabled && !task.schedule?.trial && <p>Run this draft once before activating its schedule.</p>}
        </div>
        <div className={styles.actions}>
          <button className="outline-button small" disabled={Boolean(busy) || Boolean(editor)} type="button" onClick={() => edit(task)}>Edit</button>
          <button className="outline-button small" disabled={Boolean(busy) || Boolean(editor)} type="button" onClick={() => runOnce(task)}><Play size={14} />{busy === task.id ? "Checking…" : "Run once"}</button>
          {library.scheduler.available && (library.scheduler.enabled || task.schedule?.state === "active") && <button className="outline-button small" type="button"
            disabled={Boolean(busy) || Boolean(editor) || !task.schedule?.trial || task.schedule.state === "complete"} onClick={() => toggleSchedule(task)}>
            {task.schedule?.state === "active" ? "Pause schedule" : "Activate schedule"}
          </button>}
        </div>
      </article>)}
    </section>
    <section id="run-history" className={styles.panel}>
      <div className={styles.heading}><h2>Run history</h2>
        <select aria-label="Filter history by task" value={historyTask} onChange={e => { setHistoryTask(e.target.value); setBefore(null); }}>
          <option value="">All tasks</option>{(library || loaded?.data)?.tasks.map(task => <option key={task.id} value={task.id}>{task.draft.title}</option>)}
        </select>
      </div>
      {library?.runs.length === 0 && <p>No reports{agent ? " for this agent" : ""}.</p>}
      {library?.runs.map(run => <RunHistory key={run.id} run={run} expanded={run.id === lastRun}
        language={reportLanguage ?? (/^ru(?:-|$)/i.test(navigator.language) ? "ru" : "en")} />)}
      <div className={styles.actions}>
        {before && <button className="outline-button small" type="button" onClick={() => setBefore(null)}>Latest reports</button>}
        {library?.nextBefore && <button className="outline-button small" type="button" onClick={() => setBefore(library.nextBefore)}>Older reports</button>}
      </div>
    </section>
  </div>;
}
