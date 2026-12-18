import { expect, test, type Page, type Route } from "@playwright/test";

const BOTH = "While a turn is running, Queue puts your text in the queue for the next turn. Steer now passes a clarification into the current turn.";
const QUEUE_ONLY = "While a turn is running, Queue puts your text in the queue for the next turn.";

// Mocked providers. steerTurn is set per connection and model so that a late
// answer for an earlier selection is distinguishable from the current one:
// Codex true, OpenRouter alpha false / beta true, Claude without the value,
// Local true inside a degraded answer.
async function fixture(page: Page) {
  const now = new Date().toISOString();
  const presets = Object.fromEntries(([["codex", "native-model"], ["openrouter", "vendor/alpha"], ["claude", "claude-fixture"], ["neuraldeep", "nd-fixture"], ["local", "local-fixture"]] as const).map(([id, modelId]) => [id, { modelId, reasoningEffort: "medium", timeoutMs: 30000 }]));
  const steer: Record<string, boolean | undefined> = { "codex:native-model": true, "openrouter:vendor/alpha": false, "openrouter:vendor/beta": true, "claude:claude-fixture": undefined, "local:local-fixture": true };
  const control = { hold: false, workspaceUnreachable: false };
  const held: Array<{ route: Route; url: URL }> = [];
  const creates: Array<{ route: Route; body: any }> = [];
  const overrides: Record<string, Record<string, unknown>> = {};
  const history: Record<string, unknown[]> = {};
  const row = (chatId: string, connectorId = "codex", modelId = "native-model", status = "idle") => ({ chatId, title: chatId === "chat_native_saved" ? "Native saved" : `${connectorId} created`, preview: "", group: "my_chats", origin: "chat", status, activeFlags: [], taskLinks: [], archived: false, historyKind: connectorId === "codex" ? "native" : "mirrored", createdAt: now, updatedAt: now, runtime: { connectorId, modelId, providerId: connectorId === "codex" ? "desktop_bundled" : `${connectorId}_runtime`, compatibility: "bound" }, continuationState: "continuation_enabled" });
  const rows = [row("chat_native_saved")];
  const detail = (chatId: string) => ({ thread: rows.find(entry => entry.chatId === chatId) || row(chatId), continuationState: "continuation_enabled", pendingRequests: [], queued: [], activeTurnId: null, history: { state: "available" }, streamUrl: `/api/codex-chat/v1/threads/${chatId}/events`, ...overrides[chatId] });
  const runtime = (url: URL) => {
    const saved = rows.find(entry => entry.chatId === url.searchParams.get("chatId"));
    const connectorId = saved?.runtime.connectorId || url.searchParams.get("connectorId") || "codex", modelId = saved?.runtime.modelId || url.searchParams.get("modelId") || presets[connectorId].modelId;
    const providerId = connectorId === "codex" ? "desktop_bundled" : `${connectorId}_runtime`, value = steer[`${connectorId}:${modelId}`];
    const models = (connectorId === "openrouter" ? ["vendor/alpha", "vendor/beta"] : [presets[connectorId].modelId]).map(id => ({ id, label: id, effortIds: ["medium", "high"], defaultEffortId: "medium", serviceTierIds: [], inputModalities: ["text"] }));
    return { connectorId, availability: connectorId === "local" ? "degraded" : "ready", preferredProvider: providerId, effectiveProvider: providerId, effectiveProtocol: "app_server", fallbackEnabled: false, probedAt: now, models,
      selected: { modelId, effortId: url.searchParams.get("effortId") || "medium", serviceTierId: null, sandboxMode: control.workspaceUnreachable ? "workspace_write" : "read_only", approvalMode: "on_request" },
      providers: [{ providerId, label: connectorId, locationLabel: connectorId, protocol: "app_server", availability: "ready", warning: null, capabilities: { fullChat: true, commandApprovals: true, fileMetadata: true, interruptTurn: true, ...(typeof value === "boolean" ? { steerTurn: value } : {}) } }] };
  };
  const envelope = (data: unknown) => ({ apiVersion: "1", requestId: "fixture", data });
  await page.route("**/api/task-runtime/settings", route => route.fulfill({ json: { ok: true, settings: { version: 1, revision: 0, activeConnectorId: "codex", providerPresets: presets } } }));
  await page.route("**/api/task-runtime/providers", route => route.fulfill({ json: { ok: true, providers: Object.keys(presets).map(connectorId => ({ connectorId, status: connectorId === "neuraldeep" ? "configured" : "ready", capabilities: {} })) } }));
  await page.route("**/api/codex-chat/v1/**", async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname, chatId = path.split("/")[5];
    if (request.method() !== "GET") {
      if (path.endsWith("/threads")) { creates.push({ route, body: request.postDataJSON() }); return; }
      if (path.endsWith("/ui-activity")) return route.fulfill({ json: envelope({ recorded: true }) });
      throw new Error(`Unexpected mutation in fixture: ${path}`);
    }
    if (path.endsWith("/runtime")) {
      if (control.hold && url.searchParams.has("connectorId")) { held.push({ route, url }); return; }
      return route.fulfill({ json: envelope(runtime(url)) });
    }
    if (path.endsWith("/events")) return route.fulfill({ contentType: "text/event-stream", body: ": ready\n\n" });
    if (path.endsWith("/workspace") && control.workspaceUnreachable) return route.abort("failed");
    const data = path.endsWith("/threads") ? { data: rows, nextCursor: null }
      : path.endsWith("/activity") ? { cursor: 0, changed: [] }
      : path.endsWith("/history") ? { data: history[chatId] || [], hasOlder: false, olderCursor: null }
      : path.endsWith("/workspace") ? { git: false, dirty: false, baseRevision: null }
      : path.endsWith("/goal") ? { availability: "unsupported" }
      : path.endsWith("/delivery") ? { runs: [] }
      : detail(chatId);
    return route.fulfill({ json: envelope(data) });
  });
  /** Answers one held preview, chosen by its connection and model, and lets the page process it. */
  async function release(connectorId: string, modelId: string) {
    const index = held.findIndex(entry => entry.url.searchParams.get("connectorId") === connectorId && entry.url.searchParams.get("modelId") === modelId);
    if (index < 0) throw new Error(`No held preview for ${connectorId}:${modelId}`);
    const [entry] = held.splice(index, 1);
    const answered = page.waitForResponse(response => response.request() === entry.route.request());
    await entry.route.fulfill({ json: envelope(runtime(entry.url)) });
    await (await answered).finished();
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 200)));
  }
  /** Accepts the first message as a chat whose running turn has its own controls. */
  async function startRunningChat(chatId: string, steerControl: boolean) {
    const pending = creates[0], connectorId = pending.body.connectorId || "codex";
    rows.push(row(chatId, connectorId, pending.body.initialTurn.settings.modelId, "active"));
    overrides[chatId] = { activeTurnId: "turn_running", controls: { turnId: "turn_running", steer: steerControl, interrupt: true } };
    const turn = { turnId: "turn_running", clientMessageId: pending.body.initialTurn.clientMessageId, status: "in_progress", userMessage: { id: "user_running", role: "user", markdown: pending.body.initialTurn.input[0].text, status: "completed", createdAt: now }, items: [], pendingRequestIds: [], startedAt: now, completedAt: null, error: null };
    history[chatId] = [turn];
    await pending.route.fulfill({ status: 202, json: envelope({ detail: detail(chatId), accepted: { turn, streamUrl: `/api/codex-chat/v1/threads/${chatId}/events` } }) });
  }
  return { control, held, creates, release, startRunningChat };
}

