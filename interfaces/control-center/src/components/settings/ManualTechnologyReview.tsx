"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowLeft, Play } from "lucide-react";
import type { TechnologyReview } from "@/lib/proactivity/technology-review";
import styles from "./ScheduledTasks.module.css";

const copy = {
  en: {
    back: "Proactivity settings", title: "Technology review", run: "Run review", running: "Checking…", retry: "The review could not be loaded. Run it again.",
    impact: "Affected now", discover: "New opportunities", checked: "Checked", catalog: "Agents in the catalog", outside: "Verified bindings outside the listed notices",
    unknown: "Without a verified model binding", coverage: "Parts of the catalog could not be read.", missing: "The local inventory is unavailable.",
    startImpact: "Compare accepted child model bindings with OpenAI’s published shutdown dates.", startDiscover: "Test a technique for resolving conflicting instructions in Pritha’s knowledge base.",
    unavailable: "The source could not be verified in this run.", empty: "No confirmed direct bindings match the published notices.",
    observed: "Completed broker call recorded", unobserved: "Configured · no confirmed use on this binding", unreadable: "Configured · usage evidence unavailable",
    gateway: "Possible matches through a gateway", gatewayHint: "The listed dates apply to OpenAI. Confirm the lifecycle with each gateway.",
    due: "OpenAI shutdown", candidate: "Replacement to test", decision: "Compare the replacement on an isolated copy before changing a binding.",
    technique: "Date-scoped knowledge revisions", description: "W3C PROV-O records when an instruction took effect, when it was withdrawn and which version it revises.",
    unseen: "No PROV-O reference in the active standards and accepted decisions checked.", documented: "Already referenced in the current standards or decisions.", unknownKnowledge: "Coverage of existing knowledge could not be verified.",
    demo: "Trial on two harbor guides with different check intervals", before: "Before the revision", replacement: "On the date the first version expires", overlap: "Both versions still valid",
    hour: "h", revises: "revises", conflict: "conflict detected", passed: "passed", failed: "needs review", next: "The next trial would use a reviewed pair of Pritha instructions.",
  },
  ru: {
    back: "Настройки проактивности", title: "Технологический обзор", run: "Запустить обзор", running: "Идёт проверка…", retry: "Не удалось получить обзор. Запустите проверку ещё раз.",
    impact: "Затронуты сейчас", discover: "Новые возможности", checked: "Проверено", catalog: "Агентов в каталоге", outside: "Подтверждённые привязки вне опубликованных уведомлений",
    unknown: "Без подтверждённой привязки модели", coverage: "Часть каталога прочитать не удалось.", missing: "Локальный каталог недоступен.",
    startImpact: "Сверка моделей дочерних агентов с датами отключения в документации OpenAI.", startDiscover: "Проверка техники для разрешения противоречий в инструкциях Приты.",
    unavailable: "В этом запуске не удалось проверить источник.", empty: "Подтверждённых прямых привязок к моделям из уведомлений нет.",
    observed: "Брокер зафиксировал успешный вызов", unobserved: "Настроено · использование этой привязки не подтверждено", unreadable: "Настроено · данные о вызовах недоступны",
    gateway: "Возможные совпадения у посредников", gatewayHint: "Дата относится к OpenAI. Срок отключения нужно уточнить у каждого посредника.",
    due: "Отключение у OpenAI", candidate: "Замена для проверки", decision: "Сравните замену на изолированной копии перед сменой рабочей модели.",
    technique: "Выбор действующей редакции инструкции", description: "W3C PROV-O позволяет связать редакции и указать, когда каждая вступила в силу и когда была отозвана.",
    unseen: "В проверенных действующих стандартах и принятых решениях Приты ссылок на PROV-O пока нет.", documented: "Техника уже упоминается в действующих стандартах или решениях.", unknownKnowledge: "Охват существующих знаний подтвердить не удалось.",
    demo: "Проба на двух портовых инструкциях с разным интервалом проверки", before: "До появления второй редакции", replacement: "В день отзыва первой редакции", overlap: "Обе редакции ещё действуют",
    hour: "ч", revises: "редакция", conflict: "обнаружен конфликт", passed: "пройдено", failed: "требует проверки", next: "Следующий эксперимент — применить проверку к двум согласованным редакциям инструкции Приты.",
  },
} as const;

