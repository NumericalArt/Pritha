import { test, expect } from "@playwright/test";
import { createServer } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { expandAgent, installAgentFixture, openAgents } from "./agent-fixture";

async function withAgentManifest(agent: "fixture-managed" | "stupid-joke", manifest: Record<string, unknown>, run: () => Promise<void>) {
  const parent = process.env.PRITHA_AGENT_PARENT;
  if (!parent || process.env.PRITHA_E2E_ISOLATED_STATE !== "1") throw new Error("An isolated child fixture is required");
  const directory = path.join(parent, agent, "operations");
  const file = path.join(directory, "manifest.json");
  await mkdir(directory, { recursive: true });
  await writeFile(file, JSON.stringify(manifest), { flag: "wx" });
  try { await run(); } finally { await rm(file); }
}

test("the registry projects an external-only UI and its card opens the compatible page", async ({ page, baseURL }) => {
  const address = "https://reports.example/external";
  const origin = new URL(baseURL!).origin;
  await withAgentManifest("stupid-joke", { external_url: address, browser_ui: { embed_origins: [origin], embed_paths: ["/"] } }, async () => {
    await expect.poll(async () => {
      const { childAgents } = await (await page.request.get("/api/status")).json();
      const agent = childAgents.find((item: { name: string }) => item.name === "StupidJoke");
      return [agent?.url.external, agent?.browser.embedOrigins, agent?.browser.embedPaths];
    }).toEqual([address, [origin], ["/"]]);
    await page.route(address, route => route.fulfill({ contentType: "text/html", body: "<h1>External results</h1>" }));
    await openAgents(page);
    const all = page.getByRole("button", { name: "All", exact: true });
    if (await all.isEnabled()) await all.click();
    await expandAgent(page, "StupidJoke");
    await page.locator('[data-testid="agent-url-link"]:visible').and(page.locator('[href="' + address + '"]')).click();
    const browser = page.getByRole("dialog", { name: "Agent Browser" });
    await expect(browser.frameLocator("iframe").getByRole("heading", { name: "External results" })).toBeVisible();
    await expect(browser.getByRole("button", { name: "Agent info for StupidJoke" })).toBeVisible();
  });
});

for (const width of [1440, 390]) {
  test(`an agent card opens its HTTP report in Browser at ${width}px and an unembeddable agent opens a new tab`, async ({ page, baseURL }) => {
    const origin = new URL(baseURL!).origin;
    const agentServer = createServer((request, response) => {
      const forbidden = request.url?.startsWith("/separate");
      response.writeHead(200, { "Content-Type": "text/html", "Content-Security-Policy": "frame-ancestors " + (forbidden ? "'none'" : origin) });
      response.end(forbidden ? "<h1>Separate report</h1>" : "<h1>Weekly report</h1><p id='summary'>Two routes reviewed.</p>");
    });
    agentServer.listen(0, "127.0.0.1");
    await once(agentServer, "listening");
    try {
      const host = "http://127.0.0.1:" + (agentServer.address() as AddressInfo).port;
      const source = await (await page.request.get("/api/status")).json();
      const status = await installAgentFixture(page, source);
      const agent = status.childAgents.find(a => a.name === "Fixture Managed")!;
      const other = status.childAgents.find(a => a.name === "StupidJoke")!;
      agent.url = { status: "available", local: host + "/reports" };
      agent.browser = { embedOrigins: [origin] };
      other.url = { status: "available", local: host + "/separate" };
      other.browser = { embedOrigins: [] };
      for (const entry of [agent, other]) { delete entry.operations.interactionUrl; entry.readiness.status = "local_ready"; }
      await page.addInitScript(() => localStorage.setItem("pritha.defaultAccessMode", "localhost"));
      await page.setViewportSize({ width, height: 900 });
      await openAgents(page);
      await expandAgent(page, agent.name);
      const launch = page.locator('[data-testid="agent-url-link"]:visible');
      await launch.and(page.locator('[data-agent-id="' + agent.id + '"]')).click();
      const browser = page.getByRole("dialog", { name: "Agent Browser" });
      await expect(browser).toBeVisible();
      await expect(browser.frameLocator("iframe").getByRole("heading", { name: "Weekly report" })).toBeVisible();
      const field = browser.getByRole("textbox", { name: "Address or search" });
      await field.fill(host + "/reports/weekly?view=short#summary");
      await field.press("Enter");
      await expect(browser.locator("iframe")).toHaveAttribute("src", host + "/reports/weekly?view=short#summary");
      await browser.getByRole("button", { name: width > 767 ? "Agent info for Fixture Managed" : "Current agent info" }).click();
      await expect(browser.getByRole("complementary", { name: "Agent info" })).toContainText("Fixture Managed");
      await browser.getByRole("button", { name: "Close agent info" }).click();
      await browser.getByRole("button", { name: "Go back" }).click();
      await expect(browser.locator("iframe")).toHaveAttribute("src", host + "/reports");
      await browser.getByRole("button", { name: "Back to Agents" }).click();
      await expect(browser).toBeHidden();
      await expandAgent(page, other.name);
      const popup = page.waitForEvent("popup");
      await launch.and(page.locator('[data-agent-id="' + other.id + '"]')).click();
      await expect((await popup).getByRole("heading", { name: "Separate report" })).toBeVisible();
      await expect(browser).toBeHidden();
    } finally { agentServer.closeAllConnections(); await new Promise<void>(resolve => agentServer.close(() => resolve())); }
  });
}

