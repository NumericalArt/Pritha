import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import ts from "../interfaces/control-center/node_modules/typescript/lib/typescript.js";
import * as prithaEnvironment from '../scripts/lib/pritha-env.mjs';
const require = createRequire(import.meta.url);
const directory = mkdtempSync(path.join(os.tmpdir(), "pritha-history-transport-"));
const binary = path.join(directory, "fake-codex");
writeFileSync(binary, `#!/usr/bin/env node
const readline = require('node:readline'), fs = require('node:fs');
readline.createInterface({ input: process.stdin }).on('line', async line => {
 const message = JSON.parse(line); if (message.id == null) return;
 if (message.method === 'initialize') return process.stdout.write(JSON.stringify({id:message.id,result:{userAgent:message.params.capabilities.experimentalApi?'experimental':'stable'}})+'\\n');
 if (message.params?.hang) return;
 if (message.params?.retry && !fs.existsSync(${JSON.stringify(path.join(directory, 'retried'))})) { fs.writeFileSync(${JSON.stringify(path.join(directory, 'retried'))},'1');process.exit(1); }
 if (message.params?.oversize) { for (let i=0;i<65;i++) if (!process.stdout.write('x'.repeat(1024*1024))) await new Promise(resolve=>process.stdout.once('drain',resolve)); return; }
 process.stdout.write(JSON.stringify({id:message.id,result:{method:message.method}})+'\\n');
});
`);
chmodSync(binary, 0o700);
const source = readFileSync("interfaces/control-center/src/lib/codex-chat/app-server.ts", "utf8");
const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
const module = { exports: {} };
const storage = {exports:{}};
const catalog={exports:{}};
new Function("require","module","exports",ts.transpileModule(readFileSync("interfaces/control-center/src/lib/settings/codex-model-catalog.ts","utf8"),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
}).outputText)(require,catalog,catalog.exports);
const storageSource = readFileSync("interfaces/control-center/src/lib/codex-chat/storage-identity.ts","utf8");
new Function("require","module","exports",ts.transpileModule(storageSource,{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true},
}).outputText)(require,storage,storage.exports);
new Function("require", "module", "exports", output)(id => {
 if (id.startsWith("node:")) return require(id);
 if (id === '@/lib/pritha-env') return prithaEnvironment;
 if (id === "@/lib/pritha-paths") return { resolvePrithaRoot: () => path.resolve(".") };
 if (id === '@/lib/settings/codex-model-catalog') return catalog.exports;
 if (id === "./storage-identity") return { ...storage.exports,effectiveCodexHome: () => directory, storageIdentity: () => "fixture" };
 return {};
}, module, module.exports);
const { AppServerConnection, CodexRuntimeManager } = module.exports;

function versionFixture(t) {
  const cwd = mkdtempSync(path.join(directory, "version-"));
  const modeFile = path.join(cwd, "mode");
  const executable = path.join(cwd, "codex");
  writeFileSync(executable, `#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path");
if (process.argv[2] === "--version") {
  const mode = fs.readFileSync("mode", "utf8");
  if (mode === "empty") process.exit(0);
  console.error("codex-cli fixture");
  if (mode === "hang") setInterval(() => {}, 1000);
  if (mode === "failed") process.exitCode = 75;
} else if (process.argv.includes("generate-json-schema")) {
  const dest = process.argv[process.argv.indexOf("--out") + 1];
  for (const name of ["ThreadStartParams", "ThreadResumeParams", "ThreadListParams", "ThreadReadParams", "TurnStartParams", "AgentMessageDeltaNotification", "TurnCompletedNotification"]) {
    fs.writeFileSync(path.join(dest, name + ".json"), "{}");
  }
} else process.exitCode = 2;
`);
  chmodSync(executable, 0o700);
  const previous = process.env.PRITHA_CODEX_CHAT_CLI_BIN;
  process.env.PRITHA_CODEX_CHAT_CLI_BIN = executable;
  t.after(() => {
    if (previous === undefined) delete process.env.PRITHA_CODEX_CHAT_CLI_BIN;
    else process.env.PRITHA_CODEX_CHAT_CLI_BIN = previous;
  });
  const mode = value => writeFileSync(modeFile, value);
  mode("ready");
  const manager = new CodexRuntimeManager({ capabilitiesRoot: cwd }, () => {}, cwd);
  return { mode, probe: () => manager.provider("standalone_cli") };
}

test("a completed CLI version survives an HTTP event loop stall beyond its deadline", async t => {
  const { probe } = versionFixture(t);
  const pending = probe();
  await new Promise(resolve => setImmediate(() => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5_300);
    resolve();
  }));
  const { view } = await pending;
  assert.equal(view.version, "codex-cli fixture");
  assert.equal(view.availability, "ready");
});

