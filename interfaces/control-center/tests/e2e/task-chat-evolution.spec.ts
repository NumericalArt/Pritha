import { randomUUID } from "node:crypto";
import type { AttachmentView, ThreadDetail, TurnView } from "../../src/lib/codex-chat/types";
import { expect, test, type Page, type Route } from "@playwright/test";
import { factoryMilestone } from "../../../../scripts/agents-mother/factory-milestone.mjs";
import { deliveryExplanation } from "../../../../scripts/agents-mother/delivery-explanation.mjs";

async function mockChat(page: Page, initiallyRestored = false) {
  const now = new Date().toISOString();
  let restored = initiallyRestored;
  let archived = false;
  const control = { rejectSend: false, failUpload: false, factoryControl: undefined as ThreadDetail["factoryControl"], deliveryResponse: { runs: [] } as unknown, inputModalities: ["text", "image"], sent: [] as Array<Record<string, unknown>> };
  const uploads = new Map<string, AttachmentView>();
  let sentTurn: TurnView | null = null;
  const runtime = { preferredProvider: "auto", effectiveProvider: "desktop_bundled", availability: "ready", providers: [{ providerId: "desktop_bundled", label: "Test runtime", locationLabel: "Desktop bundled", protocol: "app_server", availability: "ready", capabilities: { fullChat: true, imageInput: true, fileMetadata: true }, stateIdentityHash: "new" }], models: [{ id: "test", inputModalities: control.inputModalities }], selected: { modelId: "test", sandboxMode: "read_only" } };
  const thread = () => ({ chatId: "chat_fixture", title: "Preserved conversation", preview: "An existing message", group: "my_chats", origin: "chat", status: "idle", activeFlags: [], taskLinks: [], archived, historyKind: "native", createdAt: now, updatedAt: now, runtime: { providerId: "desktop_bundled", compatibility: restored ? "bound" : "mismatch" }, continuationState: restored ? "continuation_enabled" : "blocked_runtime_mismatch" });
  await page.route("**/api/codex-chat/v1/**", async route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/delivery")) return route.fulfill({ json: { apiVersion: "1", requestId: "delivery-fixture", data: control.deliveryResponse } });
    if (url.pathname.includes("/attachments/")) {
      const id = url.pathname.split("/").at(-1)!;
      if (route.request().method() === "PUT") {
        if (control.failUpload) { control.failUpload = false; return route.fulfill({ status: 503, json: { apiVersion: "1", error: { code: "attachment_upload_interrupted", requestId: "upload-failed", message: "Upload interrupted. Retry this file.", retryable: true } } }); }
        const name = decodeURIComponent(route.request().headers()["x-attachment-name"] || "file");
        const view: AttachmentView = { id, name, size: route.request().postDataBuffer()?.length || 0, kind: name.endsWith(".png") ? "image" : "file", mediaType: name.endsWith(".png") ? "image/png" : "application/octet-stream", href: url.pathname };
        uploads.set(id, view);
        return route.fulfill({ status: 201, json: { apiVersion: "1", requestId: "upload", data: view } });
      }
      return route.fulfill({ contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2qYIAAAAASUVORK5CYII=", "base64") });
    }
    if (route.request().method() === "POST" && (url.pathname.endsWith("/turns") || url.pathname.endsWith("/threads"))) {
      const body = route.request().postDataJSON();
      const input = body.initialTurn || body;
      control.sent.push(body);
      if (control.rejectSend) return route.fulfill({ status: 409, json: { apiVersion: "1", error: { code: "turn_start_rejected", requestId: "rejected", message: "The request was rejected. Your files were kept.", retryable: true } } });
      restored = true;
      sentTurn = { turnId: "turn_sent", clientMessageId: input.clientMessageId, status: "completed", userMessage: { id: "sent-user", role: "user", markdown: input.input[0].text, status: "completed", createdAt: now, attachments: (input.attachments || []).map((id: string) => uploads.get(id)!) }, items: [{ id: "answer-sent", kind: "assistant_message", status: "completed", startedAt: now, completedAt: now, message: { id: "answer-sent", role: "assistant", markdown: "Files received", status: "completed", createdAt: now } }], pendingRequestIds: [], startedAt: now, completedAt: now, error: null };
      const detail = { thread: thread(), continuationState: thread().continuationState, pendingRequests: [], streamUrl: "/api/codex-chat/v1/threads/chat_fixture/events" };
      const accepted = { turn: sentTurn, streamUrl: detail.streamUrl };
      return route.fulfill({ status: 202, json: { apiVersion: "1", requestId: "sent", data: body.initialTurn ? { detail, accepted } : accepted } });
    }
    if (url.pathname.endsWith("/events") || url.pathname.endsWith("/activity/stream")) return route.fulfill({ contentType: "text/event-stream", body: ": ready\n\n" });
    if (url.pathname.endsWith("/restore-access")) restored = true;
    if (url.pathname.endsWith("/archive")) archived = true;
    if (url.pathname.endsWith("/unarchive")) archived = false;
    if (url.pathname.endsWith("/history") && !restored) return route.fulfill({ status: 409, json: { apiVersion: "1", error: { requestId: "fixture-error", code: "history_recovery_available", message: "The original conversation was verified. Restore access to open it.", retryable: false } } });
    const data = url.pathname.endsWith("/runtime") ? runtime
      : url.pathname.endsWith("/threads") ? { data: (url.searchParams.get("archived") === "true") === archived ? [thread()] : [], nextCursor: null }
      : url.pathname.endsWith("/history") ? { data: sentTurn ? [sentTurn] : [{ turnId: "turn_fixture", status: "completed", userMessage: { id: "user", markdown: "Original question" }, items: [{ id: "answer", kind: "assistant_message", status: "completed", message: { id: "answer", markdown: "Original answer", status: "completed" } }], startedAt: now, pendingRequestIds: [] }], olderCursor: null }
      : { thread: thread(), factoryControl: control.factoryControl, streamUrl: "/api/codex-chat/v1/threads/chat_fixture/events", continuationState: thread().continuationState, pendingRequests: [], history: { state: restored ? "available" : "recovery_available", recoverable: !restored } };
    return route.fulfill({ json: { apiVersion: "1", requestId: "fixture", data } });
  });
  return control;
}

for (const width of [1280, 390]) test(`model-led creation shows autonomous recovery and a usable result at ${width}px`,async({page})=>{
  await page.setViewportSize({width,height:900});
  const control=await mockChat(page,true);
  const authority={policy:'model-led-local-v1',chatId:'chat_fixture',connectorId:'codex',target:'/workspace/fixture-agent',requestId:'creation_fixture'};
  const state={chatId:'chat_fixture',connectorId:'codex',target:'/workspace/fixture-agent',phase:'research',running:null,continuationPause:'research_collect',
    creationAuthority:authority,contractApproval:{approvedBy:'pritha',authorization:{...authority}}};
  control.factoryControl={available:true,slug:'fixture-agent',phase:'research',running:false,documentsApproved:true,builder:{provider:'codex',modelId:'fixture-model',effort:'low'},delivery:null,milestone:factoryMilestone(state,null,null)};
  await page.goto('/task-chat?chat=chat_fixture&group=my_chats');
  await expect(page.getByText('Choosing implementation · fixture-agent',{exact:true})).toBeVisible();
  await expect(page.getByText('Research paused',{exact:false})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Approve',exact:true})).toHaveCount(0);
  const firstUse={directory:'/workspace/fixture-agent',commit:'a'.repeat(40),disposition:'applied-local-project' as const,interactionHref:'/agents/fixture-agent#try-agent',modelVerification:'protected-local-responder' as const,liveModelVerified:false as const,
    commands:{server:'node scripts/server.mjs',http:'curl http://localhost/example'},observed:{http:{answer:'YES'}},unverifiedRequirements:['Explain unusual input in the user guide']};
  control.factoryControl={...control.factoryControl,phase:'awaiting-manual-acceptance',milestone:factoryMilestone({...state,continuationPause:null},null,firstUse),firstUse};
  await page.reload();
  await expect(page.getByRole('link',{name:'Open the agent and send input'})).toBeVisible();
  await page.getByText('Verified files and commands',{exact:true}).click();
  await expect(page.getByText('Explain unusual input in the user guide',{exact:true})).toBeVisible();
  await expect(page.getByText('The protected local model-connection checks passed.',{exact:false})).toBeVisible();
  await page.screenshot({path:`/tmp/pritha-model-led-${width}.png`,fullPage:true});
});

for (const width of [1280, 390]) test(`factory progress explains expected implementation and a real stop at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  const control = await mockChat(page, true), errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const state = { phase: "scaffolded", scaffoldRevision: "fixture-revision", running: { action: "deliver" } };
  const ledger = { status: "building", phase: "implementation", iteration: 1, version: 1, blockers: [], budget: { tokens_used: 10, max_tokens: 100, max_iterations: 2, legacy_usage_unverified: false, unaccounted_attempts: [] } };
  const show = (delivery: ReturnType<typeof deliveryExplanation>) => {
    control.factoryControl = { available: true, slug: "fixture-agent", phase: state.phase, running: delivery.status === "building", documentsApproved: true,
      workflowBudget:{version:1,maxTokens:10000000,maxActiveMs:7200000,observedTokens:476526,chargedTokens:576526,remainingTokens:9423474,lastPreparationRequestTokens:25000,
        activeMs:180000,remainingActiveMs:7020000,preparationTokens:400000,buildTokens:76526,usageKnown:false,uncertainAttempts:1,reservationTokens:100000,elapsedMs:800000,progressReview:false,warning:false,accounting:'request receipts'},
      builder: { provider: "codex", modelId: "fixture-model", effort: "low" }, delivery, milestone: factoryMilestone(state, delivery, null) };
  };
  show(deliveryExplanation(ledger));
  await page.goto("/task-chat?chat=chat_fixture&group=my_chats");
  const card = page.getByLabel("Building agent", { exact: true });
  await expect(card.getByRole("status")).toHaveText("The scaffold is ready. Implementing the agent behavior.");
  await expect(card.getByRole("alert")).toHaveCount(0);
  await expect(card).not.toContainText(/error|failed|Decision needed/i);
  await card.getByText("Preparation and build usage",{exact:true}).click();
  await expect(card).toContainText(/476,526 of 10,000,000 tokens/);
  await expect(card).toContainText("Waiting for approvals does not count as active time.");
  await expect(card).toContainText("Some usage is not yet confirmed.");
  await card.screenshot({ path: `test-results/factory-implementation-${width}.png` });
  show(deliveryExplanation({ ...ledger, status: "blocked", blockers: [{ code: "build_runtime_unavailable", summary: "PRIVATE_PROVIDER_ERROR", options: [{ id: "retry-after-upgrade" }, { id: "stop-run" }] }] }));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(card).toContainText("The selected builder could not be connected.");
  await expect(card).toContainText("Pritha paused the build. After restoring the connection, check availability again.");
  await expect(card).not.toContainText(/PRIVATE_PROVIDER_ERROR|Implementing the agent behavior/);
  await card.screenshot({ path: `test-results/factory-blocked-${width}.png` });
  show(deliveryExplanation({ ...ledger, status: "blocked", blockers: [{ code: "token_budget_exhausted", options: [{ id: "verify-only" }, { id: "extend-budget" }] }] }));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(card).toContainText("Continuing the build requires your budget decision.");
  await page.route("**/threads/chat_fixture/factory-budget",async route=>{
    const change=route.request().postDataJSON();
    expect(change.expectedMaxTokens).toBe(10000000);
    expect(change.maxTokens).toBe(700000);
    expect(route.request().headers()["idempotency-key"]).toBe(change.requestId);
    if(!control.factoryControl?.available || !control.factoryControl.workflowBudget)throw new Error("Missing factory fixture");
    const budget={...control.factoryControl.workflowBudget,maxTokens:change.maxTokens,remainingTokens:123474};
    control.factoryControl.workflowBudget=budget;
    await route.fulfill({json:{apiVersion:"1",requestId:change.requestId,data:budget}});
  });
  await card.getByLabel("New shared token limit").fill("700000");
  await card.getByRole("button",{name:"Set shared limit"}).click();
  await expect(card).toContainText("476,526 of 700,000 tokens");
  await expect(card).toContainText("123,474 tokens available");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(control.sent).toEqual([]);
  expect(errors).toEqual([]);
});

for (const width of [1280, 390]) {
  test(`Task Chat omits agent build controls and discovery at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await mockChat(page, true);
    const requests: string[] = [], errors: string[] = [];
    page.on("request", request => { if (/\/(delivery|operations)(?:[/?]|$)/.test(new URL(request.url()).pathname)) requests.push(request.url()); });
    page.on("pageerror", error => errors.push(error.message));
    await page.goto("/task-chat?chat=chat_fixture&group=my_chats");
    await expect(page.getByText("Original answer", { exact: true })).toBeVisible();
    await expect(page.locator(".codex-delivery-panel")).toHaveCount(0);
    await expect(page.getByText("Agent build", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Read original text|Read more text/i })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /Read original text|Read more text/i })).toHaveCount(0);
    expect(requests).toEqual([]);
    expect(errors).toEqual([]);
  });
  test(`history recovery explains a blocked chat and opens its original at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await mockChat(page);
    await page.goto("/task-chat?chat=chat_fixture&group=my_chats");
    await expect(page.getByRole("button", { name: "Restore access", exact: true })).toBeVisible();
    await expect(page.getByText("What should Pritha do?")).toHaveCount(0);
    await expect(page.getByPlaceholder("Retry history before sending…")).toBeDisabled();
    await page.getByRole("button", { name: "Restore access", exact: true }).click();
    await expect(page.getByText("Original answer", { exact: true })).toBeVisible();
    await expect(page.getByText("Original question", { exact: true })).toBeVisible();
  });
}

for (const width of [1280, 390]) {
  test(`archive, restore and copy response at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { (window as unknown as { copiedText: string }).copiedText = text; } } }));
    await mockChat(page);
    await page.goto("/task-chat?chat=chat_fixture&group=my_chats");
    await page.getByRole("button", { name: "Restore access", exact: true }).click();
    await page.getByRole("button", { name: "Copy response", exact: true }).click();
    await expect(page.getByText("Copied", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Copy response", exact: true })).toHaveAttribute("aria-busy", "false");
    expect(await page.evaluate(() => (window as unknown as { copiedText: string }).copiedText)).toBe("Original answer");
    if (width < 700) await page.getByRole("button", { name: "Open chat history", exact: true }).click();
    const history = page.locator('.codex-history:visible, .codex-history-drawer:visible');
    await expect(history.getByRole("button", { name: "Legacy", exact: true })).toHaveCount(0);
    await history.getByRole("button", { name: "Archive", exact: true }).click();
    await expect(history.getByRole("button", { name: /Preserved conversation/ })).toHaveCount(0);
    await history.getByRole("button", { name: "Show archived", exact: true }).click();
    await expect(history.getByRole("button", { name: /Preserved conversation/ })).toBeVisible();
    await history.getByRole("button", { name: "Restore from archive", exact: true }).click();
    await history.getByRole("button", { name: "Show active", exact: true }).click();
    await expect(history.getByRole("button", { name: /Preserved conversation/ })).toBeVisible();
  });
}

