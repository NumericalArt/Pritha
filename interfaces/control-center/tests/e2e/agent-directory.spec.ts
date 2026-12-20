import { expect, test } from "@playwright/test";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { BrowserAgent } from "../../src/lib/agent-browser";
import type { ControlCenterOverview, ControlCenterStatus } from "../../src/lib/control-center/types";
import { expandAgent } from "./agent-fixture";

test("parallel directory reads from both loopback addresses keep all agents and panel links", async ({ request, baseURL }) => {
  expect(process.env.PRITHA_E2E_ISOLATED_STATE).toBe("1");
  expect(process.env.PRITHA_INSTANCE_ID).toBe("chat-evolution-test");
  const numeric = new URL(baseURL!).origin;
  const alias = new URL(numeric);
  alias.hostname = "localhost";
  const parents = [numeric, alias.origin];
  const catalog = async (parent: string): Promise<BrowserAgent[]> => {
    const response = await request.get(parent + "/api/agents?view=browser");
    expect(response.status()).toBe(200);
    return (await response.json()).agents;
  };
  const existing = await catalog(numeric);
  const fixtures: string[] = [];
  const panels = new Map<string, string>();
  const parent = process.env.PRITHA_AGENT_PARENT!;
  try {
    for (let i = existing.length; i < 45; i++) {
      const dir = await mkdtemp(path.join(parent, "catalog-fixture-"));
      fixtures.push(dir);
      const name = path.basename(dir);
      const address = "https://" + name.toLowerCase() + ".example/";
      const isPanel = fixtures.length <= 4;
      if (isPanel) panels.set(name, address);
      await writeFile(path.join(dir, "AGENTS.md"), "# Disposable directory fixture\n");
      await mkdir(path.join(dir, "operations"));
      await writeFile(path.join(dir, "operations/manifest.json"), JSON.stringify(isPanel
        ? { external_url: address, browser_ui: { embed_origins: parents, embed_paths: ["/"] } }
        : { scaffold_adapter: "api-process-v1" }));
    }
    expect(panels.size).toBe(4);
    const expectedNames = [...existing.map(a => a.name), ...fixtures.map(dir => path.basename(dir))].sort();
    const [status, a, b] = await Promise.all([request.get("/api/status"), catalog(numeric), catalog(alias.origin)]);
    expect(status.ok()).toBe(true);
    expect(a.map(row => row.id).sort()).toEqual(b.map(row => row.id).sort());
    for (const agents of [a, b]) {
      expect(agents).toHaveLength(45);
      expect(agents.map(row => row.name).sort()).toEqual(expectedNames);
      for (const row of agents.filter(row => row.name.startsWith("catalog-fixture-"))) {
        expect(row.url.external).toBe(panels.get(row.name));
        expect(row.browser?.embedOrigins).toEqual(panels.has(row.name) ? parents : []);
        expect(row.browser?.apiOnly).toBe(!panels.has(row.name));
      }
    }
    // Missing manifests are valid outcomes. A completed index must never retain a revoked route.
    await rm(path.join(fixtures[0], "operations/manifest.json"));
    const refreshed = await catalog(alias.origin);
    const revoked = refreshed.find(row => row.name === path.basename(fixtures[0]))!;
    expect(refreshed).toHaveLength(45);
    expect(revoked.url.external).toBeUndefined();
    expect(revoked.browser?.embedOrigins).toEqual([]);
  } finally {
    await Promise.all(fixtures.map(dir => rm(dir, { recursive: true, force: true })));
    // The full-status endpoint has its own one-second cache shared with the next test.
    await expect.poll(async () => {
      const status: ControlCenterStatus = await (await request.get("/api/status")).json();
      return status.childAgents.map(row => row.id).sort();
    }).toEqual(existing.map(row => row.id).sort());
  }
});

test("an unavailable manifest worker yields a retryable routing response and recovers", async ({ request }) => {
  expect(process.env.PRITHA_E2E_ISOLATED_STATE).toBe("1");
  expect(process.env.PRITHA_INSTANCE_ID).toBe("chat-evolution-test");
  const worker = path.join(process.env.PRITHA_ROOT!, "scripts/agents-mother/project-metadata-worker.mjs");
  const offline = worker + ".test-offline";
  await rename(worker, offline);
  try {
    const response = await request.get("/api/agents?view=browser");
    expect(response.status()).toBe(503);
    expect(response.headers()["retry-after"]).toBe("1");
    expect(response.headers()["cache-control"]).toContain("no-store");
    expect(await response.json()).toEqual({ error: "browser_routes_temporarily_unavailable" });
  } finally {
    await rename(offline, worker);
  }
  expect((await request.get("/api/agents?view=browser")).status()).toBe(200);
});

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