test("a failed, empty or hung version probe stays unavailable and can recover promptly", async t => {
  const { mode, probe } = versionFixture(t);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  assert.equal((await probe()).view.availability, "ready");
  now += 61_000;
  for (const [failure, expected] of [["failed", /status 75/], ["empty", /no output/], ["hang", /timed out/]]) {
    mode(failure);
    const { view } = await probe();
    assert.equal(view.version, null);
    assert.equal(view.availability, "unavailable");
    assert.match(view.warning, expected);
    now += 5_001;
  }
  mode("ready");
  assert.equal((await probe()).view.availability, "ready");
});

test('switch candidates come from the selected App Server catalog with exact model limits and modalities',async()=>{
 const manager=new CodexRuntimeManager({},()=>{},directory);
 const observed=[];
 manager.probe=async id=>({view:{stateIdentityHash:id,version:'fixture'}});
 manager.connection=async id=>({request:async(method,params)=>{
   observed.push([id,method,params.cursor]);const second=Boolean(params.cursor);
   const base={hidden:false,defaultReasoningEffort:'low',supportedReasoningEfforts:[{reasoningEffort:'low'}]};
   return {data:second?[{...base,id:'text-only',inputModalities:['text']},{...base,id:'hidden-option',hidden:true}]:
     [{...base,id:'with-images',contextWindow:64000,maxOutputTokens:2048,inputModalities:['text','image']}],nextCursor:second?null:'two'};
 }});
 const offered=await manager.modelOptions('desktop_bundled');
 assert.deepEqual(offered.map(row=>row.id),['with-images','text-only']);
 assert.equal(offered[0].contextTokens,64000);assert.equal(offered[0].outputTokens,2048);
 assert.equal(offered[1].outputTokens,undefined);
 assert.deepEqual(await manager.modelInputModalities('desktop_bundled','text-only'),['text']);
 assert.equal(observed.length,2);
 await manager.modelOptions('standalone_cli');assert.equal(observed.length,4);
});
test.after(() => rmSync(directory, { recursive: true, force: true }));

test("returning to a worktree verifies a fresh Codex resume response even for a loaded session",async()=>{
 const connection = new AppServerConnection("desktop_bundled",binary,directory,()=>{});
 connection.markThreadLoaded("original","cached-model");
 let response;
 connection.request=async(method,params)=>{assert.equal(method,"thread/resume");assert.deepEqual(params,{threadId:"original"});return response;};
 for (response of [{thread:{id:"other",cwd:directory},model:"cached-model"},
                   {thread:{id:"original",cwd:os.tmpdir()},model:"cached-model"},
                   {thread:{id:"original",cwd:directory}}]) {
   await assert.rejects(connection.ensureThreadLoaded("original",directory),/Unverified/);
 }
 response={thread:{id:"original",cwd:directory},model:"observed-model"};
 assert.equal(await connection.ensureThreadLoaded("original",directory),"observed-model");
});

test("history transport opts into experimental reads and rejects turn/resume before sending", async () => {
 const connection = new AppServerConnection("desktop_bundled", binary, directory, () => {}, undefined, true);
 try {
  for (const method of ["turn/start", "thread/resume", "thread/start", "turn/interrupt"]) await assert.rejects(connection.request(method, {}), /read methods only/);
  assert.equal(connection.isRunning(), false);
  assert.deepEqual(await connection.request("thread/read", {}), { method: "thread/read" });
  assert.equal(connection.runtimeVersion, "experimental");
 } finally { await connection.dispose(); }
});
test("oversized native frames fail before JSON parsing", async () => {
 const connection = new AppServerConnection("standalone_cli", binary, directory, () => {}, undefined, true);
 try { await assert.rejects(connection.request("thread/read", { oversize: true }), error => error.code === "history_response_too_large"); }
 finally { await connection.dispose(); }
});
test("history transport retries once and its absolute deadline never closes execution transport", async () => {
 const manager = new CodexRuntimeManager({}, () => {}, directory);
 let closed = 0;
 manager.connections.set("desktop_bundled", { close: () => closed++, dispose: async () => {} });
 manager.probe = async () => ({ binary, view: { availability: "ready" } });
 try {
  const result = await manager.historyRequest("desktop_bundled", "thread/read", { retry: true }, Date.now() + 2000);
  assert.equal(result.method, "thread/read"); assert.equal(closed, 0);
  const start = Date.now();
  await assert.rejects(manager.historyRequest("desktop_bundled", "thread/read", { hang: true }, Date.now() + 80), /timed out/i);
  assert.ok(Date.now() - start < 700); assert.equal(closed, 0);
 } finally { await manager.dispose(); }
});
