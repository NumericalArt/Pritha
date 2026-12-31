import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { helpPageCatalog, prithaAssistantRequest } from "../scripts/lib/pritha-assistant.mjs";
import { RuntimeSettingsStore } from "../scripts/lib/runtime-settings-store.mjs";
import { saveAssignment } from "../scripts/lib/task-assignments.mjs";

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

const pageHeader = { "x-pritha-function": "help.page" };
const scope = { actor: "a".repeat(64), project: null };
function helpFixture(t) {
  const f = fixture(t);
  const file = path.join(f.options.stateRoot, "runtime.json");
  const store = new RuntimeSettingsStore(file);
  f.options.store = store;
  f.options.guide = (screen, pageOnly) => pageOnly ? "Built-in guide for " + screen : "Shared guide";
  async function assign(route) {
    const evidence = route && await helpPageCatalog(route.connectorId, route.transport, f.options);
    return saveAssignment(store, scope, { expectedRevision: store.read().providerSettingsRevision ?? 0, function: "help.page", route }, evidence);
  }
  return { ...f, store, assign, reconnect: () => { f.options.store = new RuntimeSettingsStore(file); } };
}

for (const [provider, transport, model, url] of [
  ["neuraldeep", "chat-completions", "gpt-oss-120b", "https://api.neuraldeep.ru/v1/chat/completions"],
  ["openrouter", "chat-completions", "fixture/selected", "https://openrouter.ai/api/v1/chat/completions"],
  ["claude", "anthropic-messages", "claude-sonnet-4-6", "https://api.anthropic.com/v1/messages"],
  ["openai", "chat-completions", "gpt-4.1-mini", "https://api.openai.com/v1/chat/completions"],
  ["openai", "responses", "gpt-4.1-mini", "https://api.openai.com/v1/responses"],
]) test("reloaded Page Help dispatches the selected model over " + provider + " / " + transport, async t => {
  const f = helpFixture(t), sent = [], route = { connectorId: provider, transport, modelId: model };
  f.options.settingsKey = id => id === provider ? key : "";
  f.options.listModels = async () => [{ id: "first" }, { id: model }];
  delete f.options.chat; // Exercise the shipped transport and decoder.
  const text = "Open Providers.", question = "Which setting changes Help?";
  let upstreamModel = model;
  t.mock.method(globalThis, "fetch", async (destination, init) => {
    sent.push({ destination, body: JSON.parse(init.body) });
    const content = [{type:"text",text}];
    if (provider === "claude") return Response.json({id:"msg_fixture", model:upstreamModel, role:"assistant", content, stop_reason:"end_turn"});
    if (transport === "responses") return Response.json({model:upstreamModel,status:"completed",output:[
      {type:"reasoning"}, {type:"message",role:"assistant",content:[{type:"output_text",text}]}]});
    return Response.json({model:upstreamModel,choices:[{message:{role:"assistant",content:text},finish_reason:"stop"}]});
  });
  assert.deepEqual((await f.assign(route)).helpPage, route);
  f.reconnect();
  assert.equal((await f.call()).data.connection,null);
  const { connection } = (await f.call(null,pageHeader)).data;
  assert.deepEqual({ ...connection, id: "" }, {id:"",source:"assignment",provider,transport,model});
  const input={action:"ask",connectionId:connection.id,screen:"settings",messages:[{role:"user",content:question}]};
  assert.deepEqual((await f.call(input,pageHeader)).data,{text});
  assert.equal(sent.length,1);
  assert.equal(sent[0].destination,url);
  const { body }=sent[0];
  assert.deepEqual(body.input ?? body.messages,[{role:"user",content:"Built-in guide for settings\n\nUser question:\n"+question}]);
  assert.equal(body.model,model);
  const allowedFields=["input","messages","model","max_output_tokens","max_completion_tokens","max_tokens","store","provider","stream"];
  assert.ok(Object.keys(body).every(field=>allowedFields.includes(field)));
  if (provider==="openai") assert.equal(body.store,false);
  if (provider==="openrouter") assert.deepEqual(body.provider,{allow_fallbacks:false});
  assert.equal((await f.call({...input,tools:["read_file"]},pageHeader)).status,400);
  assert.equal((await f.call({...input,messages:[{role:"user",content:[{type:"image",url:"private"}]}]},pageHeader)).status,400);
  assert.equal(sent.length,1);
  upstreamModel="another-model";
  assert.equal((await f.call(input,pageHeader)).status,502);
  assert.doesNotMatch(JSON.stringify(f.store.read())+JSON.stringify(sent),new RegExp(key));
});

test("Help binds an entered credential to its connection, rejects stale dispatch and preserves shared defaults", async t => {
  const f=helpFixture(t);
  const legacy=(await f.call(activation)).data.connection;
  assert.equal((await f.call(null,pageHeader)).data.connection.id,legacy.id);
  const route={connectorId:"openrouter",transport:"chat-completions",modelId:"example/paid"};
  const saved=await f.assign(route);
  assert.equal(saved.taskChat,null);
  assert.equal(saved.summary,null);
  const assigned=(await f.call(null,pageHeader)).data.connection;
  assert.equal((await f.call(ask(legacy.id),pageHeader)).status,409);
  assert.equal((await f.call(ask(assigned.id))).status,409);
  assert.equal(f.calls.length,0);
  await f.assign(route);
  assert.equal((await f.call(null,pageHeader)).data.connection.id,assigned.id);
  const denied=await f.call({action:"disconnect",connectionId:assigned.id},pageHeader);
  assert.equal(denied.status,400);
  await assert.rejects(f.assign({...route,transport:"claude-code"}),{code:"help_assignment_invalid"});
  await assert.rejects(f.assign({...route,modelId:"example/missing"}),{code:"help_model_unavailable"});
  assert.equal((await f.call(ask(assigned.id),pageHeader)).status,200);
  assert.equal(f.calls[0].model,route.modelId);
  assert.equal(f.calls[0].key,key);
  const replacement=(await f.call({...activation,connectionId:legacy.id,key:"replacement-fixture"})).data.connection;
  assert.equal((await f.call(ask(assigned.id),pageHeader)).status,400);
  assert.equal(f.calls.length,1);
  await f.assign(route);
  assert.notEqual((await f.call(null,pageHeader)).data.connection.id,assigned.id);
  await f.assign(null);
  assert.deepEqual((await f.call(null,pageHeader)).data.connection,replacement);
  assert.equal((await f.call(ask(assigned.id),pageHeader)).status,409);
  assert.equal(f.calls.length,1);
});

test("reassigning Help discards an in-flight reply without retrying the question", async t => {
  const f=helpFixture(t),route={connectorId:"neuraldeep",transport:"chat-completions",modelId:"first"};
  f.options.settingsKey=()=>key;
  f.options.listModels=async()=>[{id:"first"},{id:"second"}];
  await f.assign(route);
  const {connection}= (await f.call(null,pageHeader)).data;
  const started=Promise.withResolvers(),reply=Promise.withResolvers(),sent=[];
  f.options.chat=async(provider,model)=>{sent.push({provider,model});started.resolve();return reply.promise;};
  const pending=f.call(ask(connection.id),pageHeader);
  await started.promise;
  await f.assign({...route,modelId:"second"});
  reply.resolve("Old destination reply.");
  assert.equal((await pending).status,409);
  assert.equal((await f.call(ask(connection.id),pageHeader)).status,409);
  assert.deepEqual(sent,[{provider:"neuraldeep",model:"first"}]);
});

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
