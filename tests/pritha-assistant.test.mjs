import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { prithaAssistantRequest } from "../scripts/lib/pritha-assistant.mjs";

const origin = "http://127.0.0.1:3188";
const key = "test-key-for-assistant-only";
const activation = { action: "activate", connectionId: null, provider: "openrouter", key, source: "entered", freeOnly: true };
const ask = (connectionId, screen = "agents") => ({ action: "ask", connectionId, screen, messages: [{ role: "user", content: "Where do I start?" }] });

function fixture(t) {
  const stateRoot = mkdtempSync(path.join(os.tmpdir(), "pritha-assistant-"));
  t.after(() => rmSync(stateRoot, { recursive: true, force: true }));
  const file = path.join(stateRoot, "private/pritha-assistant/.env.local");
  const calls = [];
  const options = { stateRoot, settingsKey: () => "", guide: screen => "Guide for " + screen,
    listModels: async () => [{ id: "example/paid" }, { id: "example/first:free" }],
    chat: async (provider, model, messages, auth) => { calls.push({ provider, model, messages, key: auth.apiKey }); return "Open the agent card."; } };
  const call = async (input, overrides = {}) => {
    const headers = { host: new URL(origin).host, origin, "content-type": "application/json", ...overrides };
    const req = new Request(origin + "/api/pritha-assistant", { method: input ? "POST" : "GET", headers,
      ...(input ? { body: JSON.stringify(input) } : {}) });
    const res = await prithaAssistantRequest(req, options);
    return { status: res.status, data: await res.json(), cache: res.headers.get("cache-control") };
  };
  return { file, options, call, calls };
}

test("a validated assistant survives a restart and works from another screen with only the saved connection", async t => {
  const first = fixture(t), other = fixture(t);
  assert.deepEqual((await first.call()).data, { connection: null });
  assert.equal(existsSync(first.file), false);
  const { data: { connection }, status, cache } = await first.call(activation);
  assert.equal(status, 200);
  assert.equal(cache, "no-store");
  assert.deepEqual(Object.keys(connection).sort(), ["id", "model", "provider", "source"]);
  assert.equal(connection.model, "example/first:free");
  if (process.platform !== "win32") assert.equal(statSync(first.file).mode & 0o777, 0o600);
  assert.deepEqual((await other.call()).data, { connection: null });
  assert.equal((await first.call()).data.connection.id, connection.id);
  assert.equal(first.calls.length, 0, "activation lists models and sends no conversation");
  assert.deepEqual((await first.call(ask(connection.id))).data, { text: "Open the agent card." });
  const [request] = first.calls;
  assert.equal(request.key, key);
  assert.equal(request.model, connection.model);
  assert.match(request.messages[0].content, /Guide for agents[\s\S]*Where do I start/);
  assert.deepEqual((await first.call({ action: "disconnect", connectionId: connection.id })).data, { connection: null });
  assert.equal(existsSync(first.file), false);
  assert.equal((await first.call(ask(connection.id))).status, 409);
  assert.equal(first.calls.length, 1);
});

test("Settings keys stay in their own store and a change is picked up on the next question", async t => {
  const f = fixture(t);
  let settingsKey = "fixture-first-settings-key";
  f.options.settingsKey = provider => { assert.equal(provider, "claude"); return settingsKey; };
  f.options.listModels = async (provider, value) => { assert.equal(provider, "claude"); assert.equal(value, settingsKey); return [{ id: "claude-sample-model" }]; };
  const { data: { connection } } = await f.call({ ...activation, provider: "claude", source: "settings", key: "" });
  assert.equal(connection.source, "settings");
  assert.ok(!readFileSync(f.file, "utf8").includes(settingsKey));
  settingsKey = "fixture-rotated-settings-key";
  assert.equal((await f.call(ask(connection.id))).status, 200);
  assert.equal(f.calls[0].key, settingsKey);
  settingsKey = "";
  assert.equal((await f.call(ask(connection.id))).status, 400);
});

test("failed validation and an empty free catalog leave the previous assistant in place", async t => {
  const f = fixture(t);
  for (const [provider, model] of [["openai", "gpt-4o-mini"], ["claude", "claude-sample-model"], ["neuraldeep", "sample-model"], ["openrouter", "example/ok:free"]]) {
    const previous = (await f.call()).data.connection;
    f.options.listModels = async () => [{ id: model }];
    const response = await f.call({ ...activation, provider, connectionId: previous?.id ?? null });
    assert.equal(response.data.connection.model, model);
  }
  const previous = (await f.call()).data.connection;
  f.options.listModels = async () => [{ id: "example/paid" }];
  assert.equal((await f.call({ ...activation, connectionId: previous.id })).status, 422);
  f.options.listModels = async () => { throw Object.assign(new Error(key), { code: "provider_pending_auth" }); };
  const denied = await f.call({ ...activation, connectionId: previous.id });
  assert.equal(denied.status, 401);
  assert.ok(!JSON.stringify(denied.data).includes(key));
  assert.deepEqual((await f.call()).data.connection, previous);
  assert.equal((await f.call(ask(previous.id, "settings"))).status, 200);
});

test("a delayed activation cannot overwrite a later choice or send old history to the replacement", async t => {
  const f = fixture(t);
  let release, entered;
  const pending = new Promise(resolve => { release = resolve; });
  const began = new Promise(resolve => { entered = resolve; });
  f.options.listModels = () => { entered(); return pending; };
  const slow = f.call(activation);
  await began;
  f.options.listModels = async () => [{ id: "gpt-4o-mini" }];
  const active = (await f.call({ ...activation, provider: "openai" })).data.connection;
  release([{ id: "example/m:free" }]);
  assert.equal((await slow).status, 409);
  assert.deepEqual((await f.call()).data.connection, active);
  const replaced = (await f.call({ ...activation, connectionId: active.id, provider: "openai" })).data.connection;
  assert.notEqual(active.id, replaced.id);
  assert.equal((await f.call(ask(active.id))).status, 409);
  assert.equal(f.calls.length, 0);
});

test("only same-origin JSON can activate or use an assistant", async t => {
  const f = fixture(t);
  assert.equal((await f.call(activation, { origin: "https://example.test" })).status, 403);
  assert.equal((await f.call(activation, { "content-type": "text/plain" })).status, 415);
  assert.equal((await f.call(activation, { "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await f.call({ ...activation, provider: "custom" })).status, 400);
  assert.equal(existsSync(f.file), false);
});