export function ManualTechnologyReview({ language }: { language: "en" | "ru" }) {
  const t = copy[language];
  const [report, setReport] = useState<TechnologyReview | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function run() {
    setBusy(true); setFailed(false);
    try {
      const res = await fetch("/api/proactivity/technology-review", { method: "POST", cache: "no-store" });
      if (!res.ok) throw new Error();
      setReport(await res.json());
    } catch { setFailed(true); } finally { setBusy(false); }
  }
  const impact = report?.impact;
  const dates = [...new Set(impact?.affected.map(item => item.notice.date))];
  const day = (date: string) => new Date(date + "T00:00:00Z").toLocaleDateString(language, { dateStyle: "long", timeZone: "UTC" });
  return <main className={styles.page} lang={language}>
    <div className={styles.heading}>
      <Link href="/settings#proactivity" className={styles.back}><ArrowLeft size={16} aria-hidden="true" /> {t.back}</Link>
      <Link href={"?reportLang=" + (language === "en" ? "ru" : "en")} hrefLang={language === "en" ? "ru" : "en"}>{language === "en" ? "Русский" : "English"}</Link>
    </div>
    <header className={styles.heading}><h1>{t.title}</h1>
      <button className="outline-button" type="button" onClick={run} disabled={busy}><Play size={16} aria-hidden="true" />{busy ? t.running : t.run}</button>
    </header>
    {failed && <p role="alert" className={styles.error}>{t.retry}</p>}
    {report && <p role="status">{t.checked} <time dateTime={report.checkedAt}>{new Date(report.checkedAt).toLocaleString(language)}</time></p>}
    <section className={styles.panel} aria-labelledby="impact-title" aria-busy={busy}>
      <h2 id="impact-title">{t.impact}</h2>
      {!report ? <p>{t.startImpact}</p> : <>
        <a href={report.sources.openai.url}>OpenAI · API deprecations</a>
        {!report.sources.openai.verified && <p className={styles.error}>{t.unavailable}</p>}
        {report.inventory ? <>
          <p>{t.catalog} · {report.inventory.total}</p>
          {report.inventory.incomplete && <p>{t.coverage}</p>}
        </> : <p>{t.missing}</p>}
        {impact && <>
          {dates.map(date => {
            const agents = impact.affected.filter(item => item.notice.date === date);
            return <div key={date}><h3>{t.due} · <time dateTime={date}>{day(date)}</time> ({agents.length})</h3>
              <ul>{agents.map(item => <li key={item.id}>
                <Link href={"/agents/" + encodeURIComponent(item.id)}>{item.name}</Link> · <code>{item.model}</code> · {item.use === "observed" ? t.observed : item.use === "unavailable" ? t.unreadable : t.unobserved}
                {item.notice.replacement && <> · {t.candidate} <code>{item.notice.replacement}</code></>}
              </li>)}</ul>
            </div>;
          })}
          <p>{dates.length ? t.decision : t.empty}</p>
          {impact.gateway.length > 0 && <div><h3>{t.gateway} ({impact.gateway.length})</h3><p>{t.gatewayHint}</p>
            <ul>{impact.gateway.map(item => <li key={item.id}>{item.name} · {item.provider} · <code>{item.model}</code> · <time dateTime={item.notice.date}>{day(item.notice.date)}</time></li>)}</ul>
          </div>}
          <p>{t.outside} · {impact.outside}</p>
        </>}
        {report.inventory && report.inventory.unverified.length > 0 && <details><summary>{t.unknown} ({report.inventory.unverified.length})</summary>
          <ul>{report.inventory.unverified.map(agent => <li key={agent.id}>{agent.name}</li>)}</ul></details>}
      </>}
    </section>
    <section className={styles.panel} aria-labelledby="discovery-title" aria-busy={busy}>
      <h2 id="discovery-title">{t.discover}</h2>
      {!report ? <p>{t.startDiscover}</p> : <>
        <a href={report.sources.prov.url}>W3C · PROV-O</a>
        {report.opportunity ? <><h3>{t.technique}</h3><p>{t.description}</p>
          <p>{report.provenanceKnowledge === "unseen" ? t.unseen : report.provenanceKnowledge === "documented" ? t.documented : t.unknownKnowledge}</p><strong>{t.demo}</strong>
          <ul>{report.opportunity.map(row => <li key={row.example}>
            {row.example === "before" ? t.before : row.example === "replacement" ? t.replacement : t.overlap} · {day(row.date)} · {row.instructions.map(v =>
              `${v.id} (${v.intervalHours} ${t.hour}${v.wasRevisionOf ? ", " + t.revises + " " + v.wasRevisionOf : ""})`).join(", ")}{row.conflict && <> · {t.conflict}</>} · {row.passed ? t.passed : t.failed}
          </li>)}</ul><p>{t.next}</p>
        </> : <p className={styles.error}>{t.unavailable}</p>}
      </>}
    </section>
  </main>;
}
