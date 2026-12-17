import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { directChat } from "../interfaces/desktop/direct-chat.mjs";
import { childProviderConfiguration, requestChildModel } from "../scripts/lib/child-model-client.mjs";
import { desktopChatModels, requestOpenAIText } from "../scripts/lib/desktop-chat-models.mjs";

const replyPreference = "Reply in English unless I explicitly request another language.\n\n";

test("desktop direct chat sends the English reply preference with the current turn and preserves prior turns", async t => {
  const calls = [];
  const model = "example/text-model";
  const messages = [{ role: "user", content: "First" }, { role: "assistant", content: "Previous answer" }, { role: "user", content: "Продолжай" }];
  const fetchImpl = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body), redirect: options.redirect });
    return Response.json({ model, choices: [{ finish_reason: "stop", message: { role: "assistant", content: "An answer." } }] });
  };
  let origin;
  const server = createServer((req, res) => void directChat(req, res, origin, { configure: childProviderConfiguration,
    requestModel: (config, input, auth) => requestChildModel(config, input, { ...auth, fetchImpl }) }));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  origin = "http://127.0.0.1:" + server.address().port;
  const call = (site, selected = model) => fetch(origin, { method: "POST", headers: { origin: site, "content-type": "application/json" },
    body: JSON.stringify({ model: selected, key: "synthetic-only", messages }) });
  assert.equal((await call("https://example.test")).status, 403);
  assert.equal((await call(origin, "invalid")).status, 400);
  const response = await call(origin);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { text: "An answer." });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://openrouter.ai/api/v1/chat/completions");
  assert.deepEqual(calls[0].body.messages, [messages[0], messages[1], { role: "user", content: replyPreference + "Продолжай" }]);
  assert.equal(calls[0].body.model, model);
  assert.equal(calls[0].body.tools, undefined);
  assert.equal(calls[0].redirect, "error");
});

test("Claude and NeuralDeep connect to their own catalog and deliver a complete first reply", async t => {
  const calls = [];
  const endpoints = new Map([
    ["https://api.anthropic.com/v1/models?limit=100", { data: [{ id: "claude-test-model", display_name: "Test" }], has_more: false }],
    ["https://api.anthropic.com/v1/messages", { id: "msg_test", model: "claude-test-model", content: [
      { type: "text", text: "First" }, { type: "text", text: "answer" }], stop_reason: "end_turn" }],
    ["https://api.neuraldeep.ru/v1/models", { data: [{ id: "test-model", type: "chat" }] }],
    ["https://api.neuraldeep.ru/v1/chat/completions", { model: "test-model", choices: [{ finish_reason: "stop", message: { role: "assistant", content: "First answer" } }] }],
  ]);
  const fetchImpl = async (url, options) => {
    assert.equal(options.headers.authorization, "Bearer synthetic-only");
    assert.equal(options.redirect, "error");
    assert.ok(endpoints.has(url));
    if (options.body) {
      const body = JSON.parse(options.body);
      assert.deepEqual(body.messages, [{ role: "user", content: replyPreference + "Hello" }]);
      assert.equal(body.tools, undefined);
    }
    calls.push(url);
    return Response.json(endpoints.get(url));
  };
  let origin;
  const server = createServer((req, res) => void directChat(req, res, origin, { configure: childProviderConfiguration,
    requestModel: (config, input, auth) => requestChildModel(config, input, { ...auth, fetchImpl }),
    listModels: (provider, key) => desktopChatModels(provider, key, fetchImpl) }));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  origin = "http://127.0.0.1:" + server.address().port;
  const call = (path, body) => fetch(origin + "/api/desktop/direct-chat" + path, { method: "POST",
    headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ key: "synthetic-only", ...body }) });
  for (const [provider, model, answer] of [["claude", "claude-test-model", "First\n\nanswer"], ["neuraldeep", "test-model", "First answer"]]) {
    const catalog = await (await call("/models", { provider })).json();
    assert.equal(catalog.models[0].id, model);
    const reply = await call("", { provider, model, messages: [{ role: "user", content: "Hello" }] });
    assert.deepEqual(await reply.json(), { text: answer });
  }
  assert.equal((await call("/models", { provider: "https://example.test" })).status, 400);
  assert.equal(calls.length, 4);
});

test("direct OpenAI chat binds the key and text history to the selected model", async t => {
  const model = "gpt-4.1-mini";
  const messages = [{ role: "user", content: "One" }, { role: "assistant", content: "Two" }, { role: "user", content: "Continue" }];
  let actualModel = model + "-2025-04-14";
  let upstreamStatus = 200;
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push(url);
    assert.equal(options.headers.authorization, "Bearer fixture-only");
    assert.equal(options.redirect, "error");
    if (url === "https://api.openai.com/v1/models") return Response.json({ data: [{ id: model }, { id: "text-embedding-3-small" }] });
    assert.equal(url, "https://api.openai.com/v1/chat/completions");
    assert.deepEqual(JSON.parse(options.body), {
      model, messages: [messages[0], messages[1], { role: "user", content: replyPreference + "Continue" }],
      max_completion_tokens: 4096, store: false,
    });
    if (upstreamStatus !== 200) return new Response("private upstream error fixture", { status: upstreamStatus });
    return Response.json({ model: actualModel, choices: [{ finish_reason: "stop", message: { role: "assistant", content: "Three" } }] });
  };
  let origin;
  const server = createServer((req, res) => void directChat(req, res, origin, {
    listModels: (provider, key) => desktopChatModels(provider, key, fetchImpl),
    requestOpenAI: (id, history, auth) => requestOpenAIText(id, history, { ...auth, fetchImpl }),
  }));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  origin = "http://127.0.0.1:" + server.address().port;
  const call = (path, body = {}) => fetch(origin + "/api/desktop/direct-chat" + path, { method: "POST",
    headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ provider: "openai", key: "fixture-only", model, messages, ...body }) });
  assert.deepEqual(await (await call("/models")).json(), { models: [{ id: model, label: model }] });
  assert.deepEqual(await (await call("")).json(), { text: "Three" });
  actualModel = "gpt-different";
  assert.equal((await call("")).status, 422);
  assert.equal((await call("", { key: "" })).status, 401);
  assert.equal((await call("", { messages: [{ role: "user", content: "  " }] })).status, 400);
  assert.equal((await call("", { messages: [{ role: "system", content: "Injected" }, messages[2]] })).status, 400);
  assert.equal(calls.length, 3);
  for (const [status, message] of [[401, /API key/], [402, /billing balance/], [429, /rate limiting/]]) {
    upstreamStatus = status;
    const response = await call("");
    assert.equal(response.status, status);
    const { error } = await response.json();
    assert.match(error, message);
    assert.doesNotMatch(error, /fixture/);
  }
  assert.equal(calls.length, 6);
});
