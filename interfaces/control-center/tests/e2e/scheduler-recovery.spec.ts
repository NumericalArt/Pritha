import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { withStore } from "../../src/lib/proactivity/database";
import { dispatchOccurrence } from "../../src/lib/proactivity/dispatch";
import { changeSchedule, finishOccurrence, nextScheduledTask, occurrenceAuthorized, scheduleControl } from "../../src/lib/proactivity/scheduler-state";
import type { ScheduledTask, TaskReport, TaskLibrary } from "../../src/lib/proactivity/schedule";

test("durable calendar recovers once, observes capacity and isolates paused or edited work", async () => {
  const keys = ["PRITHA_STATE_ROOT", "PRITHA_SCHEDULE_HOST"];
  const original = keys.map(key => process.env[key]);
  const privateRoot = mkdtempSync(path.join(os.tmpdir(), "pritha-schedule-clock-"));
  const other = mkdtempSync(path.join(os.tmpdir(), "pritha-schedule-other-"));
  try {
    process.env.PRITHA_STATE_ROOT = privateRoot;
    process.env.PRITHA_SCHEDULE_HOST = `${process.env.PRITHA_INSTANCE_ID}:0`;
    expect(scheduleControl().available).toBe(false);
    expect(() => changeSchedule({ scope: "instance", version: 0, enabled: true })).toThrow(/managed Control Center/);
    process.env.PRITHA_SCHEDULE_HOST = `${process.env.PRITHA_INSTANCE_ID}:${process.ppid}`;
    let now = Date.parse("2026-10-24T11:00:00Z");
    const task: ScheduledTask = { id: randomUUID(), revision: 1, targets: [{ id: "local", name: "Local" }],
      draft: { kind: "readiness_report", title: "Clock test", agentIds: ["local"],
        calendar: { days: [0,1,2,3,4,5,6], time: "02:30", timeZone: "Europe/Berlin", startDate: "", endDate: "" } } };
    const manual: TaskReport = { id: randomUUID(), taskId: task.id, title: task.draft.title, revision: 1,
      calendar: task.draft.calendar, observedAt: new Date(now).toISOString(), results: [] };
    withStore(true, db => db.prepare("INSERT INTO tasks VALUES(?,?)").run(task.id, JSON.stringify(task)));
    expect(scheduleControl().enabled).toBe(false);
    changeSchedule({ scope: "instance", version: 0, enabled: true }, now);
    const activate = { scope: "task" as const, taskId: task.id, revision: 1, version: 0, enabled: true };
    expect(() => changeSchedule(activate, now)).toThrow(/Run this version once/);
    withStore(true, db => db.prepare("INSERT INTO runs VALUES(?,?,?)").run(manual.id, task.id, JSON.stringify(manual)));
    changeSchedule(activate, now);
    const job = nextScheduledTask()!;
    expect(new Date(job.due).toISOString()).toBe("2026-10-25T00:30:00.000Z");
    now = job.due;
    const reports = () => withStore(false, db => db.prepare("SELECT payload FROM runs WHERE id!=? ORDER BY rowid").all(manual.id).map(r => JSON.parse(String(r.payload)) as TaskReport))!;
    let free = false;
    const deps = { now: () => now, authorized: occurrenceAuthorized, acquire: () => free ? { release() {} } : null,
      observe: async (_task: ScheduledTask, id: string) => ({ ...manual, id }), finish: finishOccurrence };
    expect(await dispatchOccurrence(job, deps)).toBeGreaterThan(0);
    expect(reports()).toEqual([]);
    changeSchedule({ ...activate, enabled: false, version: 1 }, now);
    free = true;
    await dispatchOccurrence(job, deps);
    expect(reports()).toEqual([]);
    expect(nextScheduledTask()).toBeNull();
    changeSchedule({ ...activate, version: 2 }, now);
    const second = nextScheduledTask()!;
    expect(new Date(second.due).toISOString()).toBe("2026-10-26T01:30:00.000Z");
    now = second.due;
    await Promise.all([dispatchOccurrence(second, deps), dispatchOccurrence(second, deps)]);
    expect(reports().map(r => r.scheduledFor)).toEqual(["2026-10-26T01:30:00.000Z"]);
    // Reopen the store after a week asleep. Record the expired window and
    // preserve the one occurrence still within its five-minute grace period.
    now = Date.parse("2026-11-02T01:31:00Z");
    await dispatchOccurrence(nextScheduledTask()!, deps);
    expect(reports().at(-1)?.disposition).toBe("missed");
    const valid = nextScheduledTask()!;
    expect(valid.due).toBe(Date.parse("2026-11-02T01:30:00Z"));
    changeSchedule({ scope: "instance", version: 1, enabled: false }, now);
    await dispatchOccurrence(valid, deps);
    expect(reports()).toHaveLength(2);
    changeSchedule({ scope: "instance", version: 2, enabled: true }, now);
    expect(nextScheduledTask()!.due).toBeGreaterThan(now);
    process.env.PRITHA_STATE_ROOT = other;
    expect(scheduleControl().enabled).toBe(false);
    expect(nextScheduledTask()).toBeNull();
  } finally {
    keys.forEach((key, index) => { if (original[index] === undefined) delete process.env[key]; else process.env[key] = original[index]; });
    rmSync(privateRoot, {recursive:true,force:true}); rmSync(other, {recursive:true,force:true});
  }
});

test("an activated calendar runs with the owner's page closed and completes once", async ({ page, request }) => {
  test.setTimeout(110_000);
  const api = "/api/proactivity/tasks";
  const library = async (): Promise<TaskLibrary> => (await request.get(api)).json();
  const prior = (await library()).scheduler;
  expect(prior.available).toBe(true);
  await page.goto("/settings/scheduled-tasks");
  if (!prior.enabled) await page.getByRole("button", { name: "Enable scheduling", exact: true }).click();
  const taskId = randomUUID();
  try {
    const agents = (await (await request.get("/api/agents")).json()).agents as {id: string}[];
    const due = new Date(Math.ceil((Date.now() + 10_000) / 60_000) * 60_000);
    const date = due.toISOString().slice(0, 10);
    const title = "Clock trial " + taskId.slice(0, 8);
    const input = { id: taskId, revision: 0, draft: { kind: "readiness_report", title, agentIds: [agents[0].id],
      calendar: { days: [due.getUTCDay()], time: due.toISOString().slice(11, 16), timeZone: "UTC", startDate: date, endDate: date } } };
    expect((await request.put(api, { data: input })).ok()).toBe(true);
    await page.reload();
    const card = page.getByRole("article").filter({has: page.getByRole("heading", { name: title })});
    await expect(card.getByRole("button", {name:"Activate schedule"})).toBeDisabled();
    await card.getByRole("button", {name:"Run once"}).click();
    await card.getByRole("button", {name:"Activate schedule"}).click();
    await expect(card).toContainText("Next run");
    await page.close();
    const runs = async () => (await library()).runs.filter(r => r.taskId === taskId && r.trigger === "scheduled");
    await expect.poll(async () => (await runs()).length, {timeout:80_000,intervals:[500,1000,2000]}).toBe(1);
    expect((await runs())[0]).toMatchObject({ scheduledFor: due.toISOString(), results: [expect.objectContaining({id: agents[0].id})] });
    expect((await library()).tasks.find(t => t.id === taskId)?.schedule?.state).toBe("complete");
  } finally {
    const control = (await library()).scheduler;
    if (!prior.enabled && control.enabled) expect((await request.patch(api, { data: { scope:"instance", enabled:false, version:control.version } })).ok()).toBe(true);
  }
});