test("a shared-origin report opens inside an isolated frame", async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const served = origin + "/served/agent";
  const source = await (await page.request.get("/api/status")).json();
  const status = await installAgentFixture(page, source);
  const agent = status.childAgents.find(a => a.name === "Fixture Managed")!;
  agent.url = { status: "available", tailscale: served };
  agent.browser = { embedOrigins: [origin] };
  agent.readiness.status = "local_ready";
  delete agent.operations.interactionUrl;
  await page.route(served, route => route.fulfill({ contentType: "text/html", body: "<h1>Served report</h1>" }));
  await openAgents(page);
  await expandAgent(page, agent.name);
  await page.locator('[data-testid="agent-url-link"]:visible').and(page.locator('[href="' + served + '"]')).click();
  const browser = page.getByRole("dialog", { name: "Agent Browser" });
  const report = browser.frameLocator("iframe").getByRole("heading", { name: "Served report" });
  await expect(report).toBeVisible();
  expect(await report.evaluate(() => window.origin)).toBe("null");
});

test("retry uses the restored private route for the original report", async ({ page, baseURL }) => {
  const source = await (await page.request.get("/api/status")).json();
  const status = await installAgentFixture(page, source);
  const agent = status.childAgents.find(a => a.name === "Fixture Managed")!;
  const local = "http://127.0.0.1:4911/agent";
  const served = "https://private.example/served/agent";
  const report = "/weekly?view=short#details";
  agent.url = { status: "available", local, external: "https://public.example/agent" };
  agent.browser = { embedOrigins: [new URL(baseURL!).origin] };
  agent.readiness.status = "local_ready";
  delete agent.operations.interactionUrl;
  const publicRequests: string[] = [];
  await page.context().route("https://public.example/**", route => {
    publicRequests.push(route.request().url());
    return route.abort();
  });
  await page.route("https://private.example/**", route => route.fulfill({ contentType: "text/html", body: "<h1>Restored report</h1>" }));
  await page.addInitScript(() => localStorage.setItem("pritha.defaultAccessMode", "tailscale"));
  await openAgents(page);
  await page.getByRole("button", { name: "Browser", exact: true }).click();
  const browser = page.getByRole("dialog", { name: "Agent Browser" });
  const address = browser.getByRole("textbox", { name: "Address or search" });
  await address.fill(local + report);
  await address.press("Enter");
  await expect(browser.getByRole("heading", { name: "Tailscale route unavailable" })).toBeVisible();
  await expect(browser.getByRole("button", { name: "Use external address" })).toBeVisible();
  agent.url.tailscale = served;
  await browser.getByRole("button", { name: "Retry" }).click();
  await expect(browser.frameLocator("iframe").getByRole("heading", { name: "Restored report" })).toBeVisible();
  await expect(address).toHaveValue(served + report);
  expect(publicRequests).toEqual([]);
});

