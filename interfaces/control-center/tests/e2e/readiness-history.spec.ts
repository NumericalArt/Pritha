import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { withStore } from "../../src/lib/proactivity/database";
import { readReportHistory } from "../../src/lib/proactivity/report-history";
import type { AgentObservation, TaskReport, ScheduledTask, TaskLibrary } from "../../src/lib/proactivity/schedule";

const calendar = { days: [1, 2, 3, 4, 5], time: "09:00", timeZone: "Europe/Berlin", startDate: "", endDate: "" };
const agent = (id: string, outcome: AgentObservation["outcome"], checks: AgentObservation["checks"] = []): AgentObservation =>
  ({ id, name: "Fixture " + id, outcome, checks, reason: "Synthetic readiness observation." });
const trial = (taskId: string, results: AgentObservation[]): TaskReport => ({
  id: randomUUID(), taskId, title: "Readiness comparison " + taskId.slice(0, 8), revision: 1,
  calendar, observedAt: "2026-12-18T08:00:00.000Z", results,
});
function insert(db: DatabaseSync, run: TaskReport) {
  db.prepare("INSERT INTO runs (id, task_id, payload) VALUES (?, ?, ?)").run(run.id, run.taskId, JSON.stringify(run));
}

test("weekday history compares all 37 saved agents across pages and displays six improved checks", async ({ page, request }) => {
  expect(process.env.PRITHA_E2E_ISOLATED_STATE).toBe("1");
  const rows = Array.from({ length: 37 }, (_, i) => agent(String(i).padStart(2, "0"), i < 13 ? "failed" : i < 33 ? "warnings" : "passed", [
    { label: i === 12 ? "Child folder" : "Health probe", status: i < 13 ? "fail" : "pass" },
    { label: "Canonical profile", status: i < 6 ? "warn" : "pass" },
  ]));
  const old = trial(randomUUID(), rows);
  const current: TaskReport = { ...old, id: randomUUID(), trigger: "scheduled", scheduledFor: "2026-12-21T08:00:00.000Z",
    observedAt: "2026-12-21T08:00:03.531Z", results: rows.map(row => ({ ...row,
      checks: row.checks.map(c => c.label === "Canonical profile" ? { ...c, status: "pass" } : c),
    })) };
  const saved: ScheduledTask = { id: old.taskId, revision: 1, targets: rows.map(({ id, name }) => ({ id, name })),
    draft: { kind: "readiness_report", title: old.title, agentIds: rows.map(r => r.id), calendar } };
  withStore(true, db => {
    db.prepare("INSERT INTO tasks VALUES (?, ?)").run(old.taskId, JSON.stringify(saved));
    insert(db, old);
    for (let i = 0; i < 20; i++) insert(db, { ...old, id: randomUUID(), disposition: "missed", trigger: "scheduled",
      results: [agent("00", "unavailable")] });
    insert(db, current);
  });
  try {
    const url = "/api/proactivity/tasks?task=" + old.taskId;
    const data: TaskLibrary = await (await request.get(url)).json();
    const [report, missed] = data.runs;
    expect(report.results).toEqual(current.results);
    expect(report.changes).toMatchObject({ baseline: { id: old.id, agentCount: 37 }, agentCount: 37, matched: 37,
      compared: 37, newFailures: [], recovered: [], worsened: [], added: [], missing: [], unavailable: [], ambiguous: [],
      improved: [{ label: "Canonical profile", from: "warn", to: "pass", agents: saved.targets.slice(0, 6) }] });
    expect(missed.changes).toBeNull();
    expect(data.runs).toHaveLength(20);
    const older: TaskLibrary = await (await request.get(url + "&before=" + data.nextBefore)).json();
    expect(older.runs.find(run => run.id === old.id)?.changes).toMatchObject({ baseline: null, agentCount: 37 });
    const filtered: TaskLibrary = await (await request.get(url + "&agent=00")).json();
    expect(filtered.runs[0].changes).toMatchObject({ agentCount: 1, matched: 1, improved: [{ agents: [saved.targets[0]] }] });
    expect(JSON.stringify(filtered.runs[0])).not.toContain("Fixture 01");
    const writes: string[] = [];
    page.on("request", r => { if (r.method() !== "GET") writes.push(new URL(r.url()).pathname); });
    await page.goto("/settings/scheduled-tasks?reportLang=ru#run-history");
    await page.getByLabel("Filter history by task").selectOption(old.taskId);
    const entry = page.locator("#run-history details").first();
    await entry.locator("summary").click();
    const block = entry.getByRole("region", { name: "Что изменилось и что требует решения" });
    await expect(block.locator("dt", { hasText: "Новые отказы" }).locator("+ dd")).toHaveText("0");
    await expect(block.locator("dt", { hasText: "Совпавшие ID" }).locator("+ dd")).toHaveText("37 / 37");
    await expect(block.getByText(/Canonical profile · warn → pass \(6\)/)).toContainText("Fixture 05");
    await expect(block.getByText(/Health probe \(12\)/)).toBeVisible();
    await expect(block.getByText(/Child folder \(1\)/)).toBeVisible();
    await expect(entry.locator("h4")).toHaveCount(37);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(writes).toEqual([]);
    expect(withStore(false, db => db.prepare("SELECT payload FROM runs WHERE id=?").get(current.id)?.payload)).toBe(JSON.stringify(current));
  } finally {
    withStore(true, db => {
      db.prepare("DELETE FROM runs WHERE task_id=?").run(old.taskId);
      db.prepare("DELETE FROM tasks WHERE id=?").run(old.taskId);
    });
  }
});

test("deltas respect task revisions, agent IDs, missing evidence and failed dispatches", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE runs (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, payload TEXT NOT NULL)");
    const old = trial("target", [agent("a", "warnings", [{ label: "Health probe", status: "warn" }]),
      agent("b", "failed"), agent("c", "failed"), agent("d", "unavailable"), agent("gone", "passed")]);
    insert(db, old);
    insert(db, { ...old, taskId: "other", id: randomUUID(), results: [] });
    insert(db, { ...old, revision: 2, id: randomUUID(), results: [] });
    insert(db, { ...old, id: randomUUID(), disposition: "failed", results: [] });
    insert(db, { ...old, id: randomUUID(), observedAt: "2027-01-01T00:00:00.000Z", results: [] });
    insert(db, { ...old, id: randomUUID(), observedAt: "2026-12-21T08:00:00.000Z", results: [
      agent("a", "failed", [{ label: "Health probe", status: "fail" }]), agent("b", "warnings"), agent("c", "unavailable"),
      agent("d", "failed"), agent("extra", "passed"), agent("extra", "failed"),
    ] });
    const changes = readReportHistory(db, null, old.taskId, null).runs[0].changes!;
    expect(changes).toMatchObject({ baseline: { id: old.id }, agentCount: 5, matched: 4, compared: 2,
      newFailures: [{ id: "a" }], recovered: [{ id: "b" }], unavailable: [{ id: "c" }],
      worsened: [{ label: "Health probe", from: "warn", to: "fail", agents: [{ id: "a" }] }],
      added: [{ id: "extra" }], missing: [{ id: "gone" }], ambiguous: [{ id: "extra" }] });
  } finally { db.close(); }
});
