import { expect, test, type Page, type Route } from "@playwright/test";

type Mutation = { path: string; key: string | undefined; body: any };

// Two existing chats on a mocked provider. Every mutation is recorded; a send
// is either dropped (the response is lost) or held until the test answers it.
async function fixture(page: Page) {
  const now = new Date().toISOString();
  const row = (id: string) => ({ chatId: `chat_${id}`, title: `Chat ${id}`, preview: "", group: "my_chats", origin: "chat", status: "idle", activeFlags: [], taskLinks: [], archived: false, historyKind: "native", createdAt: now, updatedAt: now, runtime: { providerId: "desktop_bundled", compatibility: "bound" }, continuationState: "continuation_enabled" });
  const rows = [row("A"), row("B")];
  const history: Record<string, any[]> = { chat_A: [], chat_B: [] };
  const control = { dropSends: true, historyFailure: null as null | "network" | "server" | "malformed" };
  const mutations: Mutation[] = [];
  const held: Route[] = [];
  const historyReads: string[] = [];
  const envelope = (data: unknown) => ({ apiVersion: "1", requestId: "fixture", data });
  const detail = (chatId: string) => ({ thread: rows.find(entry => entry.chatId === chatId) || row(chatId.slice(5)), continuationState: "continuation_enabled", pendingRequests: [], queued: [], activeTurnId: null, streamUrl: `/api/codex-chat/v1/threads/${chatId}/events`, history: { state: "available" } });
  const turn = (clientMessageId: string, text: string, status = "completed") => ({ turnId: `turn_${clientMessageId}`, clientMessageId, status, userMessage: { id: `user_${clientMessageId}`, role: "user", markdown: text, status: "completed", createdAt: now }, items: [], pendingRequestIds: [], startedAt: now, completedAt: status === "completed" ? now : null, error: null });
  await page.route("**/api/codex-chat/v1/**", async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname, chatId = path.split("/")[5];
    if (path.includes("/attachments/")) {
      if (request.method() !== "PUT") return route.fulfill({ contentType: "text/plain", body: "fixture" });
      return route.fulfill({ status: 201, json: envelope({ id: path.split("/").at(-1), name: decodeURIComponent(request.headers()["x-attachment-name"]), size: 7, kind: "file", mediaType: "text/plain", href: path }) });
    }
    if (request.method() !== "GET") {
      if (path.endsWith("/ui-activity")) return route.fulfill({ json: envelope({ recorded: true }) });
      mutations.push({ path, key: request.headers()["idempotency-key"], body: request.postDataJSON() });
      if (control.dropSends) return route.abort("failed");
      held.push(route);
      return;
    }
    if (path.endsWith("/events")) return route.fulfill({ contentType: "text/event-stream", body: ": ready\n\n" });
    if (path.endsWith("/history")) {
      historyReads.push(chatId);
      if (control.historyFailure === "network") return route.abort("failed");
      if (control.historyFailure === "server") return route.fulfill({ status: 503, json: { apiVersion: "1", error: { code: "history_unavailable", message: "History is unavailable.", retryable: true, requestId: "fixture" } } });
      if (control.historyFailure === "malformed") return route.fulfill({ json: envelope({ data: null }) });
      return route.fulfill({ json: envelope({ data: history[chatId] || [], hasOlder: false, olderCursor: null }) });
    }
    const data = path.endsWith("/runtime") ? { availability: "ready", preferredProvider: "auto", effectiveProvider: "desktop_bundled", providers: [{ providerId: "desktop_bundled", availability: "ready", capabilities: { fullChat: true } }], models: [], selected: { modelId: "test" } }
      : path.endsWith("/activity") ? { cursor: 0, changed: [] }
      : path.endsWith("/threads") ? { data: rows, nextCursor: null }
      : path.endsWith("/delivery") ? { runs: [] }
      : path.endsWith("/goal") ? { availability: "unsupported" }
      : path.endsWith("/workspace") ? { git: false, dirty: false, baseRevision: null }
      : detail(chatId);
    return route.fulfill({ json: envelope(data) });
  });
  return { history, control, mutations, held, historyReads, turn, envelope };
}

const composer = (page: Page) => page.getByRole("region", { name: "Task Chat conversation" }).locator(".codex-composer textarea");
const checkButton = (page: Page) => page.getByRole("button", { name: "Check history", exact: true });
const retryButton = (page: Page) => page.getByRole("button", { name: "Check and retry same message", exact: true });
const unknownNotice = (page: Page) => page.locator(".codex-delivery-unknown");
/** Opens chat A and waits until it is selected and its history is ready: before that the composer belongs to a new-chat draft. */
async function openChatA(page: Page) {
  await page.goto("/task-chat?group=my_chats&chat=chat_A");
  await expect(page.getByRole("heading", { name: "Chat A", exact: true, level: 1 })).toBeVisible();
  await expect(composer(page)).toBeEnabled();
}
const savedRequest = (page: Page, chatId = "chat_A") => page.evaluate(id => JSON.parse(sessionStorage.getItem("pritha.task-chat.drafts.v1") || "{}").pending?.[id] ?? null, chatId);

