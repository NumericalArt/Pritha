import { browserDetailFromAgent, browserRouteFromAgent } from "../../src/lib/agent-browser";
import { toCardAgent } from "../../src/data/agent-card";
import { expect, test as base, type Page, type Request } from "@playwright/test";
import type { ControlCenterStatus, ControlCenterOverview, ControlCenterOperatorActionPlan } from "../../src/lib/control-center/types";

export const agentFixtures = new WeakMap<Page, { status: ControlCenterStatus; requests: Array<{ action: string; confirmation: string }> }>();

export const test = base.extend({
  page: async ({ page }, use) => {
    try {
      await use(page);
    } finally {
      // The overview poll can still be fetching when the last assertion finishes.
      if (agentFixtures.has(page)) await page.unrouteAll({ behavior: "wait" });
    }
  },
});

export async function installAgentFixture(page: Page, source: ControlCenterStatus) {
  const existing = agentFixtures.get(page);
  if (existing) return existing.status;
  const status = structuredClone(source);
  expect(status.childAgents.map(agent => agent.name).sort()).toEqual(["Fixture Managed", "PictureBoom", "StupidJoke"]);
  for (const agent of status.childAgents) {
    const managed = agent.name === "Fixture Managed", blocked = agent.name === "PictureBoom";
    delete agent.resultReadiness; delete agent.agentKind;
    agent.ui = { state: blocked ? "needs-check" : "alive", activity: blocked ? "inactive" : "active", primaryAction: managed ? "stop" : "start", actionEnabled: true, actionDisabledReason: "", updateStatus: "none" };
    agent.control = { runtimeKind: "web_service", ownership: managed ? "managed" : "adoptable", primaryCardAction: managed ? "stop_plan" : "start_plan", planAction: managed ? "stop" : "start", executionMode: "executable", label: managed ? "Stop Plan" : "Start Plan", reason: "Synthetic browser fixture", confirmationRequired: true, commandReadiness: { start: "structured_executable", stop: "structured_executable" } };
    agent.url = { status: "available", local: `http://127.0.0.1:9/${agent.id}`, ...(managed ? { tailscale: "https://example.invalid/fixture-agent" } : {}) };
    agent.health = { status: "ok" };
    if (blocked) agent.credentials = { ...agent.credentials, status: "pending_auth", required: 1, configuredRequired: 0, missingRequired: 1, definitions: [{ name: "FIXTURE_CREDENTIAL", label: "Fixture credential", provider: "generic", required: true, validation: "manual", storageTarget: ".env.local", browserExposure: "never", source: "operations_manifest", status: "missing", configured: false, canWrite: false, canRemove: false }] };
  }
  status.access = { ...status.access, tailscale: "ready", tailscaleUrl: "https://example.invalid/control-center" };
  const fixture = { status, requests: [] as Array<{ action: string; confirmation: string }> };
  agentFixtures.set(page, fixture);
  await page.route(url => url.pathname === "/api/status" && url.searchParams.get("view") === "overview", async route => {
    const overview: ControlCenterOverview = await (await route.fetch()).json();
    overview.access = status.access;
    for (const summary of overview.childAgents) {
      const agent = status.childAgents.find(item => item.id === summary.id)!;
      Object.assign(summary, { state: agent.ui.state, activity: agent.ui.activity, healthStatus: agent.health.status, draft: false });
    }
    await route.fulfill({ json: overview });
  });
  await page.route(url => url.pathname === "/api/agents" && url.searchParams.get("view") === "browser", route =>
    route.fulfill({ json: { agents: status.childAgents.map(browserRouteFromAgent), access: status.access } }));
  await page.route("**/api/status", route => route.fulfill({ json: status }));
  await page.route("**/api/agents/**", async route => {
    const url = new URL(route.request().url());
    const agent = status.childAgents.find(item => item.id === url.pathname.split("/")[3]);
    if (!agent) return route.fallback();
    if (url.searchParams.get("view") === "browser") return route.fulfill({ json: { agent: browserDetailFromAgent(agent) } });
    if (url.searchParams.get("view") === "card") return route.fulfill({ json: { agent: toCardAgent(agent) } });
    const action = url.pathname.includes("/stop") ? "stop" : "start";
    if (url.pathname.endsWith("/credentials")) return route.fulfill({ json: { ok: true, generatedAt: new Date().toISOString(), agent: { id: agent.id, name: agent.name }, credentials: agent.credentials } });
    if (url.pathname.endsWith("/plan")) {
      const enabled = agent.name !== "PictureBoom";
      const plan: ControlCenterOperatorActionPlan = { ok: true, generatedAt: new Date().toISOString(), agent: { id: agent.id, name: agent.name, folderStatus: "present" }, action, status: enabled ? "needs_confirmation" : "blocked", actionEnabled: enabled, requiresConfirmation: true, confirmation: { requiredPhrase: `${action} ${agent.id}`, accepted: false }, target: { kind: "process", commandAvailable: true, willStartProcess: action === "start", willStopProcess: action === "stop", willCreateFolder: false, willOverwriteExistingFolder: false }, control: agent.control, checks: [], steps: ["Synthetic operation, no process execution"], blockers: enabled ? [] : ["Fixture credential missing"], risks: [], warnings: [] };
      return route.fulfill({ json: plan });
    }
    if (route.request().method() === "POST" && /\/actions\/(start|stop)$/.test(url.pathname)) {
      fixture.requests.push({ action, confirmation: route.request().postDataJSON().confirmation });
      return route.fulfill({ json: { ok: true, action, status: action === "start" ? "running" : "stopped", summary: { passed: 1, warnings: 0, failed: 0 }, checks: [], warnings: [], errors: [], execution: { status: action === "start" ? "running" : "stopped", target: "process", exitCode: 0 } } });
    }
    return route.fallback();
  });
  return status;
}

export function isFreshOverviewRequest(request: Request) {
  const url = new URL(request.url());
  return request.method() === "GET" && url.pathname === "/api/status" &&
    url.searchParams.get("view") === "overview" && url.searchParams.get("fresh") === "1";
}

export async function expectOverviewDelivered(request: Request) {
  const response = await request.response();
  expect(response?.status()).toBe(200);
  expect(await response?.finished()).toBeNull();
}

export async function openAgents(page: Page) {
  await page.goto("/agents");
  if (!agentFixtures.has(page)) return;
  let refresh: Request | undefined;
  const observe = (request: Request) => {
    if (isFreshOverviewRequest(request)) refresh ??= request;
  };
  page.on("request", observe);
  try {
    // The listener is installed during hydration. Once it issues a request,
    // another refresh would abort the one we are waiting for.
    await expect.poll(async () => {
      if (!refresh) await page.evaluate(() => window.dispatchEvent(new Event("pritha:status-refresh")));
      return Boolean(refresh);
    }, { intervals: [100, 200, 500] }).toBe(true);
    await expectOverviewDelivered(refresh!);
  } finally { page.off("request", observe); }
  await expect(page.getByRole("button", { name: /Show details for/ }).first()).toBeVisible();
}


export async function expandAgent(page: Page, name: string) {
  await page.getByRole("button", { name: `Show details for ${name}`, exact: true }).click();
  const card = page.locator("article").filter({ has: page.getByRole("button", { name: `Hide details for ${name}`, exact: true }) });
  await expect(card.locator("button.agent-action")).toBeVisible();
  return card;
}
