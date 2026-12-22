import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readProjectManifestAsync, readProjectMetadataAsync } from "../scripts/agents-mother/project-metadata-async.mjs";
import ts from "../interfaces/control-center/node_modules/typescript/lib/typescript.js";

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), "pritha-project-metadata-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, "operations"));
  return root;
}

test("bounded worker reads manifest and credential metadata without modifying the project", async t => {
  const root = fixture(t);
  writeFileSync(path.join(root, "operations/manifest.json"), JSON.stringify({ agent: "fixture", health_command: { argv: ["node", "health.mjs"] } }));
  writeFileSync(path.join(root, ".env.example"), "DEMO_API_KEY=\n");
  writeFileSync(path.join(root, ".env.local"), "DEMO_API_KEY=synthetic-value\n", { mode: 0o600 });
  const result = await readProjectMetadataAsync(root);
  assert.equal(result.manifest.manifest.agent, "fixture");
  assert.equal(result.manifest.issue, null);
  assert.equal(result.envExample.status, "read");
  assert.equal(result.envLocal.text, "DEMO_API_KEY=synthetic-value\n");
  assert.equal(result.envLocal.mode, "0600");
});

test("the directory worker returns only the bounded operations manifest", async t => {
  const root = fixture(t);
  const manifest = { agent: "fixture", control_center_managed: true };
  writeFileSync(path.join(root, "operations/manifest.json"), JSON.stringify(manifest));
  writeFileSync(path.join(root, ".env.local"), "PRIVATE_FIXTURE=detail-only\n");
  const worker = spawnSync(process.execPath, ["scripts/agents-mother/project-metadata-worker.mjs", root, "--manifest-only"], { encoding: "utf8" });
  assert.equal(worker.status, 0);
  const read = { manifest, present: true, issue: null };
  assert.deepEqual(JSON.parse(worker.stdout), { schema: "pritha-project-metadata-v1", manifest: read });
  assert.deepEqual(await readProjectManifestAsync(root), read);
});

test("overlapping manifest reads share one worker and stay separate from credential reads", async t => {
  const project = fixture(t);
  const codeRoot = path.join(project, "host");
  const workers = path.join(codeRoot, "scripts/agents-mother");
  const counts = path.join(project, "reads");
  const worker = new URL("../scripts/agents-mother/project-metadata-worker.mjs", import.meta.url);
  mkdirSync(workers, { recursive: true });
  writeFileSync(path.join(workers, "project-metadata-worker.mjs"),
    `import {appendFileSync} from "node:fs"; appendFileSync(${JSON.stringify(counts)}, (process.argv[3] || "detail") + "\\n"); await import(${JSON.stringify(worker.href)});`);
  const file = path.join(project, "operations/manifest.json");
  writeFileSync(file, '{"agent":"fixture"}');
  const manifest = () => readProjectManifestAsync(project, { codeRoot });
  const [a, b, detail] = await Promise.all([manifest(), manifest(), readProjectMetadataAsync(project, { codeRoot })]);
  assert.deepEqual(a, b);
  assert.deepEqual(a, detail.manifest);
  assert.equal(a.manifest.agent, "fixture");
  assert.deepEqual(readFileSync(counts, "utf8").trim().split("\n").sort(), ["--manifest-only", "detail"]);
  rmSync(file);
  assert.deepEqual(await manifest(), { manifest: null, present: false, issue: null });
});

test("missing metadata differs from symlinks and special files", async t => {
  const root = fixture(t);
  const absent = await readProjectMetadataAsync(root);
  assert.equal(absent.manifest.present, false);
  assert.equal(absent.manifest.issue, null);
  assert.equal(absent.envLocal.status, "missing");
  writeFileSync(path.join(root, "private-source"), "DO_NOT_DISCLOSE");
  symlinkSync(path.join(root, "private-source"), path.join(root, ".env.local"));
  assert.equal(spawnSync("mkfifo", [path.join(root, "operations/manifest.json")]).status, 0);
  const unsafe = await readProjectMetadataAsync(root);
  assert.equal(unsafe.manifest.issue, "operations-manifest-invalid-or-unsafe");
  assert.equal(unsafe.envLocal.status, "unavailable");
  assert.doesNotMatch(JSON.stringify(unsafe), /DO_NOT_DISCLOSE/);
});

test("blocked OS file opens cannot freeze the host or outlive the queued request deadline", async t => {
  const root = fixture(t);
  const codeRoot = path.join(root, "host");
  mkdirSync(path.join(codeRoot, "scripts/agents-mother"), { recursive: true });
  const fifo = path.join(root, "blocked-open");
  assert.equal(spawnSync("mkfifo", [fifo]).status, 0);
  writeFileSync(path.join(codeRoot, "scripts/agents-mother/project-metadata-worker.mjs"),
    `import {readFileSync} from 'node:fs'; process.on('SIGTERM',()=>{}); readFileSync(${JSON.stringify(fifo)});`);
  let ticks = 0;
  const ticker = setInterval(() => { ticks++; }, 10);
  const started = Date.now();
  try {
    const results = await Promise.all(Array.from({ length: 8 }, () => readProjectMetadataAsync(root, { codeRoot, timeoutMs: 250 })));
    assert.ok(ticks >= 5, "host event loop must remain responsive during blocked file opens");
    assert.ok(Date.now() - started < 1800, "queue wait belongs to the same deadline");
    assert.ok(results.every(result => result.manifest.issue === "project-metadata-timeout"));
    assert.ok(results.every(result => result.envLocal.status === "unavailable" && !result.envLocal.text));
  } finally { clearInterval(ticker); }
});

test("production card starts result verification while project metadata is still pending", async () => {
  const source = readFileSync("interfaces/control-center/src/lib/control-center/server.ts", "utf8");
  const tree = ts.createSourceFile("server.ts", source, ts.ScriptTarget.Latest, true);
  const declaration = tree.statements.find(item => ts.isFunctionDeclaration(item) && item.name?.text === "buildAgent");
  const code = ts.transpileModule(declaration.getText(tree), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  let rejectMetadata, readinessStarted = false;
  const pendingMetadata = new Promise((_, reject) => { rejectMetadata = reject; });
  const build = new Function("path", "readAgentResultReadinessAsync", "resolvePrithaStateRoot", "resolvePrithaAgentParent", `${code}\nreturn buildAgent;`)(
    path, () => { readinessStarted = true; return Promise.resolve({}); }, () => "/state", () => "/children",
  );
  const sentinel = new Error("end isolated probe scenario");
  const pending = build("/host", { id: "fixture", projectPath: "/children/project", identityStatus: "current" }, Promise.resolve({}), pendingMetadata);
  try { assert.equal(readinessStarted, true, "independent deadlines must overlap, not add to page latency"); }
  finally { rejectMetadata(sentinel); await assert.rejects(pending, error => error === sentinel); }
});
