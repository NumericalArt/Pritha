import { expect, test } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ControlCenterOverview, ControlCenterStatus } from "../../src/lib/control-center/types";
import { expandAgent } from "./agent-fixture";

test("the directory lists each agent once and fetches only the opened card", async ({ page, request }) => {
  const detailReads: string[] = [];
  const commands: string[] = [];
  page.on("request", req => {
    const url = new URL(req.url());
    if (url.searchParams.get("view") === "card") detailReads.push(decodeURIComponent(url.pathname.split("/").pop()!));
    if (url.pathname.includes("/actions/")) commands.push(req.method());
  });
  const full: ControlCenterStatus = await (await request.get("/api/status")).json();
  const overview: ControlCenterOverview = await (await request.get("/api/status?view=overview")).json();
  const ids = overview.childAgents.map(agent => agent.id).sort();
  expect(ids).toEqual(full.childAgents.map(agent => agent.id).sort());
  expect(new Set(ids).size).toBe(ids.length);
  expect(overview).not.toHaveProperty("allRegistryAgents");
  expect(overview).not.toHaveProperty("root");
  for (const agent of overview.childAgents) {
    for (const field of ["credentials", "lifecycle", "control", "operations", "resultReadiness", "url"]) expect(agent).not.toHaveProperty(field);
  }
  await page.goto("/agents");
  await expect(page.locator("article.directory-card")).toHaveCount(ids.length);
  expect((await page.locator("article.directory-card").first().boundingBox())!.height).toBeLessThan(140);
  await expect(page.locator("button.agent-action")).toHaveCount(0);
  expect(detailReads).toEqual([]);
  const [first, second] = overview.childAgents;
  await expandAgent(page, first.name);
  await expandAgent(page, second.name);
  await expect(page.locator("article.directory-card")).toHaveCount(ids.length);
  await expect(page.locator("button.agent-action")).toHaveCount(1);
  expect(detailReads).toEqual([first.id, second.id]);
  await page.getByRole("button", { name: `Hide details for ${second.name}` }).click();
  await expect(page.locator("button.agent-action")).toHaveCount(0);
  expect(commands).toEqual([]);
  expect((await request.get("/api/agents/does-not-exist?view=card")).status()).toBe(404);
});

test("a start request rechecks identity after the displayed card and plan were read", async ({ request }) => {
  expect(process.env.PRITHA_E2E_ISOLATED_STATE).toBe("1");
  expect(process.env.PRITHA_INSTANCE_ID).toBe("chat-evolution-test");
  const file = path.join(process.env.PRITHA_STATE_ROOT!, "agents", "contracts", "fixture-managed.md");
  const original = await readFile(file, "utf8");
  const revised = original.replace(/^agent_id: fixture-managed$/m, "agent_id: fixture-reidentified");
  expect(revised).not.toBe(original);
  const overview: ControlCenterOverview = await (await request.get("/api/status?view=overview")).json();
  const id = overview.childAgents.find(agent => agent.name === "Fixture Managed")!.id;
  const url = `/api/agents/${id}`;
  expect((await request.get(url + "?view=card")).status()).toBe(200);
  expect((await request.get(url + "/actions/start/plan")).status()).toBe(200);
  try {
    await writeFile(file, revised);
    const result = await request.post(url + "/actions/start", { data: { confirmation: "" } });
    expect(result.status()).toBe(404);
    expect((await result.json()).error).toBe("agent_not_found");
  } finally {
    await writeFile(file, original);
    // Both the detailed status and the directory are shared by later browser fixtures.
    expect((await request.get(url + "/actions/start/plan")).status()).toBe(200);
    expect((await request.get("/api/status?view=overview&fresh=1")).ok()).toBe(true);
  }
});