async function newDraft(page: Page, width = 1440) {
  await page.goto("/task-chat?group=my_chats&chat=chat_native_saved");
  // Wait for the saved chat itself: until it is selected, the page shows a new-chat composer.
  await expect(page.locator(".codex-title-line h1")).toHaveText("Native saved");
  await expect(page.locator(".codex-composer textarea")).toBeEnabled();
  if (width < 700) await page.getByRole("button", { name: "Open chat history", exact: true }).click();
  await page.locator("button.codex-new-chat:visible", { hasText: "New chat" }).first().click();
  await expect(page.getByLabel("New chat provider", { exact: true })).toBeEnabled();
}
const hint = (page: Page) => page.getByTestId("new-chat-steer-hint");
const provider = (page: Page) => page.getByLabel("New chat provider", { exact: true });
const model = (page: Page) => page.getByLabel("New chat model", { exact: true });

for (const width of [1440, 390]) test(`steerTurn true explains Queue and Steer now, false shows only Queue at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 960 });
  await fixture(page); await newDraft(page, width);
  // Before the first message, with the default connection (Codex, steerTurn true).
  await expect(hint(page)).toHaveText(BOTH);
  await expect(hint(page)).toHaveCount(1);
  await expect(page.getByLabel("New chat provider settings").getByRole("note")).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByLabel("New chat provider settings").screenshot({ path: `test-results/steer-hint-both-${width}.png` });
  await provider(page).selectOption("openrouter");
  await expect(model(page)).toHaveValue("vendor/alpha");
  await expect(hint(page)).toHaveText(QUEUE_ONLY);
  await expect(hint(page)).not.toContainText("Steer now");
  await page.getByLabel("New chat provider settings").screenshot({ path: `test-results/steer-hint-queue-${width}.png` });
  await model(page).selectOption("vendor/beta");
  await expect(hint(page)).toHaveText(BOTH);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("no hint without a steerTurn value or from an answer that is not ready", async ({ page }) => {
  await fixture(page); await newDraft(page);
  await expect(hint(page)).toHaveText(BOTH);
  // The ready answer for Claude carries no steerTurn.
  await provider(page).selectOption("claude");
  await expect(model(page)).toHaveValue("claude-fixture");
  await expect(model(page)).toBeEnabled();
  await expect(page.locator(".codex-runtime-pill")).toHaveText("Ready");
  await expect(hint(page)).toHaveCount(0);
  // Local answers with steerTurn true, but the answer itself is degraded.
  await provider(page).selectOption("local");
  await expect(model(page)).toHaveValue("local-fixture");
  await expect(page.locator(".codex-runtime-pill")).toHaveText("degraded");
  await expect(hint(page)).toHaveCount(0);
  await provider(page).selectOption("codex");
  await expect(hint(page)).toHaveText(BOTH);
});

test("the hint hides while the Control Center is unreachable and returns with the same answer", async ({ page }) => {
  const f = await fixture(page); f.control.workspaceUnreachable = true; await newDraft(page);
  await expect(hint(page)).toHaveText(BOTH);
  await page.locator(".codex-composer textarea").fill("First message");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(".codex-error-banner")).toContainText("Control Center cannot be reached");
  await expect(page.locator(".codex-runtime-pill")).toHaveText("Offline");
  await expect(hint(page)).toHaveCount(0);
  expect(f.creates).toHaveLength(0);
  await page.locator(".codex-error-banner").getByRole("button", { name: "Dismiss", exact: true }).click();
  await expect(hint(page)).toHaveText(BOTH);
  await expect(page.locator(".codex-composer textarea")).toHaveValue("First message");
});

test("a late answer for an earlier provider never becomes the hint", async ({ page }) => {
  const f = await fixture(page); await newDraft(page);
  await expect(hint(page)).toHaveText(BOTH);
  f.control.hold = true;
  await provider(page).selectOption("openrouter");
  await expect.poll(() => f.held.length).toBe(1);
  await expect(hint(page)).toHaveCount(0);
  await provider(page).selectOption("codex");
  await expect.poll(() => f.held.length).toBe(2);
  await expect(hint(page)).toHaveCount(0);
  await f.release("codex", "native-model");
  await expect(hint(page)).toHaveText(BOTH);
  // OpenRouter alpha would say "Queue only".
  await f.release("openrouter", "vendor/alpha");
  await expect(provider(page)).toHaveValue("codex");
  await expect(hint(page)).toHaveText(BOTH);
});

test("a late answer for an earlier model never becomes the hint", async ({ page }) => {
  const f = await fixture(page); await newDraft(page);
  await provider(page).selectOption("openrouter");
  await expect(hint(page)).toHaveText(QUEUE_ONLY);
  f.control.hold = true;
  await model(page).selectOption("vendor/beta");
  await expect.poll(() => f.held.length).toBe(1);
  await expect(hint(page)).toHaveCount(0);
  await model(page).selectOption("vendor/alpha");
  await expect.poll(() => f.held.length).toBe(2);
  await expect(hint(page)).toHaveCount(0);
  await f.release("openrouter", "vendor/alpha");
  await expect(hint(page)).toHaveText(QUEUE_ONLY);
  // Beta would add "Steer now".
  await f.release("openrouter", "vendor/beta");
  await expect(model(page)).toHaveValue("vendor/alpha");
  await expect(hint(page)).toHaveText(QUEUE_ONLY);
});

for (const hinted of [true, false]) test(`the running turn's own controls decide the buttons after a ${hinted ? "Steer now" : "Queue only"} hint`, async ({ page }) => {
  const f = await fixture(page); await newDraft(page);
  if (!hinted) await provider(page).selectOption("openrouter");
  await expect(hint(page)).toHaveText(hinted ? BOTH : QUEUE_ONLY);
  await page.locator(".codex-composer textarea").fill("First message");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => f.creates.length).toBe(1);
  // The first message is on its way: the hint has done its job.
  await expect(hint(page)).toHaveCount(0);
  // The turn that runs reports the opposite of what the hint said.
  await f.startRunningChat("chat_running", !hinted);
  await expect(page).toHaveURL(/chat_running/);
  await expect(provider(page)).toHaveCount(0);
  await expect(hint(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Queue", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "⚡ Steer now", exact: true })).toHaveCount(hinted ? 0 : 1);
});
