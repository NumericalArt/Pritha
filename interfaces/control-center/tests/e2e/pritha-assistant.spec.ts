import { expect, test } from "@playwright/test";

test("Page Help reloads its own route and sends only its own conversation", async ({ page }) => {
  const shared = { id: "shared", provider: "openrouter", model: "fixture/shared", source: "entered" };
  const assigned = { id: "help.page:fixture", provider: "openai", model: "gpt-4.1-mini", transport: "responses", source: "assignment" };
  const routeChoice = { connectorId: assigned.provider, transport: assigned.transport, modelId: assigned.model };
  let saved = false;
  const questions: unknown[] = [];
  await page.addInitScript(() => localStorage.setItem("pritha.assistant.conversation.v1", JSON.stringify({
    id: "shared", messages: [{ role: "user", content: "private-direct-conversation" }],
  })));
  await page.route("**/api/task-runtime/assignments*", async route => {
    const request = route.request(), params = new URL(request.url()).searchParams;
    if (params.get("models") === "help.page") {
      expect(params.get("provider")).toBe("openai");
      return route.fulfill({ json: { ok: true, data: { models: [{ id: "gpt-4.1" }, { id: assigned.model }] } } });
    }
    if (request.method() === "POST") {
      expect(request.postDataJSON()).toEqual({ expectedRevision: 0, function: "help.page", route: routeChoice });
      saved = true;
    }
    return route.fulfill({ json: { ok: true, data: { revision: Number(saved), taskChat: null, summary: null, helpPage: saved ? routeChoice : null,
      projectVerified: true, rules: { global: "ask", project: "inherit" }, effective: { mode: "ask", source: "global", version: 0 } } } });
  });
  await page.route("**/api/pritha-assistant", async route => {
    const request = route.request(), fromPage = request.headers()["x-pritha-function"] === "help.page";
    if (request.method() === "GET") return route.fulfill({ json: { connection: fromPage && saved ? assigned : shared } });
    expect(fromPage).toBe(true);
    questions.push(request.postDataJSON());
    return route.fulfill({ json: { text: "Open Providers." } });
  });
  await page.goto("/settings#providers");
  const form = page.locator("section.function-assignments:visible");
  await form.getByLabel("Page Help provider").selectOption("openai");
  await form.getByLabel("Page Help transport").selectOption("responses");
  await form.getByLabel("Page Help model").selectOption(assigned.model);
  await form.getByRole("button", { name: "Save Page Help assignment" }).click();
  await expect(form.getByRole("button", { name: "Reverify Page Help assignment" })).toBeVisible();
  await page.reload();
  await expect(form.getByLabel("Page Help model")).toHaveValue(assigned.model);
  await expect(form.getByLabel("Page Help transport")).toHaveValue("responses");
  await page.getByRole("button", { name: "Help", exact: true }).click();
  const dialog = page.getByRole("dialog"), log = dialog.getByRole("log", { name: "Assistant replies" });
  await expect(dialog.getByText("OpenAI · Responses API · gpt-4.1-mini")).toBeVisible();
  await expect(log.locator("article")).toHaveCount(0);
  await dialog.getByLabel("Ask your assistant").fill("Where can I change Page Help?");
  await dialog.getByRole("button", { name: "Ask assistant" }).click();
  await expect(log).toContainText("Open Providers.");
  expect(questions).toEqual([{ action: "ask", connectionId: assigned.id, screen: "settings", messages: [{ role: "user", content: "Where can I change Page Help?" }] }]);
  await page.reload();
  await page.getByRole("button", { name: "Help", exact: true }).click();
  await expect(log.getByText("Open Providers.")).toHaveCount(1);
  await page.goto("/task-chat/direct?connect=help");
  await expect(page.getByRole("log", { name: "Assistant replies" })).toHaveText(/private-direct-conversation/);
  await expect(page.getByRole("log", { name: "Assistant replies" })).not.toContainText("Open Providers.");
  expect(questions).toHaveLength(1);
});

