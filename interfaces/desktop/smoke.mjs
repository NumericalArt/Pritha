// Exercise the packaged window and its shipped Node binary. Playwright is a
// maintainer dependency in Control Center; the end user's computer needs neither.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

import {createHash} from "node:crypto";
import {issueChildModelConnection,revokeChildModelConnection} from "../../scripts/lib/child-model-broker.mjs";
import {childProviderConfiguration} from "../../scripts/lib/child-provider-configuration.mjs";
import {readAgentCatalog} from "../../scripts/agents-mother/identity.mjs";
import { checkPeerGateway } from "../../tests/helpers/agent-communication-http-check.mjs";
import { prithaAssistantRequest } from "../../scripts/lib/pritha-assistant.mjs";
import { issueFamilyConnection, reviewFamilyGrant, revokeFamilyConnection } from "../../scripts/family-memory/access.mjs";

const require = createRequire(new URL("../control-center/package.json", import.meta.url));
const { _electron: electron } = require("playwright");
const { expect } = require("@playwright/test");
const desktop = path.dirname(fileURLToPath(import.meta.url));
const binaries = { darwin: "mac-" + process.arch + "/Pritha.app/Contents/MacOS/Pritha",
  win32: "win-unpacked/Pritha.exe", linux: "linux-unpacked/pritha" };
const executable = path.resolve(process.argv[2] || path.join(desktop, "out", binaries[process.platform]));
const profile = await realpath(await mkdtemp(path.join(os.tmpdir(), "Pritha Desktop QA ")));
// The GUI and its children must run without a host Node, npm, Git or model CLI.
const emptyPath = path.join(profile, "empty-program-path");
await mkdir(emptyPath);
// A future release in the disposable profile exercises the real release API and
// persistent reminder offline. No executable is downloaded during this smoke.
const releaseCache = path.join(profile, "State", "private", "pritha-updates");
await mkdir(releaseCache, { recursive: true });
const releaseTag = "v99.1.0";
const releaseAsset = { darwin: "Pritha-mac-" + process.arch + ".dmg", linux: "Pritha-linux-x64.deb", win32: "Pritha-win-x64.exe" }[process.platform];
await writeFile(path.join(releaseCache, "check.json"), JSON.stringify({ checkedAt: Date.now(), failed: false,
  release: { tag: releaseTag, notes: "Updated offline search.", assets: [releaseAsset] } }));
const appEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(systemroot|windir|comspec|pathext|temp|tmp|tmpdir|home|userprofile|localappdata|appdata|lang|display|xauthority|xdg_runtime_dir|dbus_session_bus_address)$/i.test(key)));
appEnv.PATH = emptyPath;
// A managed child connects outside Electron. Exercise the installed HTTP boundary
// with an approved synthetic Contract, then revoke its connection before closing.
async function checkChildDictionary(origin) {
  const ctx = { root: path.join(profile, "Workspace"), stateRoot: path.join(profile, "State"), agentParent: path.join(profile, "Agents") };
  const id = "desktop-dictionary-fixture";
  const project = path.join(ctx.agentParent, id);
  const contracts = path.join(ctx.stateRoot, "agents", "contracts");
  const file = path.join(contracts, id + ".md");
  await mkdir(project);
  await mkdir(contracts, { recursive: true });
  await writeFile(path.join(project, "AGENTS.md"), "# Disposable agent\n");
  await writeFile(file, ["---", "id: desktop-dictionary-contract", "type: agent-contract", "agent_id: " + id,
    "status: accepted", "---", "- Agent name: " + id, "- Target folder: " + project, "",
    "## Shared family memory", "", "- Dictionary decision: create", "- Dictionary name: desktop-metrics", "- Dictionary role: curator", ""].join("\n"));
  try {
    const review = reviewFamilyGrant(ctx, id);
    reviewFamilyGrant(ctx, id, review.contractHash);
    const connection = issueFamilyConnection(ctx, id, project, Number(new URL(origin).port));
    const headers = { authorization: "Bearer " + connection.PRITHA_FAMILY_MEMORY_TOKEN, "content-type": "application/json" };
    const search = () => fetch(connection.PRITHA_FAMILY_MEMORY_URL, {
      method: "POST", headers, body: JSON.stringify({ action: "search", query: "accounts" }),
    });
    const connected = await search();
    assert.equal(connected.status, 200);
    assert.deepEqual(await connected.json(), { matches: [] });
    assert.equal((await fetch(origin + "/api/status", { headers })).status, 403);
    revokeFamilyConnection(ctx, id, true);
    assert.equal((await search()).status, 403);
  } finally {
    await rm(file, { force: true });
    await rm(project, { recursive: true, force: true });
  }
}
async function checkChildModel(origin) {
  const ctx={root:path.join(profile,"Workspace"),stateRoot:path.join(profile,"State"),agentParent:path.join(profile,"Agents")};
  const slug="desktop-model-fixture", projectPath=path.join(ctx.agentParent,slug), file=path.join(ctx.stateRoot,"agents","contracts",slug+".md");
  const config=childProviderConfiguration({childModelProvider:"openai",childModelId:"gpt-4.1-mini",childModelConnection:"pritha",childMaxOutputTokens:16});
  const contract=["---","id: desktop-model-contract","type: agent-contract","agent_id: "+slug,"status: accepted","---","- Agent name: "+slug,"- Target folder: "+projectPath,
    "- Child model provider: openai","- Child model ID: gpt-4.1-mini","- Child model connection: pritha","- Child maximum output tokens: 16",""].join("\n");
  await mkdir(path.join(projectPath,"runtime"),{recursive:true});await mkdir(path.dirname(file),{recursive:true});
  await writeFile(path.join(projectPath,"AGENTS.md"),"# Disposable model agent\n");await writeFile(path.join(projectPath,"runtime","provider.json"),JSON.stringify(config));await writeFile(file,contract);
  try {
    const agent=readAgentCatalog({...ctx,fresh:true}).agents.find(a=>a.agentId===slug);
    assert.ok(agent && agent.projectPath===projectPath);
    const binding={...ctx,agentId:agent.id,projectPath,configuration:config,contractHash:createHash("sha256").update(contract).digest("hex"),port:Number(new URL(origin).port)};
    const {PRITHA_CHILD_MODEL_TOKEN:token}=issueChildModelConnection(binding);
    const post=credential=>fetch(origin+"/api/child-model",{method:"POST",headers:{"content-type":"application/json",...(credential?{authorization:"Bearer "+credential}:{})},
      body:JSON.stringify({requestId:"desktop-model-probe-0001",input:{messages:[{role:"user",content:"OK"}]}})});
    assert.equal((await post()).status,403);
    const admitted=await post(token);assert.equal((await admitted.json()).error,"provider_pending_auth","the authorized request reaches the selected provider in the credential-free fixture");
    revokeChildModelConnection(binding);
    const revoked=await post(token);assert.equal(revoked.status,403);assert.equal((await revoked.json()).error,"pritha_connection_revoked");
  } finally {await rm(file,{force:true});await rm(projectPath,{recursive:true,force:true});}
}
let application;
let origin;
try {
  for (const visit of [1, 2]) {
    application = await electron.launch({ executablePath: executable, args: ["--user-data-dir=" + profile],
      timeout: 90_000, env: appEnv });
    assert.equal(await realpath(await application.evaluate(({ app }) => app.getPath("userData"))), profile);
    const page = await application.firstWindow();
    await page.waitForURL(/\/task-chat\/direct\?connect=help$/, { timeout: 240_000, waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "Offline setup guide" }).waitFor();
    if (visit === 1) origin = new URL(page.url()).origin;
    else assert.equal(new URL(page.url()).origin, origin);
    assert.equal((await fetch(origin + "/api/status")).status, 403, "ordinary browsers cannot access the private desktop instance");
    const api = route => page.evaluate(async route => { const r = await fetch(route); return { status: r.status, body: await r.json() }; }, route);
    const savedAssistant = await api("/api/pritha-assistant");
    assert.equal(savedAssistant.status, 200);
    if (visit === 1) assert.equal(savedAssistant.body.connection, null);
    else {
      assert.equal(savedAssistant.body.connection.model, "fixture/help:free");
      await page.getByRole("form", { name: "Pritha assistant conversation" }).getByText("OpenRouter · fixture/help:free").waitFor();
    }
    const health = await api("/api/health");
    assert.equal(health.body.instance.id, "desktop");
    assert.equal(health.body.execution.runtimeReady, true);
    assert.equal((await api("/api/codex-chat/v1/activity")).body.data.admissionEnabled, true);
    assert.deepEqual((await api("/api/agents")).body.agents, []);
    const status = (await api("/api/status")).body;
    assert.equal(status.pritha.status, "ready", "an empty agent catalog permits a ready desktop");
    assert.ok(status.selfTest.memoryStats.documents > 0, "fresh desktop must show the built-in knowledge index");
    assert.equal(status.app.version, "v" + await application.evaluate(({ app }) => app.getVersion()));
    const notice = page.getByRole("region", { name: "Pritha update available" });
    const updates = await api("/api/pritha-release");
    assert.equal(updates.body.release.tag, releaseTag);
    if (visit === 1) {
      await notice.getByRole("button", { name: "Review update" }).click();
      const details = page.getByRole("dialog", { name: "Pritha " + releaseTag });
      await details.getByText("Updated offline search.").waitFor();
      assert.equal(await details.getByRole("link", { name: /Download for/ }).getAttribute("href"),
        "https://github.com/NumericalArt/Pritha/releases/download/" + releaseTag + "/" + releaseAsset);
      await details.getByRole("button", { name: "Remind me tomorrow" }).click();
      await notice.waitFor({ state: "hidden" });
      assert.ok((await api("/api/pritha-release")).body.snoozedUntil > Date.now());
    } else {
      assert.ok(updates.body.snoozedUntil > Date.now());
      assert.equal(await notice.count(), 0);
      await page.getByRole("navigation", { name: "Primary", exact: true }).getByText("Settings", { exact: true }).click();
      const settings = page.getByRole("region", { name: "Pritha updates" });
      await settings.getByRole("button", { name: "View release" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Close release details" }).click();
    }
    if (visit === 1) {
      const runtime = await api("/api/codex-chat/v1/runtime");
      assert.equal(runtime.body.data.connectorId, "local");
      assert.notEqual(runtime.body.data.availability, "ready", "a fresh install must report its unconfigured model");
      const threads = await api("/api/codex-chat/v1/threads?group=my_chats&limit=5");
      assert.equal(threads.status, 200);
      const checked = await page.evaluate(async () => {
        const chunks = new Set();
        for (const pathname of ["/agents", "/voice", "/settings", "/task-chat", "/codex", "/knowledge", "/task-chat/direct", "/dev"]) {
          const response = await fetch(pathname);
          if (!response.ok) throw new Error("Page failed: " + pathname);
          const html = new DOMParser().parseFromString(await response.text(), "text/html");
          const scripts = [...html.querySelectorAll("script[src]")].map(s => new URL(s.getAttribute("src"), location.href))
            .filter(u => u.origin === location.origin && u.pathname.endsWith(".js"));
          if (!scripts.length) throw new Error("Page has no JavaScript: " + pathname);
          for (const u of scripts) chunks.add(u.href);
        }
        for (const url of chunks) {
          const r = await fetch(url);
          if (!r.ok || !/javascript/i.test(r.headers.get("content-type")) || (await r.text()).includes("Internal Server Error")) throw new Error("JavaScript chunk failed");
        }
        return chunks.size;
      });
      const diagnostics = await api("/api/diagnostics");
      assert.equal(diagnostics.status, 200);
      assert.ok(Array.isArray(diagnostics.body.modules) && Array.isArray(diagnostics.body.registry), "packaged diagnostics must return its module and registry data");
      console.log("Verified eight Control Center pages and " + checked + " packaged JavaScript chunks.");
      assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
      const connection = page.getByRole("combobox", { name: "Connection", exact: true });
      assert.equal(await page.getByRole("combobox", { name: "Assistant provider", exact: true }).inputValue(), "openrouter");
      assert.match(await application.evaluate(({ app }) => app.getLocale()), /^en\b/i);
      await page.context().addInitScript(() => Object.defineProperty(navigator, "language", { get: () => "ru-RU" }));
      await page.evaluate(() => sessionStorage.setItem("pritha.desktop.setup-guide.v1", JSON.stringify([
        { question: "Как работать с файлами?", topic: "tasks", language: "ru" },
      ])));
      await page.reload();
      assert.equal(await page.locator("html").getAttribute("lang"), "en");
      const guide = page.getByRole("log", { name: "Setup conversation" });
      await guide.getByText("Как работать с файлами?", { exact: true }).waitFor();
      await guide.getByText(/When you need files or tools, click Continue in Task Chat/).waitFor();
      const continueInTaskChat = page.getByRole("button", { name: "Continue in Task Chat", exact: true });
      await continueInTaskChat.waitFor();
      await page.getByRole("button", { name: "Clear conversation" }).click();
      const taskStarts = [];
      const requests = [];
      page.on("request", r => {
        if (r.method() === "POST" && new URL(r.url()).pathname === "/api/codex-chat/v1/threads") taskStarts.push(r.url());
        if (r.url().includes("/api/desktop/direct-chat")) requests.push(r.url());
      });
      await page.context().setOffline(true);
      await page.getByLabel("Setup question").fill("У меня нет ключа, с чего начать?");
      await page.getByRole("button", { name: "Ask guide" }).click();
      await guide.getByText(/Sign in or create an OpenRouter account/).waitFor();
      assert.deepEqual(requests, [], "the setup answer is available before any model request");
      await page.context().setOffline(false);
      await page.getByLabel("Setup question").fill("My pasted key is sk-test-fixture-only");
      await continueInTaskChat.click();
      const activeComposer = page.getByRole("group", { name: "Message composer", exact: true });
      const composer = activeComposer.getByRole("textbox", { name: "Message Pritha", exact: true });
      await expect(composer).toHaveValue(/нет ключа/, { timeout: 30_000 });
      assert.match(await composer.inputValue(), /Free models only/);
      assert.match(await composer.inputValue(), /Reply in English by default\./);
      assert.equal(await activeComposer.getByLabel("Dictation language").locator('option[value="ru-RU"]').textContent(), "Russian");
      assert.match(await composer.inputValue(), /My pasted key is \[API key removed\]/);
      await composer.fill("Preserve my existing edited draft.");
      await page.getByRole("navigation", { name: "Primary", exact: true }).getByText("Connect & chat", { exact: true }).click();
      await page.getByRole("button", { name: "Set up OpenRouter assistant" }).click();
      await page.getByLabel("Assistant API key").waitFor();
      await page.getByText("Other chat connections", { exact: true }).click();
      await connection.selectOption("openrouter");
      const filter = page.getByLabel("Only free models");
      await filter.check();
      await page.reload();
      await page.getByRole("checkbox", { name: "Only free models", checked: true }).waitFor();
      const catalog = [{ id: "example/paid", label: "Paid fixture" }];
      await page.route("**/api/desktop/direct-chat/models", route => route.fulfill({ json: { models: catalog } }));
      await page.getByLabel("OpenRouter API key").fill("synthetic-value");
      await page.getByRole("button", { name: "Find models" }).click();
      await page.getByRole("alert").filter({ hasText: "No free models are available" }).waitFor();
      assert.equal(await page.getByLabel("OpenRouter model ID").inputValue(), "");
      catalog.push({ id: "example/test:free", label: "Free fixture" });
      await page.getByRole("button", { name: "Find models" }).click();
      const freeModels = page.getByRole("combobox", { name: "OpenRouter model ID" });
      await freeModels.waitFor();
      assert.deepEqual(await freeModels.locator("option").allTextContents(), ["Free fixture"]);
      await page.unroute("**/api/desktop/direct-chat/models");
      await filter.uncheck();
      await filter.check();
      await page.getByLabel("OpenRouter model ID").fill("example/paid");
      const directMessage = page.getByRole("textbox", { name: "Message", exact: true });
      await directMessage.fill("Check this model.");
      const beforePaidAttempt = requests.length;
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await page.getByRole("alert").filter({ hasText: "ending in :free" }).waitFor();
      assert.equal(requests.length, beforePaidAttempt, "a paid ID must never reach the provider in free-only mode");
      await filter.uncheck();
      await page.getByLabel("OpenRouter model ID").fill("invalid");
      await page.getByLabel("OpenRouter API key").fill("synthetic-value");
      await directMessage.fill("An offline validation check.");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await page.getByRole("alert").filter({ hasText: "full ID" }).waitFor();
      // The window exercises selection and sends a first message against a deterministic reply.
      // Unit coverage drives the same calls through the shipped provider clients.
      await connection.selectOption("claude");
      assert.equal(await page.getByLabel("Claude API key").inputValue(), "");
      await page.route("**/api/desktop/direct-chat/models", async route => {
        assert.equal(route.request().postDataJSON().provider, "claude");
        await route.fulfill({ json: { models: [{ id: "claude-test-model", label: "Test model" }] } });
      });
      await page.route("**/api/desktop/direct-chat", async route => {
        const body = route.request().postDataJSON();
        assert.equal(body.model, "claude-test-model");
        assert.deepEqual(body.messages, [{ role: "user", content: "Hello" }]);
        await route.fulfill({ json: { text: "First reply." } });
      });
      await page.getByLabel("Claude API key").fill("synthetic-value");
      await page.getByRole("button", { name: "Find models" }).click();
      await page.getByRole("combobox", { name: "Claude model ID" }).waitFor();
      await directMessage.fill("Hello");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await page.getByRole("log").getByText("First reply.").waitFor();
      await directMessage.fill("Now check the file.");
      await continueInTaskChat.click();
      await expect(composer).toHaveValue(/Now check the file\./, { timeout: 30_000 });
      const transferred = await composer.inputValue();
      assert.match(transferred, /User\n> Hello/);
      assert.match(transferred, /Assistant\n> First reply\./);
      assert.match(transferred, /Reply in English by default\./);
      assert.doesNotMatch(transferred, /synthetic-value/);
      assert.ok(!page.url().includes("Hello"));
      await page.reload();
      await expect(composer).toHaveValue(transferred, { timeout: 30_000 });
      const drafts = await page.evaluate(() => JSON.parse(sessionStorage.getItem("pritha.task-chat.drafts.v1")).drafts);
      assert.ok(Object.values(drafts).includes("Preserve my existing edited draft."));
      assert.ok(!JSON.stringify(drafts).includes("synthetic-value"));
      assert.deepEqual(taskStarts, [], "handoff and reload must never submit a turn");
      await page.getByRole("navigation", { name: "Primary", exact: true }).getByText("Connect & chat", { exact: true }).click();
      await page.getByText("Other chat connections", { exact: true }).click();
      await connection.selectOption("openrouter");
      assert.equal(await page.getByLabel("OpenRouter API key").inputValue(), "");
      assert.equal(await page.getByRole("log").innerText(), "");
      await connection.selectOption("codex");
      await page.getByRole("button", { name: "Check connection" }).waitFor();
      await page.waitForFunction(() => !document.querySelector("main [role=status]")?.textContent.includes("Checking Codex"));
      assert.equal(await page.getByRole("link", { name: "Write to Codex" }).count(), 0, "fresh profile has no verified Codex sign-in");
      const runtimePath = "/api/codex-chat/v1/runtime?connectorId=codex";
      const native = (await api(runtimePath)).body.data;
      const actualLogin = await page.evaluate(async () => {
        const reply = await fetch("/api/desktop/codex-login", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
        const result = await reply.json();
        return { status: reply.status, site: result.data?.url ? new URL(result.data.url).origin : null, error: result.error?.code };
      });
      if (native.desktopCodexAccount === "sign-in") {
        assert.deepEqual(actualLogin, { status: 200, site: "https://auth.openai.com", error: undefined });
      } else {
        assert.equal(actualLogin.error, "runtime_unavailable", "installer must explain a missing Codex runtime");
      }
      let signedIn = false;
      await page.route(url => url.pathname + url.search === runtimePath, route => route.fulfill({ json: { data: {
        ...native, desktopCodexAccount: signedIn ? "connected" : "sign-in", availability: signedIn ? "ready" : "degraded",
        effectiveProvider: "desktop_bundled", providers: native.providers.map(p => ({ ...p, warning: signedIn ? null : "Sign in to Codex for this Pritha installation." })),
      } } }));
      await page.route("**/api/desktop/codex-login", route => {
        assert.equal(route.request().method(), "POST");
        return route.fulfill({ json: { data: { url: "https://auth.openai.com/" } } });
      });
      await page.getByRole("button", { name: "Check connection" }).click();
      await page.getByRole("button", { name: "Sign in with ChatGPT" }).click();
      const browserLogin = page.getByRole("link", { name: "Continue in browser" });
      await browserLogin.waitFor();
      assert.equal(await browserLogin.getAttribute("href"), "https://auth.openai.com/");
      signedIn = true;
      await page.getByRole("button", { name: "Check connection" }).click();
      await page.getByRole("link", { name: "Write to Codex" }).click();
      const draftProvider = page.getByLabel("New chat provider", { exact: true });
      await draftProvider.waitFor();
      await page.waitForFunction(() => document.querySelector('[aria-label="New chat provider"]')?.value === "codex");
      await page.evaluate(() => localStorage.setItem("pritha-control-center-theme-v2", "classic"));
      await writeFile(path.join(profile, "Workspace", "my-note.md"), "A private first-run note.");
      await page.evaluate(() => localStorage.setItem("desktop-smoke", "saved"));
      // Upgrade a v0.4 profile, including its obsolete restore preferences.
      await writeFile(path.join(profile, "State", "desktop-last-page"), "/knowledge");
      await page.evaluate(() => localStorage.setItem("pritha-desktop-connection-v1", "codex"));
      await page.getByRole("link", { name: "Connect & chat", exact: true }).click();
      const fixtureKey = "fixture-assistant-key";
      // Substitute only the provider catalog. The production handler writes the
      // disposable profile, which the installed app must read after restart.
      await page.route("**/api/pritha-assistant", async route => {
        const request = route.request();
        if (request.method() !== "POST" || request.postDataJSON().action !== "activate") return route.continue();
        const response = await prithaAssistantRequest(new Request(request.url(), { method: "POST",
          headers: { host: new URL(origin).host, origin, "content-type": "application/json" }, body: request.postData() }), {
          stateRoot: path.join(profile, "State"), settingsKey: () => "", guide: () => "",
          listModels: async (provider, key) => {
            assert.equal(provider, "openrouter");
            assert.equal(key, fixtureKey);
            return [{ id: "fixture/help:free" }];
          },
        });
        await route.fulfill({ status: response.status, contentType: "application/json", body: await response.text() });
      });
      await page.getByLabel("Assistant API key").fill(fixtureKey);
      await page.getByRole("button", { name: "Activate assistant" }).click();
      await page.getByText("OpenRouter · fixture/help:free").waitFor();
      await page.unroute("**/api/pritha-assistant");
      assert.equal((await api("/api/pritha-assistant")).body.connection.model, "fixture/help:free");
    } else {
      assert.equal(await page.locator("html").getAttribute("data-theme"), "classic");
      assert.equal(await readFile(path.join(profile, "Workspace", "my-note.md"), "utf8"), "A private first-run note.");
      assert.equal(await page.evaluate(() => localStorage.getItem("desktop-smoke")), "saved");
    }
    await page.getByRole("navigation", { name: "Primary", exact: true }).getByText("Knowledge", { exact: true }).click();
    await page.getByRole("searchbox", { name: "Search local knowledge" }).fill("bootstrap");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    const first = page.locator("main article h2 a").first();
    await first.waitFor();
    await first.click();
    await page.getByRole("link", { name: "Back to results" }).waitFor();
    await page.getByRole("button", { name: "Help", exact: true }).click();
    const help = page.getByRole("dialog", { name: "Help for Knowledge" });
    await help.getByText("OpenRouter · fixture/help:free").waitFor();
    await help.getByRole("button", { name: "Close Help" }).click();
    await page.getByRole("link", { name: "Back to results" }).waitFor();
    if (visit === 2) {
      await page.getByRole("link", { name: "Connect & chat", exact: true }).click();
      await page.getByText("Manage connection", { exact: true }).click();
      await page.getByRole("button", { name: "Disconnect assistant" }).click();
      await page.getByLabel("Assistant API key").waitFor();
      assert.equal((await api("/api/pritha-assistant")).body.connection, null);
      await checkChildDictionary(origin);
      await checkChildModel(origin);
      await checkPeerGateway(origin, {
        root: path.join(profile, "Workspace"),
        stateRoot: path.join(profile, "State"),
        agentParent: path.join(profile, "Agents"),
      }, { desktop: true });
    }
    assert.deepEqual(await readdir(path.join(profile, "Agents")), []);
    await application.close(); application = null;
    let stopped = false;
    for (let attempt = 0; attempt < 30 && !stopped; attempt++) {
      try { await fetch(origin + "/api/health", { signal: AbortSignal.timeout(600) }); await delay(150); }
      catch { stopped = true; }
    }
    assert.ok(stopped, "closing the desktop app must stop its owned listener");
  }
  console.log("Packaged offline guide, assistant activation, Help, relaunch, private data and shutdown passed.");
} catch (error) {
  // The smoke profile is newly allocated and contains only synthetic data.
  try { console.error((await readFile(path.join(profile, "State", "logs", "desktop-startup.log"), "utf8")).slice(-4000)); } catch {}
  throw error;
} finally {
  if (application) await application.close().catch(() => {});
  await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
}