test("copy reports denied clipboard permission", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => { throw new Error("denied"); } } }));
  await mockChat(page);
  await page.goto("/task-chat?chat=chat_fixture&group=my_chats");
  await page.getByRole("button", { name: "Restore access", exact: true }).click();
  await page.getByRole("button", { name: "Copy response", exact: true }).click();
  await expect(page.getByText("Clipboard access was denied.", { exact: false })).toBeVisible();
});

for (const width of [1280, 390]) {
  test(`original attachments upload, survive rejection and return in history at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const control = await mockChat(page);
    await page.goto("/task-chat?chat=chat_fixture&group=my_chats");
    await page.getByRole("button", { name: "Restore access", exact: true }).click();
    await page.locator('input[type="file"]').setInputFiles([
      { name: "notes.md", mimeType: "text/markdown", buffer: Buffer.from("# Original") },
      { name: "movie.mp4", mimeType: "video/mp4", buffer: Buffer.from("video-original") },
      { name: "bundle.zip", mimeType: "application/zip", buffer: Buffer.from("PKoriginal") },
    ]);
    const draftFiles = page.getByLabel("Draft attachments");
    await expect(draftFiles.getByText("Ready", { exact: true })).toHaveCount(3);
    control.rejectSend = true;
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText("The request was rejected. Your files were kept.")).toBeVisible();
    await expect(draftFiles.getByText("Ready", { exact: true })).toHaveCount(3);
    control.rejectSend = false;
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByLabel("Message attachments").getByRole("link")).toHaveCount(3);
    expect(control.sent.at(-1)?.attachments).toEqual(control.sent[0].attachments);
    expect((control.sent[0].input as Array<{ text: string }>)[0].text).toBe("");
    await page.screenshot({ path: `/tmp/pritha-chat-attachments-${width}.png`, fullPage: true });
    await page.reload();
    await expect(page.getByLabel("Message attachments").getByRole("link")).toHaveCount(3);
  });
}

test("upload retry, pasted images and attachment-only new chats", async ({ page }) => {
  const control = await mockChat(page);
  await page.goto("/task-chat?chat=chat_fixture&group=my_chats");
  await page.getByRole("button", { name: "Restore access", exact: true }).click();
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  control.failUpload = true;
  await page.locator('input[type="file"]').setInputFiles({ name: "note.txt", mimeType: "text/plain", buffer: Buffer.from("original") });
  await page.getByRole("button", { name: "Retry upload", exact: true }).click();
  await expect(page.getByLabel("Draft attachments").getByText("Ready", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Remove note.txt", exact: true }).click();
  await page.locator(".codex-composer textarea").evaluate(el => {
    const clipboard = new DataTransfer();
    clipboard.items.add(new File([new Uint8Array([137,80,78,71])], "pasted.png", { type: "image/png" }));
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }));
  });
  await expect(page.getByLabel("Draft attachments").getByRole("img", { name: "pasted.png" })).toBeVisible();
  await page.locator(".codex-composer").evaluate(el => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["audio-original"], "dropped.mp3", { type: "audio/mpeg" }));
    el.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true }));
  });
  await expect(page.getByLabel("Draft attachments").getByText("Ready", { exact: true })).toHaveCount(2);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByLabel("Message attachments").getByRole("link")).toHaveCount(2);
  expect(control.sent[0].initialTurn).toBeTruthy();
});

test("isolated real upload route preserves an original larger than the default proxy limit", async ({ request }) => {
  test.skip(process.env.PRITHA_INSTANCE_ID !== "chat-evolution-test", "Only run against the explicitly isolated test instance.");
  const health = await (await request.get("/api/health")).json();
  expect(health.instance.id).toBe("chat-evolution-test");
  expect(health.instance.role).toBe("developer");
  const id = randomUUID();
  const original = Buffer.alloc(12 * 1024 * 1024, 127);
  const url = `/api/codex-chat/v1/attachments/${id}`;
  const upload = await request.put(url, { headers: { "Content-Type": "application/octet-stream", "X-Attachment-Name": "original.bin" }, data: original });
  expect(upload.status()).toBe(201);
  expect((await upload.json()).data.size).toBe(original.length);
  const download = await request.get(url);
  expect(download.status()).toBe(200);
  expect(download.headers()["x-content-type-options"]).toBe("nosniff");
  expect(await download.body()).toEqual(original);
});

test("earlier history remains readable after a failed page and a refresh", async ({ page }) => {
  await mockChat(page, true);
  const now = "2026-09-05T00:00:00Z";
  let failOlder = true;
  const turn = (id: string) => ({ turnId: id, status: "completed", startedAt: id === "old" ? "2026-09-01T00:00:00Z" : now, userMessage: { markdown: `${id} question` }, items: [{ id, kind: "assistant_message", status: "completed", message: { markdown: `${id} answer`, status: "completed" } }] });
  await page.route("**/api/codex-chat/v1/threads/chat_fixture/history?**", async route => {
    const earlier = new URL(route.request().url()).searchParams.has("cursor");
    if (earlier && failOlder) { failOlder = false; return route.fulfill({ status: 503, json: { apiVersion: "1", error: { code: "history_unavailable", requestId: "earlier", message: "Earlier history is temporarily unavailable.", retryable: true } } }); }
    await route.fulfill({ json: { apiVersion: "1", requestId: "page", data: { data: [turn(earlier ? "old" : "recent")], olderCursor: earlier ? null : "older-fixture" } } });
  });
  await page.goto("/task-chat?chat=chat_fixture");
  await expect(page.getByText("recent answer", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Load earlier messages" }).click();
  await expect(page.getByText("Earlier history is temporarily unavailable.", { exact: true })).toBeVisible();
  await expect(page.getByText("recent answer", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Load earlier messages" }).click();
  await expect(page.getByText("old answer", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Load earlier messages" })).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByText("old answer", { exact: true })).toBeVisible();
  await expect(page.getByText("recent answer", { exact: true })).toBeVisible();
});

for (const width of [1280, 390]) {
  test(`local report links stay safe without agent controls at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await mockChat(page, true);
    await page.route("**/api/codex-chat/v1/threads/chat_fixture/history?**", route => route.fulfill({ json: { apiVersion: "1", requestId: "fixture", data: { data: [{ turnId: "links", status: "completed", userMessage: { markdown: "Show the report" }, items: [{ id: "links", kind: "assistant_message", status: "completed", message: { markdown: "[Handoff](/Users/<user>/Pritha-state/agents/reports/handoff.md) and [README](./README.md)", status: "completed" } }], pendingRequestIds: [] }], olderCursor: null } } }));
    await page.goto("/task-chat?chat=chat_fixture&group=my_chats");
    await expect(page.locator(".codex-markdown code[title='Handoff']")).toBeVisible();
    await expect(page.locator('a[href*="/Users/"]')).toHaveCount(0);
    await expect(page.locator(".codex-delivery-panel, .codex-operation-decisions")).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2)).toBeTruthy();
  });
}

