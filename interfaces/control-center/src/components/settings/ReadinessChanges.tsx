import type { HistoryReport } from "@/lib/proactivity/report-history";
import type { AgentRef } from "@/lib/proactivity/schedule";
import styles from "./ScheduledTasks.module.css";

const copy = {
  en: {
    title: "What changed and what needs a decision", first: "First completed report for this revision.",
    baseline: "Compared with", count: "Agents in report", matched: "Matching agent IDs",
    newFailures: "New failures", recovered: "No longer failing", improved: "Improved checks", worsened: "Worsened checks",
    compared: "Agents with comparable outcomes", review: "Needs a decision", unavailable: "Readiness unavailable",
    missing: "Missing from this report", added: "New to this report", ambiguous: "Duplicate IDs to review",
    health: "Confirm which services should be running.", folder: "Confirm whether the project folder is due.",
    unknown: "The comparison is unavailable.",
    skipped: "The scheduler did not complete this observation. Agent changes could not be measured.",
  },
  ru: {
    title: "Что изменилось и что требует решения", first: "Первый завершённый отчёт этой ревизии.",
    baseline: "Сравнение с отчётом от", count: "Агентов в отчёте", matched: "Совпавшие ID агентов",
    newFailures: "Новые отказы", recovered: "Вышли из статуса failed", improved: "Улучшившиеся проверки", worsened: "Ухудшившиеся проверки",
    compared: "Агенты с сопоставимыми результатами", review: "Требуют решения", unavailable: "Готовность неизвестна",
    missing: "Отсутствуют в этом отчёте", added: "Добавились в этом отчёте", ambiguous: "Повторяющиеся ID для сверки",
    health: "Сверьте, какие сервисы должны работать.", folder: "Уточните, должна ли папка проекта уже существовать.",
    unknown: "Данные для сравнения недоступны.",
    skipped: "Планировщик не завершил наблюдение. Изменения готовности агентов неизвестны.",
  },
};

const names = (group: AgentRef[]) => group.map(agent => agent.name).join(", ");

export function ReadinessChanges({ run, language }: { run: HistoryReport; language: "en" | "ru" }) {
  const labels = copy[language];
  const changes = run.changes;
  const hints: Record<string, string> = { "Health probe": labels.health, "Child folder": labels.folder };
  const decisions: { label: string; agents: AgentRef[]; hint?: string }[] = changes ? [
    ...changes.failedChecks.map(group => ({ ...group, hint: hints[group.label] })),
    { label: labels.unavailable, agents: changes.unavailable }, { label: labels.missing, agents: changes.missing },
    { label: labels.ambiguous, agents: changes.ambiguous },
  ].filter(group => group.agents.length) : [];
  return <section className={styles.changes} lang={language} aria-label={labels.title}>
    <h3>{labels.title}</h3>
    {!changes ? <p>{run.disposition ? labels.skipped : labels.unknown}</p> : <>
      <p>{changes.baseline ? <>{labels.baseline}{" "}<time dateTime={changes.baseline.observedAt}>{new Date(changes.baseline.observedAt).toLocaleString(language, {
        timeZone: run.calendar.timeZone, dateStyle: "medium", timeStyle: "short",
      })}</time> ({run.calendar.timeZone}).</> : labels.first}</p>
      <dl className={styles.changeCounts}>
        <div><dt>{labels.count}</dt><dd>{changes.agentCount}</dd></div>
        {changes.baseline && <>
          <div><dt>{labels.matched}</dt><dd>{changes.matched} / {changes.baseline.agentCount}</dd></div>
          {changes.compared !== changes.matched && <div><dt>{labels.compared}</dt><dd>{changes.compared}</dd></div>}
          {changes.compared > 0 && <div><dt>{labels.newFailures}</dt><dd>{changes.newFailures.length}</dd></div>}
        </>}
      </dl>
      {[{ label: labels.newFailures, agents: changes.newFailures }, { label: labels.recovered, agents: changes.recovered }, { label: labels.added, agents: changes.added }].map(({ label, agents }) =>
        agents.length > 0 && <p key={label}><strong>{label} ({agents.length})</strong> — {names(agents)}</p>)}
      {[{ title: labels.improved, groups: changes.improved }, { title: labels.worsened, groups: changes.worsened }].map(({ title, groups }) =>
        groups.length > 0 && <div key={title}><strong>{title}</strong><ul>{groups.map(change =>
          <li key={JSON.stringify([change.label, change.from, change.to])}>{change.label} · {change.from} → {change.to} ({change.agents.length}) — {names(change.agents)}</li>)}</ul></div>)}
      {decisions.length > 0 && <div><strong>{labels.review}</strong><ul>{decisions.map(group =>
        <li key={group.label}>{group.label} ({group.agents.length}) — {names(group.agents)}. {group.hint}</li>)}</ul></div>}
    </>}
  </section>;
}
