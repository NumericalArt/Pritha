import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { renameSync, statSync } from "node:fs";
import path from "node:path";
import { upcomingDates, type Calendar, type ScheduledTask, type TaskLibrary } from "../../src/lib/proactivity/schedule";

const endpoint = "/api/proactivity/tasks";
const calendar: Calendar = { days: [0], time: "02:30", timeZone: "America/Los_Angeles", startDate: "", endDate: "" };

test("calendar preview honors clock changes and inclusive date bounds", () => {
  expect(upcomingDates(calendar, Date.parse("2026-03-07T00:00Z"))[0]).toBe("2026-03-15T09:30:00.000Z");
  const repeated = { ...calendar, time: "01:30", endDate: "2026-11-08" };
  expect(upcomingDates(repeated, Date.parse("2026-11-01T04:00Z"))).toEqual(["2026-11-01T08:30:00.000Z", "2026-11-08T09:30:00.000Z"]);
  expect(upcomingDates(repeated, Date.parse("2026-11-01T09:00Z"))).toEqual(["2026-11-08T09:30:00.000Z"]);
  expect(upcomingDates({ ...repeated, startDate: "2026-11-08" }, Date.parse("2026-01-01T00:00Z"))).toEqual(["2026-11-08T09:30:00.000Z"]);
});

test("owner can open Scheduled Tasks when maintenance status is unavailable", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  await page.route("**/api/maintenance", route => route.abort("failed"));
  await page.goto("/settings");
  await expect(page.getByText("Status unavailable.", { exact: true }).filter({ visible: true }).first()).toBeVisible();
  await page.getByRole("link", { name: "Scheduled Tasks", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Scheduled Tasks", exact: true })).toBeVisible();
  expect(pageErrors).toEqual([]);
});

for (const width of [1280, 390]) {
  test(`owner saves a two-agent draft, runs it and opens filtered history at ${width}px`, async ({ page }) => {
    const title = `Readiness check ${width} · ${test.info().project.name}`;
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/settings");
    await page.getByRole("link", { name: "Scheduled Tasks", exact: true }).click();
    await page.getByRole("button", { name: "New task" }).click();
    await page.getByLabel("Task name").fill(title);
    const choices = page.getByRole("group", { name: "Agents to check" }).getByRole("checkbox");
    await choices.nth(0).check();
    await choices.nth(1).check();
    await page.getByLabel("Time zone").fill("UTC");
    await expect(page.getByLabel("Schedule preview").getByRole("listitem")).toHaveCount(3);
    await page.getByRole("form", { name: "New readiness task" }).screenshot({ path: test.info().outputPath("readiness-draft.png") });
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page.getByText("Draft saved.", { exact: true })).toBeVisible();
    await page.reload();
    const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: title }) });
    await card.getByRole("button", { name: "Run once" }).click();
    await expect(page.getByText("Manual report saved.", { exact: true })).toBeVisible();
    const report = page.locator("#run-history details[open]");
    await expect(report.getByRole("heading", { level: 4 })).toHaveCount(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    const library: TaskLibrary = await (await page.request.get(endpoint)).json();
    const task = library.tasks.find(item => item.draft.title === title)!;
    await card.getByRole("button", { name: "Edit" }).click();
    await page.getByLabel("Local time").fill("14:45");
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(card).toContainText("14:45 UTC");
    await expect(page.locator("#run-history details[open]")).toContainText("09:00 UTC");
    const [target] = task.targets;
    await page.goto("/agents");
    const agentCard = page.locator(`article[data-agent-id="${target.id}"]`);
    await agentCard.getByRole("button", { name: `Show details for ${target.name}`, exact: true }).click();
    await agentCard.locator(`a[href*="scheduled-tasks?agent=${target.id}#run-history"]`).click();
    await expect(page).toHaveURL(new RegExp("scheduled-tasks\\?agent=" + target.id));
    const summary = page.locator("#run-history summary").filter({ hasText: title }).first();
    await summary.click();
    await expect(page.locator("#run-history details[open] h4")).toHaveText([target.name]);
  });
}