test("Connect & Chat saves its own destination and transcript alongside an existing Help assignment", async ({ page }) => {
  const help = { id: "help.page:existing", source: "assignment", provider: "neuraldeep", transport: "chat-completions", model: "help-model" };
  const direct = { id: "text.direct:new", source: "assignment", provider: "openai", transport: "responses", model: "direct-model" };
  const routeOf = (c: typeof direct) => ({ connectorId: c.provider, transport: c.transport, modelId: c.model });
  let pinned = false, revision = 4;
  const sent: { scope: string; input: unknown }[] = [];
  await page.addInitScript(id => localStorage.setItem("pritha.help.page.conversation.v1", JSON.stringify({
    id, messages: [{ role: "user", content: "help-only question" }, { role: "assistant", content: "help-only answer" }],
  })), help.id);
  await page.route("**/api/task-runtime/assignments*", async route => {
    const req = route.request(), params = new URL(req.url()).searchParams;
    if (params.has("models")) return route.fulfill({ json: { ok: true, data: { models: [
      { id: params.get("models") === "help.page" ? help.model : direct.model },
    ] } } });
    if (req.method() === "POST") {
      expect(req.postDataJSON()).toEqual({ expectedRevision: revision, function: "text.direct", route: pinned ? null : routeOf(direct) });
      pinned = !pinned; revision++;
    }
    return route.fulfill({ json: { ok: true, data: { revision, taskChat: null, summary: null,
      helpPage: routeOf(help), textDirect: pinned ? routeOf(direct) : null,
      projectVerified: true, rules: { global: "ask", project: "inherit" }, effective: { mode: "ask", source: "global", version: 0 } } } });
  });
  await page.route("**/api/pritha-assistant", async route => {
    const req = route.request(), scope = req.headers()["x-pritha-function"];
    if (req.method() === "GET") return route.fulfill({ json: { connection: scope === "help.page" ? help : scope === "text.direct" && pinned ? direct : null } });
    sent.push({ scope, input: req.postDataJSON() });
    return route.fulfill({ json: { text: "direct-only answer" } });
  });
  await page.goto("/settings#providers");
  const form = page.locator("section.function-assignments:visible");
  await form.getByLabel("Connect & Chat provider").selectOption("openai");
  await form.getByLabel("Connect & Chat transport").selectOption("responses");
  await form.getByLabel("Connect & Chat model").selectOption(direct.model);
  await form.getByRole("button", { name: "Save Connect & Chat assignment" }).click();
  await expect(form.getByRole("button", { name: "Reverify Connect & Chat assignment" })).toBeVisible();
  await page.reload();
  await expect(form.getByLabel("Connect & Chat transport")).toHaveValue("responses");
  await expect(form.getByLabel("Connect & Chat model")).toHaveValue(direct.model);
  await expect(form.getByLabel("Page Help model")).toHaveValue(help.model);
  await page.goto("/task-chat/direct");
  const chat = page.getByRole("form", { name: "Direct chat", exact: true }), log = chat.getByRole("log");
  await expect(chat.getByText("OpenAI · Responses API · direct-model")).toBeVisible();
  await expect(log.locator("article")).toHaveCount(0);
  await chat.getByLabel("Message", { exact: true }).fill("direct-only question");
  await chat.getByRole("button", { name: "Send", exact: true }).click();
  await expect(log.getByText("direct-only answer")).toHaveCount(1);
  await page.reload();
  await expect(log.getByText("direct-only answer")).toHaveCount(1);
  await page.getByRole("button", { name: "Help", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("log").getByText("help-only answer")).toHaveCount(1);
  await expect(dialog.getByRole("log")).not.toContainText("direct-only");
  expect(sent).toEqual([{ scope: "text.direct", input: { action: "ask", connectionId: direct.id, screen: "connect",
    messages: [{ role: "user", content: "direct-only question" }] } }]);
  await page.goto("/settings#providers");
  await form.getByLabel("Connect & Chat provider").selectOption("");
  await form.getByRole("button", { name: "Save Connect & Chat assignment" }).click();
  await expect(form.getByRole("button", { name: "Save Connect & Chat assignment" })).toBeDisabled();
  await page.reload();
  await expect(form.getByLabel("Connect & Chat provider")).toHaveValue("");
  await expect(form.getByLabel("Page Help model")).toHaveValue(help.model);
  await page.goto("/task-chat/direct");
  await expect(page.getByRole("form", { name: "Activate your Pritha assistant" })).toBeVisible();
});

test("opening Pritha starts the offline guide and connects the provider chosen in Help", async ({ page, context }) => {
  const assistantPosts: string[] = [];
  page.on("request", r => {
    if (r.method() === "POST" && new URL(r.url()).pathname === "/api/pritha-assistant") assistantPosts.push(r.url());
  });
  const status = await page.request.get("/api/pritha-assistant");
  expect(status.ok()).toBe(true);
  expect(await status.json()).toEqual({ connection: null });
  await page.goto("/");
  await expect(page).toHaveURL(/\/task-chat\/direct\?connect=help$/);
  await expect(page.getByRole("heading", { name: "Offline setup guide" })).toBeVisible();
  const provider = page.getByRole("combobox", { name: "Assistant provider", exact: true });
  await expect(provider).toHaveValue("openrouter");
  await expect(page.getByLabel("Free models only")).toBeChecked();
  await expect(page.getByRole("button", { name: "Activate assistant" })).toBeDisabled();
  await page.getByRole("button", { name: "Help", exact: true }).click();
  const help = page.getByRole("dialog", { name: "Help for Connect & chat" });
  await context.setOffline(true);
  await help.getByLabel("Setup question").fill("How do I connect Anthropic?");
  await help.getByRole("button", { name: "Ask guide" }).click();
  await expect(help.getByRole("log")).toContainText("Anthropic developer key");
  await context.setOffline(false);
  await help.getByRole("button", { name: "Set up Claude assistant" }).click();
  await expect(help).toHaveCount(0);
  await expect(provider).toHaveValue("claude");
  await expect(page.getByRole("log")).toContainText("How do I connect Anthropic?");
  await page.getByLabel("Assistant API key").fill("fixture-secret");
  await provider.selectOption("neuraldeep");
  await expect(page.getByLabel("Assistant API key")).toHaveValue("");
  await page.getByLabel("Use a key from Settings").check();
  await expect(page.getByLabel("Assistant API key")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Activate assistant" })).toBeEnabled();
  await page.setViewportSize({ width: 390, height: 844 });
  const taskLink = page.getByRole("navigation", { name: "Mobile primary" }).getByRole("link", { name: "Task Chat" });
  await expect(taskLink).not.toHaveAttribute("aria-current", "page");
  expect(assistantPosts).toEqual([]);
  // This isolated Control Center has an empty Settings store. Exercise the
  // shipped activation route without consulting a real provider account.
  await provider.selectOption("openai");
  await page.getByLabel("Use a key from Settings").check();
  await page.getByRole("button", { name: "Activate assistant" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "no usable API key" })).toBeVisible();
  await expect(page.getByLabel("Setup question")).toBeEnabled();
});

test("Help covers each page and preserves a Task Chat draft on a small screen", async ({ page }) => {
  const agents = await (await page.request.get("/api/agents")).json();
  const paths = [
    ["/agents", "Agents"], ["/agents/" + agents.agents[0].id, "Agent details"],
    ["/voice", "Voice"], ["/settings", "Settings"], ["/dev", "Dev"], ["/codex", "Task Chat"],
  ];
  for (const [path, title] of paths) {
    await page.goto(path);
    const trigger = page.getByRole("button", { name: "Help", exact: true });
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "Help for " + title, exact: true });
    await expect(dialog.getByLabel("Setup question")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
  }
  await page.setViewportSize({ width: 320, height: 700 });
  const composer = page.getByLabel("Message Pritha", { exact: true });
  const mobileHelp = page.getByRole("navigation", { name: "Mobile primary" }).getByRole("button", { name: "Help" });
  await expect(mobileHelp).toBeVisible();
  await composer.click();
  await composer.pressSequentially("Keep my unsent draft.");
  await expect(composer).toHaveValue("Keep my unsent draft.");
  await mobileHelp.click();
  const help = page.getByRole("dialog", { name: "Help for Task Chat" });
  await help.getByLabel("Setup question").fill("What can I do on this screen?");
  await help.getByRole("button", { name: "Ask guide" }).click();
  await expect(help.getByRole("log")).toContainText("Queue holds a follow-up");
  const bounds = await help.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(320);
  await help.getByRole("button", { name: "Close Help" }).click();
  await expect(mobileHelp).toBeFocused();
  await expect(composer).toHaveValue("Keep my unsent draft.");
});

