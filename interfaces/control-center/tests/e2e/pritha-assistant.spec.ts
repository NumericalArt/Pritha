import { expect, test } from "@playwright/test";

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