test("reports are idempotent and preserve their revision and agent membership across edits", async ({ request }) => {
  expect(process.env.PRITHA_E2E_ISOLATED_STATE).toBe("1");
  const agents = (await (await request.get("/api/agents")).json()).agents as { id: string }[];
  const ids = agents.slice(0, 2).map(agent => agent.id);
  expect(ids).toHaveLength(2);
  const input = {
    id: randomUUID(), revision: 0,
    draft: { kind: "readiness_report", title: "Shared check", agentIds: ids, calendar },
  };
  for (const draft of [{ ...input.draft, agentIds: [] }, { ...input.draft, calendar: { ...calendar, time: "24:10" } }, { ...input.draft, kind: "shell" }]) {
    expect((await request.put(endpoint, { data: { ...input, draft } })).status()).toBe(400);
  }
  expect((await request.put(endpoint, { data: { ...input, draft: { ...input.draft, agentIds: ["unknown-agent"] } } })).status()).toBe(409);
  expect((await request.get(endpoint)).ok()).toBe(true);
  expect((await request.put(endpoint, { data: input })).ok()).toBe(true);
  expect((await request.put(endpoint, { data: input })).ok()).toBe(true);
  const run = { taskId: input.id, revision: 1, runId: randomUUID() };
  const copies = await Promise.all([request.post(endpoint, { data: run }), request.post(endpoint, { data: run })]);
  expect(copies.every(item => item.ok())).toBe(true);
  const result = await copies[0].json();
  expect(await copies[1].json()).toEqual(result);
  expect(result.results.map((item: { id: string }) => item.id)).toEqual(ids);
  const edits = await Promise.all(["Revised A", "Revised B"].map(title => request.put(endpoint, {
    data: { ...input, revision: 1, draft: { ...input.draft, agentIds: [ids[0]], title } },
  })));
  expect(edits.map(item => item.status()).sort()).toEqual([200, 409]);
  expect((await request.post(endpoint, { data: { ...run, runId: randomUUID() } })).status()).toBe(409);
  expect(await (await request.post(endpoint, { data: run })).json()).toEqual(result);
  const filtered: TaskLibrary = await (await request.get(endpoint + "?agent=" + ids[1] + "&task=" + input.id)).json();
  expect(filtered.tasks.some((task: ScheduledTask) => task.id === input.id)).toBe(false);
  expect(filtered.runs).toHaveLength(1);
  expect(filtered.runs[0].results.map(item => item.id)).toEqual([ids[1]]);
  expect(filtered.runs[0].title).toBe(input.draft.title);
  expect(filtered.runs[0].calendar).toEqual(calendar);
  expect(statSync(path.join(process.env.PRITHA_STATE_ROOT!, "private/proactivity/tasks.sqlite")).mode & 0o777).toBe(0o600);
});

test("a missing target stays in the report without rerouting its check", async ({ request }) => {
  expect(process.env.PRITHA_E2E_ISOLATED_STATE).toBe("1");
  const state = process.env.PRITHA_STATE_ROOT!;
  const agents = (await (await request.get("/api/agents")).json()).agents as { id: string; identity: { agentId: string } }[];
  const target = agents.find(agent => agent.identity.agentId === "fixture-managed")!;
  const taskId = randomUUID();
  const draft = { kind: "readiness_report", title: "Removed target", agentIds: [target.id], calendar };
  expect((await request.put(endpoint, { data: { id: taskId, revision: 0, draft } })).ok()).toBe(true);
  const contract = path.join(state, "agents/contracts/fixture-managed.md");
  const held = path.join(state, "held-contract-" + randomUUID());
  renameSync(contract, held);
  try {
    const response = await request.post(endpoint, { data: { taskId, runId: randomUUID(), revision: 1 } });
    expect(response.ok()).toBe(true);
    expect((await response.json()).results).toEqual([expect.objectContaining({ id: target.id, outcome: "unavailable", checks: [] })]);
  } finally { renameSync(held, contract); }
});
