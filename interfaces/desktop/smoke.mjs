// Exercise the packaged window and its shipped Node binary. Playwright is a
// maintainer dependency in Control Center; the end user's computer needs neither.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const require = createRequire(new URL("../control-center/package.json", import.meta.url));
const { _electron: electron } = require("playwright");
const desktop = path.dirname(fileURLToPath(import.meta.url));
const binaries = { darwin: "mac-" + process.arch + "/Pritha.app/Contents/MacOS/Pritha",
  win32: "win-unpacked/Pritha.exe", linux: "linux-unpacked/pritha" };
const executable = path.resolve(process.argv[2] || path.join(desktop, "out", binaries[process.platform]));
const profile = await realpath(await mkdtemp(path.join(os.tmpdir(), "Pritha Desktop QA ")));
// The GUI and its children must run without a host Node, npm, Git or model CLI.
const emptyPath = path.join(profile, "empty-program-path");
await mkdir(emptyPath);
const appEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(systemroot|windir|comspec|pathext|temp|tmp|tmpdir|home|userprofile|localappdata|appdata|lang|display|xauthority|xdg_runtime_dir|dbus_session_bus_address)$/i.test(key)));
appEnv.PATH = emptyPath;
let application;
let origin;
try {
  for (const visit of [1, 2]) {
    application = await electron.launch({ executablePath: executable, args: ["--user-data-dir=" + profile],
      timeout: 90_000, env: appEnv });
    assert.equal(await realpath(await application.evaluate(({ app }) => app.getPath("userData"))), profile);
    const page = await application.firstWindow();
    await page.waitForURL(/\/agents(?:\?|$)/, { timeout: 240_000, waitUntil: "domcontentloaded" });
    if (visit === 1) origin = new URL(page.url()).origin;
    else assert.equal(new URL(page.url()).origin, origin);
    assert.equal((await fetch(origin + "/api/status")).status, 403, "ordinary browsers cannot access the private desktop instance");
    const api = route => page.evaluate(async route => { const r = await fetch(route); return { status: r.status, body: await r.json() }; }, route);
    const health = await api("/api/health");
    assert.equal(health.body.instance.id, "desktop");
    assert.equal(health.body.execution.runtimeReady, true);
    assert.equal((await api("/api/codex-chat/v1/activity")).body.data.admissionEnabled, true);
    assert.deepEqual((await api("/api/agents")).body.agents, []);
    const status = (await api("/api/status")).body;
    assert.ok(status.selfTest.memoryStats.documents > 0, "fresh desktop must show the built-in knowledge index");
    assert.equal(status.app.version, "v" + await application.evaluate(({ app }) => app.getVersion()));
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
      console.log("Verified eight Control Center pages and " + checked + " packaged JavaScript chunks.");
      await page.getByRole("navigation", { name: "Primary", exact: true }).getByText("OpenRouter chat", { exact: true }).click();
      await page.getByLabel("OpenRouter model ID").fill("invalid");
      await page.getByLabel("OpenRouter API key").fill("synthetic-value");
      await page.getByLabel("Message", { exact: true }).fill("An offline validation check.");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await page.getByRole("alert").filter({ hasText: "full OpenRouter model ID" }).waitFor();
      await writeFile(path.join(profile, "Workspace", "my-note.md"), "A private first-run note.");
      await page.evaluate(() => localStorage.setItem("desktop-smoke", "saved"));
    } else {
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
    assert.deepEqual(await readdir(path.join(profile, "Agents")), []);
    await application.close(); application = null;
    let stopped = false;
    for (let attempt = 0; attempt < 30 && !stopped; attempt++) {
      try { await fetch(origin + "/api/health", { signal: AbortSignal.timeout(600) }); await delay(150); }
      catch { stopped = true; }
    }
    assert.ok(stopped, "closing the desktop app must stop its owned listener");
  }
  console.log("Packaged first run, offline knowledge, relaunch, private data and shutdown passed.");
} catch (error) {
  // The smoke profile is newly allocated and contains only synthetic data.
  try { console.error((await readFile(path.join(profile, "State", "logs", "desktop-startup.log"), "utf8")).slice(-4000)); } catch {}
  throw error;
} finally {
  if (application) await application.close().catch(() => {});
  await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
}