/** Sends one text message in chat A and loses the response, leaving the delivery uncertain. */
async function loseResponse(page: Page, f: Awaited<ReturnType<typeof fixture>>, text = "Original request") {
  await openChatA(page);
  await composer(page).fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(unknownNotice(page)).toBeVisible();
  expect(f.mutations).toHaveLength(1);
  expect(f.mutations[0].path).toBe("/api/codex-chat/v1/threads/chat_A/turns");
  return f.mutations[0];
}

for (const width of [1440, 390]) test(`Check history confirms the exact message with zero additional sends at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  const f = await fixture(page), original = await loseResponse(page, f);
  await expect(checkButton(page)).toBeEnabled();
  await expect(retryButton(page)).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.locator(".codex-composer-wrap").screenshot({ path: `test-results/check-history-unknown-${width}.png` });
  await composer(page).fill("Edited draft");
  f.history.chat_A.push(f.turn(original.body.clientMessageId, "Original request"));
  const reads = f.historyReads.length;
  await checkButton(page).click();
  await expect(page.getByRole("status").filter({ hasText: "Found in chat history" })).toBeVisible();
  await expect(unknownNotice(page)).toHaveCount(0);
  await expect(page.locator(".codex-error-banner")).toHaveCount(0);
  await expect(page.locator(".codex-user-message").filter({ hasText: "Original request" })).toHaveCount(1);
  await expect(composer(page)).toHaveValue("Edited draft");
  // One read of the original chat, and nothing was sent, queued or controlled.
  expect(f.historyReads.slice(reads)).toEqual(["chat_A"]);
  expect(f.mutations).toHaveLength(1);
  expect(f.held).toHaveLength(0);
  await expect.poll(() => savedRequest(page)).toBeNull();
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.locator(".codex-composer-wrap").screenshot({ path: `test-results/check-history-found-${width}.png` });
  // The confirmation belongs to the old message: the next send retires it.
  f.control.dropSends = false;
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => f.held.length).toBe(1);
  expect(f.mutations[1].body.clientMessageId).not.toBe(original.body.clientMessageId);
  await f.held[0].fulfill({ status: 202, json: f.envelope({ turn: f.turn(f.mutations[1].body.clientMessageId, "Edited draft", "in_progress"), streamUrl: "/api/codex-chat/v1/threads/chat_A/events" }) });
  await expect(composer(page)).toHaveValue("");
  await expect(page.getByText("Found in chat history")).toHaveCount(0);
});

test("a queued record is a match, also after a reload, and only the untouched copy of the text is cleared", async ({ page }) => {
  const f = await fixture(page), original = await loseResponse(page, f);
  await page.reload();
  await expect(unknownNotice(page)).toBeVisible();
  // The page's own history load has finished before the record appears on the server.
  await expect(composer(page)).toBeEnabled();
  await expect(composer(page)).toHaveValue("Original request");
  f.history.chat_A.push(f.turn(original.body.clientMessageId, "Original request", "queued"));
  await checkButton(page).click();
  await expect(page.getByRole("status").filter({ hasText: "Found in chat history" })).toBeVisible();
  await expect(unknownNotice(page)).toHaveCount(0);
  await expect(composer(page)).toHaveValue("");
  expect(f.mutations).toHaveLength(1);
});

test("the same text under another ID and a record in another chat are not a confirmation", async ({ page }) => {
  const f = await fixture(page), original = await loseResponse(page, f);
  await composer(page).fill("Edited draft");
  f.history.chat_A.push(f.turn("11111111-2222-4333-8444-555555555555", "Original request"));
  f.history.chat_B.push(f.turn(original.body.clientMessageId, "Original request"));
  const reads = f.historyReads.length;
  await checkButton(page).click();
  await expect(unknownNotice(page).getByRole("status")).toContainText("Not found in the latest history page. Delivery is still unknown; the original request is kept.");
  await expect(page.getByText("Found in chat history")).toHaveCount(0);
  await expect(checkButton(page)).toBeEnabled();
  await expect(retryButton(page)).toBeEnabled();
  await expect(composer(page)).toHaveValue("Edited draft");
  expect(f.historyReads.slice(reads)).toEqual(["chat_A"]);
  expect(f.mutations).toHaveLength(1);
  expect(await savedRequest(page)).toMatchObject({ chatId: "chat_A", clientMessageId: original.body.clientMessageId, text: "Original request", status: "delivery_unknown" });
  // The uncertain delivery stays with its own chat.
  await page.getByLabel("Task Chat history", { exact: true }).getByRole("button", { name: /Chat B/ }).click();
  await expect(page.getByRole("heading", { name: "Chat B", exact: true, level: 1 })).toBeVisible();
  await expect(unknownNotice(page)).toHaveCount(0);
  await expect(page.getByText("Found in chat history")).toHaveCount(0);
  expect(f.mutations).toHaveLength(1);
});

for (const failure of ["network", "server", "malformed"] as const) test(`a failed history read (${failure}) keeps the uncertain status, the request and the edited draft`, async ({ page }) => {
  const f = await fixture(page), original = await loseResponse(page, f);
  await composer(page).fill("Edited draft");
  f.history.chat_A.push(f.turn(original.body.clientMessageId, "Original request"));
  f.control.historyFailure = failure;
  const reads = f.historyReads.length;
  await checkButton(page).click();
  await expect(unknownNotice(page).getByRole("status")).toContainText("History could not be read. Delivery is still unknown; the original request is kept.");
  await expect(page.getByText("Found in chat history")).toHaveCount(0);
  await expect(composer(page)).toBeEnabled();
  await expect(composer(page)).toHaveValue("Edited draft");
  await expect(retryButton(page)).toBeEnabled();
  expect(f.historyReads.slice(reads)).toEqual(["chat_A"]);
  expect(f.mutations).toHaveLength(1);
  expect(await savedRequest(page)).toMatchObject({ clientMessageId: original.body.clientMessageId, text: "Original request", status: "delivery_unknown" });
  // The check can be repeated once history answers again.
  f.control.historyFailure = null;
  await checkButton(page).click();
  await expect(page.getByRole("status").filter({ hasText: "Found in chat history" })).toBeVisible();
  await expect(composer(page)).toHaveValue("Edited draft");
  expect(f.mutations).toHaveLength(1);
});

test("a retry is a separate action that repeats the original request exactly", async ({ page }) => {
  const f = await fixture(page), original = await loseResponse(page, f);
  expect(original.key).toBe(original.body.clientMessageId);
  await composer(page).fill("Edited draft");
  await checkButton(page).click();
  await expect(unknownNotice(page).getByRole("status")).toContainText("Not found in the latest history page.");
  expect(f.mutations).toHaveLength(1);
  f.control.dropSends = false;
  await retryButton(page).click();
  await expect.poll(() => f.mutations.length).toBe(2);
  expect(f.mutations[1]).toEqual(original);
  expect(f.mutations[1].body).toMatchObject({ clientMessageId: original.body.clientMessageId, input: [{ type: "text", text: "Original request" }] });
  await f.held[0].fulfill({ status: 202, json: f.envelope({ turn: f.turn(original.body.clientMessageId, "Original request", "in_progress"), streamUrl: "/api/codex-chat/v1/threads/chat_A/events" }) });
  await expect(unknownNotice(page)).toHaveCount(0);
  await expect(composer(page)).toHaveValue("Edited draft");
  expect(f.mutations).toHaveLength(2);
});

test("Check history is offered only for an ordinary text message in an existing chat", async ({ page }) => {
  const f = await fixture(page);
  await openChatA(page);
  // A message with a file.
  await composer(page).fill("Message with a file");
  await page.locator('input[type="file"]').setInputFiles({ name: "note.txt", mimeType: "text/plain", buffer: Buffer.from("fixture") });
  await expect(page.getByLabel("Draft attachments").getByText("Ready", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(retryButton(page)).toBeVisible();
  await expect(checkButton(page)).toHaveCount(0);
  expect(f.mutations.at(-1)?.body.attachments).toHaveLength(1);
  // A budget command, confirmed by its own receipt.
  await page.getByLabel("Task Chat history", { exact: true }).getByRole("button", { name: /Chat B/ }).click();
  await expect(page.getByRole("heading", { name: "Chat B", exact: true, level: 1 })).toBeVisible();
  await expect(composer(page)).toBeEnabled();
  await composer(page).fill("add 1000 tokens to this task budget");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(unknownNotice(page)).toContainText("Budget confirmation is pending");
  await expect(checkButton(page)).toHaveCount(0);
  expect(f.mutations.at(-1)?.path).toBe("/api/codex-chat/v1/threads/chat_B/goal/intent");
  // The first message of a chat that does not exist yet.
  await page.getByLabel("Task Chat history", { exact: true }).getByRole("button", { name: "New chat", exact: true }).click();
  await composer(page).fill("First message of a new chat");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(unknownNotice(page)).toContainText("First-message delivery is unknown");
  await expect(retryButton(page)).toBeVisible();
  await expect(checkButton(page)).toHaveCount(0);
  expect(f.mutations.at(-1)?.path).toBe("/api/codex-chat/v1/threads");
  expect(f.mutations).toHaveLength(3);
});