test("an activated assistant follows the user between pages, relaunch and Task Chat handoff", async ({ page, context }) => {
  const profile = { id: "fixture-connection", provider: "openrouter", model: "fixture/help:free", source: "entered" };
  let connected = false;
  const screens: string[] = [];
  const taskStarts: string[] = [];
  context.on("request", r => {
    if (r.method() === "POST" && new URL(r.url()).pathname === "/api/codex-chat/v1/threads") taskStarts.push(r.url());
  });
  await context.route("**/api/pritha-assistant", async route => {
    const req = route.request();
    if (req.method() === "GET") return route.fulfill({ json: { connection: connected ? profile : null } });
    const data = req.postDataJSON();
    if (data.action === "activate") {
      expect(data).toEqual({ action: "activate", connectionId: null, provider: "openrouter", key: "fixture-assistant-key", source: "entered", freeOnly: true });
      connected = true;
      return route.fulfill({ json: { connection: profile } });
    }
    expect(data.connectionId).toBe(profile.id);
    if (data.action === "disconnect") { connected = false; return route.fulfill({ json: { connection: null } }); }
    expect(Object.keys(data).sort()).toEqual(["action", "connectionId", "messages", "screen"]);
    expect(data.action).toBe("ask");
    screens.push(data.screen);
    expect(data.messages.map((m: { content: string }) => m.content)).toEqual(screens.length === 1 ?
      ["How do I choose a provider?"] : ["How do I choose a provider?", "Open Providers.", "And where are my agents?"]);
    return route.fulfill({ json: { text: screens.length === 1 ? "Open Providers." : "Open an agent card." } });
  });
  await page.goto("/");
  await page.getByLabel("Assistant API key").fill("fixture-assistant-key");
  await page.getByRole("button", { name: "Activate assistant" }).click();
  await expect(page.getByText("OpenRouter · fixture/help:free")).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Primary", exact: true });
  await nav.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await nav.getByRole("button", { name: "Help" }).click();
  const help = page.getByRole("dialog");
  await help.getByLabel("Ask your assistant").fill("How do I choose a provider?");
  await help.getByRole("button", { name: "Ask assistant" }).click();
  await expect(help.getByRole("log", { name: "Assistant replies" })).toContainText("Open Providers.");
  await help.getByRole("button", { name: "Close Help" }).click();
  await nav.getByRole("link", { name: "Agents", exact: true }).click();
  await expect(page).toHaveURL(/\/agents$/);
  await expect(page.getByRole("heading", { name: "Child Agents", exact: true })).toBeVisible();
  await nav.getByRole("button", { name: "Help" }).click();
  await help.getByLabel("Ask your assistant").fill("And where are my agents?");
  await help.getByRole("button", { name: "Ask assistant" }).click();
  await expect(help.getByRole("log", { name: "Assistant replies" })).toContainText("Open an agent card.");
  expect(screens).toEqual(["settings", "agents"]);
  await page.goto("/");
  await expect(page.getByRole("log", { name: "Assistant replies" })).toContainText("Open an agent card.");
  await page.close();
  const reopened = await context.newPage();
  await reopened.goto("/");
  const chat = reopened.getByRole("form", { name: "Pritha assistant conversation" });
  await expect(chat.getByRole("log")).toContainText("Open Providers.");
  await chat.getByLabel("Ask your assistant").fill("Now read the file.");
  await chat.getByRole("button", { name: "Continue in Task Chat" }).click();
  const composer = reopened.getByLabel("Message Pritha", { exact: true });
  await expect(composer).toHaveValue(/Now read the file\.[\s\S]*Open an agent card\./);
  expect(taskStarts).toEqual([]);
  expect(await reopened.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain("fixture-assistant-key");
  await reopened.getByRole("navigation", { name: "Primary", exact: true }).getByRole("link", { name: "Connect & chat", exact: true }).click();
  await reopened.getByText("Manage connection", { exact: true }).click();
  await reopened.getByRole("button", { name: "Disconnect assistant" }).click();
  await expect(reopened.getByLabel("Assistant API key")).toHaveValue("");
  expect(await reopened.evaluate(() => localStorage.getItem("pritha.assistant.conversation.v1"))).toBeNull();
});
