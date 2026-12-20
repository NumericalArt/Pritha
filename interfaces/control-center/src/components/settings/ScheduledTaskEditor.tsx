"use client";

import { CalendarClock } from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";
import { calendarSchema, upcomingDates, week, type AgentRef, type Calendar, type ScheduledTask, type TaskDraft } from "@/lib/proactivity/schedule";
import styles from "./ScheduledTasks.module.css";

export function ScheduledTaskEditor({ task, agents, saving, onSave, onCancel }: {
  task: ScheduledTask; agents: AgentRef[]; saving: boolean;
  onSave: (draft: TaskDraft) => void; onCancel: () => void;
}) {
  const [draft, setDraft] = useState(task.draft);
  const [error, setError] = useState("");
  const calendar = draft.calendar;
  const preview = useMemo(() => upcomingDates(calendar, Date.now()), [calendar]);
  const zones = useMemo(() => Array.from(new Set(["UTC", task.draft.calendar.timeZone, ...(Intl.supportedValuesOf?.("timeZone") || [])])), [task]);
  const missing = task.targets.filter(target => !agents.some(agent => agent.id === target.id));
  function changeCalendar(change: Partial<Calendar>) {
    setDraft(current => ({ ...current, calendar: { ...current.calendar, ...change } }));
  }
  function toggleAgent(id: string) {
    setDraft(current => ({ ...current, agentIds: current.agentIds.includes(id) ? current.agentIds.filter(item => item !== id) : [...current.agentIds, id] }));
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!draft.title.trim()) return setError("Enter a task name.");
    if (!draft.agentIds.length || draft.agentIds.length > 64) return setError("Select between 1 and 64 agents.");
    if (!calendar.days.length) return setError("Select at least one day.");
    const parsed = calendarSchema.safeParse(calendar);
    if (!parsed.success) return setError(parsed.error.issues[0]?.message || "Review the calendar.");
    setError("");
    onSave(draft);
  }
  return (
    <form className={styles.panel} onSubmit={submit} aria-labelledby="readiness-task-editor-title">
      <h2 id="readiness-task-editor-title">{task.revision ? "Edit readiness task" : "New readiness task"}</h2>
      <fieldset className={styles.form} disabled={saving}>
        <label className={styles.field}>Task name
          <input value={draft.title} maxLength={100} required onChange={event => setDraft({ ...draft, title: event.target.value })} />
        </label>
        <fieldset className={styles.choices}>
          <legend>Agents to check</legend>
          {agents.length === 0 && <p>No agents are available in this instance.</p>}
          {[...agents, ...missing].map(agent => (
            <label key={agent.id}>
              <input type="checkbox" checked={draft.agentIds.includes(agent.id)} onChange={() => toggleAgent(agent.id)} />
              {agent.name}{missing.some(item => item.id === agent.id) ? " (unavailable)" : ""}
            </label>
          ))}
        </fieldset>
        <div className={styles.calendar}>
          <div className={styles.fields}>
            <fieldset className={styles.days}>
              <legend>Days of the week</legend>
              {week.map(({ day, label }) => <label key={day}>
                <input type="checkbox" checked={calendar.days.includes(day)} onChange={() => changeCalendar({
                  days: calendar.days.includes(day) ? calendar.days.filter(value => value !== day) : [...calendar.days, day],
                })} />
                <span>{label}</span>
              </label>)}
            </fieldset>
            <div className={styles.pair}>
              <label className={styles.field}>Local time<input type="time" required value={calendar.time} onChange={e => changeCalendar({ time: e.target.value })} /></label>
              <label className={styles.field}>Time zone<input list="task-time-zones" required maxLength={100} value={calendar.timeZone} onChange={e => changeCalendar({ timeZone: e.target.value })} /></label>
              <datalist id="task-time-zones">{zones.map(zone => <option value={zone} key={zone} />)}</datalist>
              <label className={styles.field}>Start date (optional)<input type="date" value={calendar.startDate} onChange={e => changeCalendar({ startDate: e.target.value })} /></label>
              <label className={styles.field}>End date (optional)<input type="date" min={calendar.startDate || undefined} value={calendar.endDate} onChange={e => changeCalendar({ endDate: e.target.value })} /></label>
            </div>
          </div>
          <aside className={styles.preview} aria-label="Schedule preview">
            <h3><CalendarClock size={18} aria-hidden="true" /> Schedule preview</h3>
            {preview.length ? <><p>{calendar.timeZone}</p><ol>
              {preview.map(date => <li key={date}><time dateTime={date}>{new Date(date).toLocaleString("en-US", {
                timeZone: calendar.timeZone, weekday: "short", month: "short", day: "numeric", year: "numeric",
                hour: "2-digit", minute: "2-digit", hourCycle: "h23",
              })}</time></li>)}
            </ol></> : <p>No upcoming dates for this calendar.</p>}
            <small>Save the draft, review a manual run, then activate its schedule. Editing an active task pauses it.</small>
          </aside>
        </div>
        {error && <p role="alert" className={styles.error}>{error}</p>}
        <div className={styles.actions}>
          <button className="primary-action-button" type="submit">{saving ? "Saving…" : "Save draft"}</button>
          <button className="outline-button" type="button" onClick={onCancel}>Cancel</button>
        </div>
      </fieldset>
    </form>
  );
}