for (const width of [390, 1280]) test(`bounded history reveals details and copies complete Unicode at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 850 });
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { (window as unknown as { copiedText: string }).copiedText = text; } } }));
  await mockChat(page, true);
  const chunks = Array.from({ length: 4 }, (_, i) => `Part ${i}\n\n${"Complete 🙂 answer\n\n".repeat(500)}`), original = chunks.join("");
  let itemReads = 0, failContent = true;
  const row = { turnId: "bounded", status: "completed", userMessage: { id: "u", markdown: "Question" }, items: [{ id: "a", kind: "assistant_message", message: { id: "a", markdown: "Short preview", contentRef: "part0" } }], history: { itemsRef: "items", itemsState: "not_loaded", sourceMode: "native" }, pendingRequestIds: [] };
  await page.route("**/api/codex-chat/v1/threads/chat_fixture/history**", async route => {
    const url = new URL(route.request().url());
    let data: unknown;
    if (url.pathname.endsWith("/content")) {
      if (failContent) { failContent = false; return route.fulfill({ status: 503, json: { apiVersion: "1", error: { requestId: "failed", code: "history_unavailable", message: "Details temporarily unavailable.", retryable: true } } }); }
      const index = Number(url.searchParams.get("cursor")!.slice(4));
      const complete = index === chunks.length - 1;
      data = { text: chunks[index], nextCursor: complete ? null : `part${index + 1}`, complete };
    } else if (url.pathname.endsWith("/items")) { if (url.searchParams.get("view") !== "activity") itemReads++; data = { data: url.searchParams.get("view") === "activity" ? [] : row.items, nextCursor: null }; }
    else data = { data: [row], olderCursor: null };
    return route.fulfill({ json: { apiVersion: "1", requestId: "bounded", data } });
  });
  await page.goto("/task-chat?chat=chat_fixture&group=my_chats");
  await expect(page.getByText("Short preview", { exact: true })).toBeVisible();
  expect(itemReads).toBe(0);
  await expect(page.getByRole("button", { name: /Read original text|Read more text/i })).toHaveCount(0);
  await expect(page.getByText("Details temporarily unavailable.", { exact: false })).toBeVisible();
  await expect(page.getByText("Short preview", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Copy response", exact: true }).click();
  await expect(page.getByText("Copied", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Copy response", exact: true })).toHaveAttribute("aria-busy", "false");
  expect(await page.evaluate(() => (window as unknown as { copiedText: string }).copiedText)).toBe(original);
  expect(itemReads).toBe(1);
  await page.getByRole("button", { name: "Retry loading text", exact: true }).click();
  await expect(page.getByText("Short preview", { exact: true })).toHaveCount(0);
  await expect(page.locator(".codex-history-text").filter({ hasText: "Part 0" })).toBeVisible();
  // Newly appended text must not pull the composer outside the viewport.
  const composer = await page.locator(".codex-composer").boundingBox();
  expect(composer).not.toBeNull();
  expect(composer!.y + composer!.height).toBeLessThanOrEqual(852);
  await expect(page.getByRole("region", { name: "Activity", exact: true })).toHaveCount(0);
  expect(itemReads).toBeGreaterThanOrEqual(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("history arriving after the former 12 second timeout remains usable", async ({ page }) => {
  test.setTimeout(25000);
  const control = await mockChat(page, true);
  await page.route("**/api/codex-chat/v1/threads/chat_fixture/history?**", async route => {
    await new Promise(resolve => setTimeout(resolve, 13000));
    await route.fulfill({ json: { apiVersion: "1", requestId: "slow", data: { data: [{ turnId: "slow", status: "completed", userMessage: { markdown: "Slow question" }, items: [{ id: "a", kind: "assistant_message", message: { markdown: "Arrived safely" } }], pendingRequestIds: [] }], olderCursor: null } } });
  });
  await page.goto("/task-chat?chat=chat_fixture&group=my_chats");
  await expect(page.getByText("Still loading history…", { exact: false })).toBeVisible({ timeout: 6000 });
  await expect(page.getByText("Arrived safely", { exact: true })).toBeVisible({ timeout: 16000 });
  expect(control.sent).toHaveLength(0);
});

test("mobile recent page fits five seconds with modeled 1 Mbps and 300 ms latency", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 850 });
  await mockChat(page, true);
  const rows = Array.from({ length: 20 }, (_, i) => ({ turnId: `mobile${i}`, status: "completed", userMessage: { markdown: `Question ${i} ${"text ".repeat(750)}` }, items: [{ id: `a${i}`, kind: "assistant_message", message: { markdown: `Answer ${i} ${"text ".repeat(750)}` } }], history: { itemsRef: `items${i}`, itemsState: "not_loaded", sourceMode: "native" }, pendingRequestIds: [] }));
  const body = JSON.stringify({ apiVersion: "1", requestId: "mobile", data: { data: rows, olderCursor: "older" } });
  expect(Buffer.byteLength(body)).toBeLessThan(256 * 1024);
  let started = 0;
  await page.route("**/api/codex-chat/v1/threads/chat_fixture/history?**", async route => {
    started = Date.now();
    await new Promise(resolve => setTimeout(resolve, 300 + Math.ceil(Buffer.byteLength(body) * 8 / 1000)));
    await route.fulfill({ contentType: "application/json", body });
  });
  await page.goto("/task-chat?chat=chat_fixture&group=my_chats");
  await expect(page.getByText(/^Answer 19 /)).toBeVisible();
  expect(started).toBeGreaterThan(0);
  expect(Date.now() - started).toBeLessThan(5000);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("isolated candidate serves health, Task Chat, Codex alias and every referenced JS chunk", async ({ request }) => {
  const health = await request.get("/api/health");
  expect(health.ok()).toBe(true);
  expect(await health.json()).toMatchObject({ schema: "pritha-control-center-health-v2", service: "pritha-control-center", status: "ready", ok: true });
  const chunks = new Set<string>();
  for (const route of ["/task-chat", "/codex"]) {
    const response = await request.get(route);
    expect(response.ok()).toBe(true);
    const html = await response.text();
    for (const match of html.matchAll(/src="([^" ]*\/_next\/static\/[^" ]+\.js[^" ]*)"/g)) chunks.add(match[1].replaceAll("&amp;", "&"));
  }
  expect(chunks.size).toBeGreaterThan(0);
  for (const chunk of chunks) {
    const response = await request.get(chunk);
    expect(response.ok()).toBe(true);
    expect(response.headers()["content-type"]).toMatch(/javascript/);
    expect((await response.body()).length).toBeGreaterThan(20);
  }
});

for (const width of [1280, 390]) for (const history of [false, true]) test(`response icons and latest activity at ${width}px (${history ? "history" : "live"})`, async ({ page }, testInfo) => {
  await page.setViewportSize({width,height:850});
  await page.addInitScript(() => Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async(text:string)=>{(window as any).copiedText=text;}}}));
  await mockChat(page,true);
  const actions:any[]=Array.from({length:12},(_,i)=>({id:`action_${i+1}`,kind:"command",status:"completed",commandPreview:`Action ${i+1}`,outputPreview:null,exitCode:0}));
  actions[10]={id:"action_11",kind:"assistant_message",status:"completed",message:{id:"action_11",phase:"commentary",markdown:"I am checking the result for you.",status:"completed",role:"assistant"}};
  const answer={id:"answer_complete",kind:"assistant_message",status:"completed",message:{id:"answer_complete",markdown:"Answer complete",status:"completed",role:"assistant",createdAt:new Date().toISOString()}};
  const row:any={turnId:"turn_activity",status:"completed",userMessage:{id:"user",markdown:"Run the activity fixture",role:"user",status:"completed"},items:history?[answer]:[...actions,answer],pendingRequestIds:[],startedAt:new Date().toISOString(),...(history?{history:{itemsRef:"recent_actions",itemsState:"not_loaded",sourceMode:"native"}}:{})};
  const reads:string[]=[];
  await page.route("**/threads/chat_fixture/history**",route=>{
    const url=new URL(route.request().url());let data:any;
    if(url.pathname.endsWith("/items")){
      if(url.searchParams.get("view")==="activity"){
        const cursor=url.searchParams.get("cursor")!;reads.push(cursor);
        const end=cursor==="recent_actions"?12:Number(cursor.slice(6));const start=Math.max(0,end-5);
        data={data:actions.slice(start,end).reverse(),nextCursor:start?`older_${start}`:null};
      }else data={data:[actions[10],answer],nextCursor:null};
    }else data={data:[row],olderCursor:null,newerCursor:null,hasOlder:false,hasNewer:false,completeness:"captured-from-creation"};
    return route.fulfill({json:{apiVersion:"1",requestId:"activity-fixture",data}});
  });
  await page.goto("/task-chat?group=my_chats&chat=chat_fixture");
  const feed=page.getByRole("region",{name:"Activity",exact:true});
  await expect(feed.locator('[data-activity-id="action_12"]')).toBeVisible();
  await expect(feed.locator('[data-activity-id="action_7"]')).toHaveCount(0);
  await expect.poll(async()=>{
    const latestBounds=await feed.locator('[data-activity-id="action_12"]').boundingBox();
    const transcriptBounds=await page.locator(".codex-transcript").boundingBox();
    return latestBounds!.y+latestBounds!.height <= transcriptBounds!.y+transcriptBounds!.height+1;
  }).toBe(true);
  await expect(feed.getByText("Action 12",{exact:true})).toHaveCount(0);
  await expect(feed.getByText("I am checking the result for you.",{exact:true})).toBeVisible();
  await expect(page.locator('.codex-assistant-message').getByText("I am checking the result for you.",{exact:true})).toHaveCount(0);
  const latestAction=feed.locator('[data-activity-id="action_12"]');
  await expect(latestAction.getByText("Command · completed",{exact:true})).toBeVisible();
  await latestAction.getByText("Details",{exact:true}).click();
  await expect(latestAction.getByText("Action 12",{exact:true})).toBeVisible();
  await latestAction.getByText("Details",{exact:true}).click();
  await expect(latestAction.getByText("Action 12",{exact:true})).toHaveCount(0);
  await page.screenshot({path:testInfo.outputPath("latest-activity.png"),fullPage:true});
  const copy=page.getByRole("button",{name:"Copy response",exact:true});
  await expect(copy).toBeVisible();await expect(copy).toHaveText("");await expect(copy.locator("svg")).toHaveCount(1);
  await copy.click();await expect.poll(()=>page.evaluate(()=>(window as any).copiedText)).toBe("I am checking the result for you.\n\nAnswer complete");
  await expect(page.getByText("Copied",{exact:true})).toHaveCount(0);
  if(history) { expect(reads.length).toBeGreaterThan(0); expect(reads.every(cursor=>cursor==="recent_actions")).toBe(true); }
  await feed.getByRole("button",{name:/Show earlier actions/}).click();
  await expect(feed.locator('[data-activity-id="action_3"]')).toBeVisible();
  const early=await feed.locator('[data-activity-id="action_3"]').boundingBox(),latest=await feed.locator('[data-activity-id="action_12"]').boundingBox();
  expect(early!.y).toBeLessThan(latest!.y);
  await feed.getByRole("button",{name:/Show earlier actions/}).click();
  await expect(feed.locator('[data-activity-id="action_1"]')).toBeAttached();
  await expect(feed.getByRole("button",{name:/Show earlier actions/})).toHaveCount(0);
  await page.screenshot({path:testInfo.outputPath("response-activity.png"),fullPage:true});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  row.status="in_progress";await page.reload();
  await expect(page.getByText("Answer complete",{exact:true})).toBeVisible();
  await expect(copy).toHaveCount(0);
});


test("task budget stays hidden until exhausted and collapses into a warning",async({page})=>{
  await mockChat(page,true);
  let goal:any={availability:"available",status:"active",objective:"Finish the fixture",tokensUsed:30,tokenBudget:50,revision:"goal-1",pendingRequest:null};
  const changes:any[]=[];
  await page.route("**/threads/chat_fixture/goal",route=>{
    if(route.request().method()==="POST") {changes.push(route.request().postDataJSON());goal={...goal,status:"active",tokenBudget:150,revision:"goal-2"};}
    return route.fulfill({json:{apiVersion:"1",requestId:"goal-fixture",data:goal}});
  });
  for(const state of [{availability:"none"},{availability:"unsupported"},{status:"active"},{status:"paused"},{status:"blocked"},{status:"usageLimited"},{status:"complete",tokensUsed:70}]){
    goal={...goal,availability:"available",tokensUsed:30,status:"active",...state};
    const read=page.waitForResponse(response=>response.url().endsWith("/goal"));
    await page.goto("/task-chat?group=my_chats&chat=chat_fixture");await read;
    await expect(page.getByText("Task budget",{exact:true})).toHaveCount(0);
  }
  goal={...goal,status:"budgetLimited",tokensUsed:70};
  await page.reload();
  const panel=page.locator(".codex-goal-panel");await expect(panel).toContainText("Budget exhausted");
  await expect(panel).not.toHaveAttribute("open","");
  await panel.locator("summary").click();
  await panel.getByLabel("Tokens",{exact:true}).fill("100");
  await panel.getByRole("button",{name:"Apply budget",exact:true}).click();
  await expect(panel).toHaveCount(0);
  expect(changes).toHaveLength(1);expect(changes[0]).toMatchObject({mode:"add",tokens:100,expectedRevision:"goal-1"});
});

test("background activity cannot cancel the initial chat history load", async ({ page }) => {
  await mockChat(page, true);
  let releaseDetail!: () => void, metadataStarted!: () => void;
  const detailPending = new Promise<void>(resolve => { releaseDetail = resolve; });
  const started = new Promise<void>(resolve => { metadataStarted = resolve; });
  let detailReads = 0, listReads = 0;
  let activityListStarted!: () => void;
  const firstList = new Promise<void>(resolve => { activityListStarted = resolve; });
  // An early activity update and startup each refresh the current list.
  await page.route("**/api/health", async route => { await firstList; await route.continue(); });
  await page.route("**/threads?**", async route => { listReads += 1; activityListStarted(); await route.fallback(); });
  await page.route("**/threads/chat_fixture", async route => {
    detailReads += 1;
    if (detailReads === 1) { metadataStarted(); await detailPending; }
    await route.fallback();
  });
  await page.route("**/activity/stream?**", async route => {
    await started;
    await route.fulfill({ contentType: "text/event-stream", body: 'event: activity\ndata: {"cursor":1,"changed":["chat_fixture"],"admissionEnabled":true}\n\n' });
  });
  await page.goto("/task-chat?chat=chat_fixture&group=my_chats");
  try {
    await expect.poll(() => listReads).toBeGreaterThanOrEqual(2);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(detailReads).toBe(1);
  } finally { releaseDetail(); }
  await expect(page.getByText("Original answer", { exact: true })).toBeVisible();
  await expect(page.getByText("History did not load", { exact: true })).toHaveCount(0);
});

test("Activity renews expired positions, preserves messages and keeps technical text inside Details",async({page})=>{
  await mockChat(page,true);
  let readExpired=false, unavailable=false, contentReads=0;
  const requests:string[]=[];
  const answer:any={id:"answer",kind:"assistant_message",status:"completed",message:{id:"answer",role:"assistant",markdown:"Final answer remains here.",status:"completed"}};
  const progress:any={id:"progress",kind:"assistant_message",status:"completed",message:{id:"progress",role:"assistant",phase:"commentary",markdown:"Progress stays visible.",status:"completed"}};
  const command:any={id:"command",kind:"command",status:"failed",commandPreview:"node hidden_command",outputPreview:null,contentRef:"command_body"};
  const row:any={turnId:"turn_recovery",status:"completed",userMessage:{id:"user",role:"user",markdown:"Keep this request.",status:"completed"},items:[answer],pendingRequestIds:[],startedAt:new Date().toISOString(),history:{itemsRef:"expired_tail",itemsState:"not_loaded"}};
  await page.route("**/threads/chat_fixture/history**",route=>{
    const url=new URL(route.request().url());
    if(url.pathname.endsWith('/content')){contentReads++;return route.fulfill({json:{apiVersion:"1",requestId:"body",data:{text:"node hidden_command\n\nComplete command output.",nextCursor:null,complete:true}}});}
    if(url.pathname.endsWith('/items')){
      const ref=url.searchParams.get('cursor')!;requests.push(ref);
      if(ref!=="fresh_tail" || unavailable){readExpired=true;return route.fulfill({status:409,json:{apiVersion:"1",error:{code:"history_cursor_expired",message:"This history position has expired. Reload recent messages; displayed text is preserved.",retryable:true,requestId:"expired"}}});}
      return route.fulfill({json:{apiVersion:"1",requestId:"activity",data:{data:[command,progress],nextCursor:"expired_earlier"}}});
    }
    return route.fulfill({json:{apiVersion:"1",requestId:"history",data:{data:[{...row,history:{...row.history,itemsRef:readExpired?"fresh_tail":"expired_tail"}}],olderCursor:null}}});
  });
  await page.goto('/task-chat?group=my_chats&chat=chat_fixture');
  const feed=page.getByRole('region',{name:'Activity',exact:true}),draft=page.getByRole('textbox',{name:'Message Pritha',exact:true});
  await expect(feed.getByText('Progress stays visible.',{exact:true})).toBeVisible();
  await expect(page.getByText('Final answer remains here.',{exact:true})).toBeVisible();
  await expect(feed.getByText('Command · failed',{exact:true})).toBeVisible();
  expect(contentReads).toBe(0);
  await expect(feed.getByText('node hidden_command',{exact:true})).toHaveCount(0);
  const entry=feed.locator('[data-activity-id="command"]');
  await entry.getByText('Details',{exact:true}).click();
  await expect(entry).toContainText('Complete command output.');expect(contentReads).toBe(1);
  await entry.getByText('Details',{exact:true}).click();
  await expect(entry.getByText('Complete command output.',{exact:false})).toHaveCount(0);
  await draft.fill('Preserve my next message.');
  unavailable=true;const before=requests.length;
  await feed.getByRole('button',{name:/Show earlier actions/}).click();
  await expect(feed.getByText('Activity could not be refreshed. Your messages are still available.',{exact:false})).toBeVisible();
  expect(requests.length-before).toBeLessThanOrEqual(3);
  await expect(feed.getByText('Progress stays visible.',{exact:true})).toBeVisible();
  await expect(page.getByText('This history position has expired.',{exact:false})).toHaveCount(0);
  await expect(draft).toHaveValue('Preserve my next message.');
  unavailable=false;await feed.getByRole('button',{name:'Retry activity',exact:true}).click();
  await expect(feed.getByRole('button',{name:'Retry activity',exact:true})).toHaveCount(0);
  await expect(feed.locator('.codex-activity-entry')).toHaveCount(2);
  await expect(draft).toHaveValue('Preserve my next message.');
});


for (const width of [390, 1280]) test(`activity pagination survives background refresh at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 850 });
  await mockChat(page, true);
  const actions = Array.from({ length: 12 }, (_, i) => ({ id: `action_${i + 1}`, kind: "command", status: "completed", commandPreview: `Action ${i + 1}`, outputPreview: null, exitCode: 0 }));
  const row = { turnId: "turn_priority", status: "completed", userMessage: { id: "user", markdown: "Read the earlier actions", role: "user", status: "completed" }, items: [], pendingRequestIds: [], startedAt: new Date().toISOString(), history: { itemsRef: "recent_actions", itemsState: "not_loaded", sourceMode: "native" } };
  let holdTail = false, holdOlder = true, historyReads = 0;
  const tailRoutes: Route[] = [], olderRoutes: Route[] = [], reads: string[] = [];
  const reply = (route: Route, cursor: string) => {
    const end = cursor === "recent_actions" ? 12 : Number(cursor.slice(6)), start = Math.max(0, end - 5);
    return route.fulfill({ json: { apiVersion: "1", requestId: "activity-priority", data: { data: actions.slice(start, end).reverse(), nextCursor: start ? `older_${start}` : null } } });
  };
  await page.route("**/threads/chat_fixture/history**", route => {
    const url = new URL(route.request().url());
    if (!url.pathname.endsWith("/items")) {
      historyReads++;
      return route.fulfill({ json: { apiVersion: "1", requestId: "activity-history", data: { data: [row], olderCursor: null } } });
    }
    const cursor = url.searchParams.get("cursor")!;
    reads.push(cursor);
    if (cursor === "recent_actions" && holdTail) { tailRoutes.push(route); return; }
    if (cursor === "older_7" && holdOlder) { olderRoutes.push(route); return; }
    return reply(route, cursor);
  });
  const refresh = () => page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.goto("/task-chat?group=my_chats&chat=chat_fixture");
  const feed = page.getByRole("region", { name: "Activity", exact: true });
  const earlier = feed.getByRole("button", { name: /Show earlier actions/ });
  await expect(feed.locator('[data-activity-id="action_12"]')).toBeVisible();
  holdTail = true;
  await refresh();
  await expect.poll(() => tailRoutes.length).toBe(1);
  await expect(earlier).toBeEnabled();
  await earlier.click();
  await expect.poll(() => olderRoutes.length).toBe(1);
  const tailReads = reads.filter(cursor => cursor === "recent_actions").length;
  const beforeRefresh = historyReads;
  await refresh();
  await expect.poll(() => historyReads).toBeGreaterThan(beforeRefresh);
  // Finishing a superseded tail and refreshing the turn must preserve the selected page.
  await reply(tailRoutes.shift()!, "recent_actions");
  holdTail = false;
  holdOlder = false;
  await reply(olderRoutes.shift()!, "older_7");
  await expect(feed.locator('[data-activity-id="action_3"]')).toBeAttached();
  await expect.poll(() => reads.filter(cursor => cursor === "recent_actions").length).toBeGreaterThan(tailReads);
  await expect(earlier).toBeEnabled();
  await earlier.click();
  await expect(feed.locator('[data-activity-id="action_1"]')).toBeAttached();
  await expect(earlier).toHaveCount(0);
  const completedTailReads = reads.filter(cursor => cursor === "recent_actions").length;
  await refresh();
  await expect.poll(() => reads.filter(cursor => cursor === "recent_actions").length).toBeGreaterThan(completedTailReads);
  await expect(feed.locator('[data-activity-id="action_1"]')).toBeAttached();
  await expect(earlier).toHaveCount(0);
  expect(reads.filter(cursor => cursor === "older_7")).toHaveLength(1);
  expect(reads.filter(cursor => cursor === "older_2")).toHaveLength(1);
});