test("the phone tab picker shows agent names and sends a web query only on submission", async ({ page }) => {
  const source = await (await page.request.get("/api/status")).json();
  const status = await installAgentFixture(page, source);
  for (const agent of status.childAgents) agent.readiness.status = "stopped";
  const searches: string[] = [];
  await page.context().route("https://duckduckgo.com/**", route => {
    searches.push(new URL(route.request().url()).searchParams.get("q") || "");
    return route.fulfill({ contentType: "text/html", body: "<h1>Search result</h1>" });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await openAgents(page);
  await page.getByRole("button", { name: "Browser", exact: true }).click();
  const browser = page.getByRole("dialog", { name: "Agent Browser" });
  await browser.getByRole("button", { name: "Fixture Managed", exact: true }).click();
  await browser.getByRole("button", { name: "New tab" }).click();
  const address = browser.getByRole("textbox", { name: "Address or search" });
  await address.fill("Stupid");
  await address.press("Enter");
  await browser.getByRole("button", { name: "Open tabs, 2" }).click();
  await browser.getByRole("button", { name: "Agent info for Fixture Managed" }).click();
  await expect(browser.getByRole("complementary", { name: "Agent info" })).toContainText("Stopped");
  await browser.getByRole("button", { name: "Close agent info" }).click();
  await expect(browser.getByRole("heading", { name: "StupidJoke", exact: true })).toBeVisible();
  await address.fill("weather for a walking holiday");
  await expect(browser.getByRole("button", { name: /Search the web for/ })).toBeVisible();
  expect(searches).toEqual([]);
  const popup = page.waitForEvent("popup");
  await address.press("Enter");
  await expect((await popup).getByRole("heading", { name: "Search result" })).toBeVisible();
  expect(searches).toEqual(["weather for a walking holiday"]);
});

if (process.platform === "darwin") {
  test("native macOS WebKit opens a framing-denied report from the actual Control Center", async ({ baseURL, request }) => {
    test.setTimeout(120_000);
    const dir = await mkdtemp(path.join(os.tmpdir(), "pritha-apple-browser-"));
    const server = createServer((request, response) => {
      response.writeHead(200, { "Content-Type": "text/html", "Content-Security-Policy": "frame-ancestors 'none'" });
      if (request.url?.startsWith("/reports/weekly")) {
        response.end("<title>Weekly report</title><h1 id=summary>Weekly report</h1><a href='/reference' target='_blank'>Reference</a>");
      } else if (request.url === "/reference") {
        response.end("<title>Reference</title><a href='/more'>More</a>");
      } else if (request.url === "/more") {
        response.end("<title>More</title>");
      } else {
        response.end("<title>Agent home</title><a href='/reports/weekly?view=short#summary'>Weekly report</a>");
      }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const run = promisify(execFile);
      const executable = path.join(dir, "browser-smoke");
      await run("xcrun", ["swiftc", "-parse-as-library", "../apple/BrowserHost.swift", "../apple/Tests/BrowserSmoke.swift", "-o", executable], { timeout: 45_000 });
      const local = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/reports";
      await withAgentManifest("fixture-managed", { local_upstream_url: local, browser_ui: { embed_origins: [] } }, async () => {
        await expect.poll(async () => {
          const { childAgents } = await (await request.get("/api/status")).json();
          return childAgents.find((item: { name: string }) => item.name === "Fixture Managed")?.url.local;
        }).toBe(local);
        const result = await run(executable, [new URL("/agents", baseURL).href, local], { timeout: 70_000 });
        expect(result.stdout).toContain("resumed the same tab");
      });
    } finally {
      server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    }
  });
}
