import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const sourceRoot = path.resolve(import.meta.dirname, "..");

function run(command, args, options = {}) {
  return spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env || process.env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: options.timeout || 30_000,
  });
}

function git(cwd, ...args) {
  const result = run("git", args, { cwd });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout.trim();
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function makeFixture() {
  const fixture = path.join(os.tmpdir(), `pritha-update-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const checkout = path.join(fixture, "checkout");
  const remote = path.join(fixture, "origin.git");
  const remoteWork = path.join(fixture, "remote-work");
  const scripts = path.join(checkout, "scripts");
  const lib = path.join(scripts, "lib");
  mkdirSync(lib, { recursive: true });
  mkdirSync(path.join(checkout, "interfaces", "control-center", ".next"), { recursive: true });
  copyFileSync(path.join(sourceRoot, "scripts", "pritha-instance.mjs"), path.join(scripts, "pritha-instance.mjs"));
  copyFileSync(path.join(sourceRoot, "scripts", "control-center-health.mjs"), path.join(scripts, "control-center-health.mjs"));
  writeFileSync(path.join(scripts, "control-center-runtime.mjs"), `
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
const action = process.argv[2] || "status";
const stateRoot = process.env.PRITHA_STATE_ROOT;
const pidPath = path.join(stateRoot, "setup", "fixture-runtime.pid");
const readPid = () => existsSync(pidPath) ? Number(readFileSync(pidPath, "utf8")) : null;
if (action === "start") {
  mkdirSync(path.dirname(pidPath), { recursive: true });
  const codexChatRoot = path.join(stateRoot, "codex-chat");
  mkdirSync(codexChatRoot, { recursive: true });
  writeFileSync(path.join(codexChatRoot, "registry.audit.jsonl"), "fixture audit event\\n");
  const child = spawn("npm", ["--prefix", "interfaces/control-center", "run", "start"], {
    cwd: process.env.TECHSCOPE_ROOT,
    env: process.env,
    detached: true,
    stdio: "ignore",
  });
  child.unref();
  writeFileSync(pidPath, String(child.pid));
  console.log(JSON.stringify({ ok: true, action, started: true }));
} else if (action === "stop") {
  const pid = readPid();
  if (pid && process.env.PRITHA_TEST_STOP_MODE) {
    const attemptsPath = path.join(stateRoot, "setup", "rollback-stop-attempts");
    const attempts = (existsSync(attemptsPath) ? Number(readFileSync(attemptsPath, "utf8")) : 0) + 1;
    writeFileSync(attemptsPath, String(attempts));
    const mode = process.env.PRITHA_TEST_STOP_MODE;
    if (mode === "malformed") { console.log("{"); process.exit(0); }
    if (mode === "missing-ok") { console.log("{}"); process.exit(0); }
    if (mode === "owner" || mode === "delay-always" || (mode === "delay-once" && attempts === 1)) {
      console.log(JSON.stringify({ ok: false, error: mode === "owner" ? "owner_mismatch:refusing_to_stop_foreign_listener" : "control_center_did_not_stop_within_grace_period" }));
      process.exit(1);
    }
  }
  if (pid) { try { process.kill(pid, "SIGTERM"); } catch {} }
  rmSync(pidPath, { force: true });
  console.log(JSON.stringify({ ok: true, action, stopped: true }));
} else if (action === "status") {
  const pid = readPid();
  console.log(JSON.stringify({ ok: true, process: { wrapperPid: null, childPid: pid, processGroupId: pid } }));
} else {
  console.log(JSON.stringify({ ok: false, error: "unsupported" }));
  process.exitCode = 1;
}
`);
  copyFileSync(path.join(sourceRoot, "scripts", "lib", "atomic-file.mjs"), path.join(lib, "atomic-file.mjs"));
  copyFileSync(path.join(sourceRoot, "scripts", "lib", "env.mjs"), path.join(lib, "env.mjs"));
  copyFileSync(path.join(sourceRoot, "scripts", "lib", "paths.mjs"), path.join(lib, "paths.mjs"));
  copyFileSync(path.join(sourceRoot, "scripts", "lib", "distribution-instance.mjs"), path.join(lib, "distribution-instance.mjs"));
  copyFileSync(path.join(sourceRoot, "scripts", "lib", "provider-profile.mjs"), path.join(lib, "provider-profile.mjs"));
  copyFileSync(path.join(sourceRoot, "scripts", "lib", "root-resolution.mjs"), path.join(lib, "root-resolution.mjs"));
  copyFileSync(path.join(sourceRoot, "scripts", "lib", "state-files.mjs"), path.join(lib, "state-files.mjs"));
  copyFileSync(path.join(sourceRoot, "scripts", "lib", "sqlite-snapshot.mjs"), path.join(lib, "sqlite-snapshot.mjs"));
  copyFileSync(path.join(sourceRoot, "scripts", "lib", "python-runtime.mjs"), path.join(lib, "python-runtime.mjs"));
  copyFileSync(path.join(sourceRoot, "scripts", "lib", "timeout-policy.mjs"), path.join(lib, "timeout-policy.mjs"));
  copyFileSync(path.join(sourceRoot, "scripts", "lib", "cli-args.mjs"), path.join(lib, "cli-args.mjs"));
  writeFileSync(path.join(checkout, "interfaces", "control-center", ".next", "version"), "good\n");
  writeFileSync(path.join(checkout, "interfaces", "control-center", ".next", "BUILD_ID"), "previous-build\n");
  writeFileSync(path.join(checkout, "interfaces", "control-center", "next-env.d.ts"), "stable next env\n");
  writeFileSync(path.join(checkout, "interfaces", "control-center", "tsconfig.json"), "{}\n");
  writeFileSync(path.join(checkout, "README.md"), "base\n");
  writeFileSync(path.join(checkout, ".gitignore"), "node_modules/\n.next/\n.next-pritha-staging/\n.next-pritha-previous/\n");

  git(checkout, "init", "-b", "main");
  git(checkout, "config", "user.name", "Pritha Test");
  git(checkout, "config", "user.email", "pritha-test@example.invalid");
  git(checkout, "add", ".");
  git(checkout, "commit", "-m", "base");
  git(fixture, "init", "--bare", remote);
  git(checkout, "remote", "add", "origin", remote);
  git(checkout, "push", "-u", "origin", "main");
  git(remote, "symbolic-ref", "HEAD", "refs/heads/main");

  git(fixture, "clone", remote, remoteWork);
  git(remoteWork, "config", "user.name", "Pritha Test");
  git(remoteWork, "config", "user.email", "pritha-test@example.invalid");
  writeFileSync(path.join(remoteWork, "README.md"), "remote release\n");
  git(remoteWork, "add", "README.md");
  git(remoteWork, "commit", "-m", "remote release");
  git(remoteWork, "push", "origin", "main");

  const fakeBin = path.join(fixture, "bin");
  mkdirSync(fakeBin, { recursive: true });
  const fakeNpm = path.join(fakeBin, "npm");
  writeFileSync(fakeNpm, `#!/usr/bin/env node
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const live = path.join(process.cwd(), "interfaces", "control-center", ".next");
const command = process.argv.slice(2).join(" ");
if (command.includes("run build")) {
  const target = path.join(process.cwd(), "interfaces", "control-center", process.env.PRITHA_CONTROL_CENTER_DIST_DIR || ".next");
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, "version"), (process.env.PRITHA_TEST_RELEASE_VERSION || "bad") + "\\n");
  if (process.env.PRITHA_TEST_HEALTH_FAULT !== "missing-build-id") fs.writeFileSync(path.join(target, "BUILD_ID"), "candidate-build\\n");
  fs.writeFileSync(path.join(process.cwd(), "interfaces", "control-center", "next-env.d.ts"), "generated next env\\n");
  fs.writeFileSync(path.join(process.cwd(), "interfaces", "control-center", "tsconfig.json"), "generated tsconfig\\n");
  process.exit(0);
}
if (command.includes("run start")) {
  const version = fs.readFileSync(path.join(live, "version"), "utf8").trim();
  if (version !== "good") process.exit(0);
  const port = Number(process.env.PRITHA_CONTROL_CENTER_PORT);
  const buildId = fs.readFileSync(path.join(live, "BUILD_ID"), "utf8").trim();
  const fault = buildId === "candidate-build" ? process.env.PRITHA_TEST_HEALTH_FAULT : "";
  const commit = require("node:child_process").execFileSync("git", ["rev-parse", "--short=12", "HEAD"], { encoding: "utf8" }).trim();
  let warmed = false;
  let transientVoice = false;
  http.createServer((request, response) => {
    if (request.url === "/api/diagnostics") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ modules: [], registry: [] }));
      return;
    }
    if (request.url === "/api/status") {
      warmed = true;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true }));
      return;
    }
    if (["/", "/voice", "/agents", "/task-chat", "/codex", "/settings", "/dev"].includes(request.url)) {
      if (!warmed) { response.writeHead(503); response.end("cold dynamic status"); return; }
      if (request.url === "/voice" && !transientVoice) { transientVoice = true; response.writeHead(503); response.end("cold page"); return; }
      if (fault === "timeout" && request.url === "/codex") return;
      response.writeHead(fault === "page" && request.url === "/codex" ? 500 : 200, { "content-type": "text/html" });
      response.end(fault === "no-chunks" ? "<html>Loading</html>" : '<html><script src="/_next/static/chunks/fixture.js"></script></html>');
      return;
    }
    if (request.url === "/_next/static/chunks/fixture.js") {
      response.writeHead(fault === "chunk" ? 404 : 200, { "content-type": fault === "chunk-html" ? "text/html" : "application/javascript" });
      response.end("window.fixture = true;");
      return;
    }
    response.writeHead(request.url === "/api/health" ? 200 : 404, { "content-type": "application/json" });
    response.end(JSON.stringify({
      schema: "pritha-control-center-health-v2",
      ok: request.url === "/api/health",
      service: "pritha-control-center",
      status: "ready",
      instance: { id: fault === "instance" ? "other-instance" : process.env.PRITHA_INSTANCE_ID, role: process.env.PRITHA_INSTANCE_ROLE, port },
      release: { commit: fault === "commit" ? "000000000000" : commit, buildId: fault === "build" ? "stale-build" : buildId },
    }));
  }).listen(port, "127.0.0.1");
}
`);
  chmodSync(fakeNpm, 0o755);
  const fakeNode = path.join(fakeBin, "node");
  writeFileSync(fakeNode, `#!/bin/sh
case "$1" in
  scripts/env-doctor.mjs|scripts/validate-memory.mjs) exit 0 ;;
  scripts/rebuild-memory.mjs)
    mkdir -p "$PRITHA_STATE_ROOT/memory"
    : > "$PRITHA_STATE_ROOT/memory/techscope.sqlite"
    mkdir -p "$PRITHA_AGENT_PARENT/.codex"
    printf 'runtime changed during bootstrap\n' > "$PRITHA_AGENT_PARENT/.codex/runtime-state"
    if [ "$PRITHA_TEST_MUTATE_AGENT_STATE" = "1" ]; then
      printf 'mutated registry\\n' > "$PRITHA_STATE_ROOT/agents/registry.md"
    fi
    if [ "$PRITHA_TEST_FINDER_METADATA" = "1" ]; then
      printf 'Finder display metadata\\n' > "$PRITHA_STATE_ROOT/.DS_Store"
      printf 'Finder display metadata\\n' > "$PRITHA_AGENT_PARENT/FixtureChild/.DS_Store"
    fi
    if [ "$PRITHA_TEST_MUTATE_VM_STATE" = "1" ]; then
      printf 'VM disk write\\n' >> "$PRITHA_AGENT_PARENT/FixtureChild/.runtime/vm/fixture/disk"
      printf 'VM log write\\n' >> "$PRITHA_AGENT_PARENT/FixtureChild/.runtime/vm/fixture/ha.stderr.log"
    fi
    exit 0
    ;;
esac
exec ${JSON.stringify(process.execPath)} "$@"
`);
  chmodSync(fakeNode, 0o755);
  const fakePython = path.join(fakeBin, "python3");
  writeFileSync(fakePython, "#!/bin/sh\nexit 0\n");
  chmodSync(fakePython, 0o755);
  const fakeSqlite = path.join(fakeBin, "sqlite3");
  writeFileSync(fakeSqlite, "#!/bin/sh\nprintf '1\\n'\n");
  chmodSync(fakeSqlite, 0o755);
  return { fixture, checkout, remoteWork, fakeBin };
}

function invoke(fixture, port, releaseVersion = "bad", expectedCommit = null, mutateAgentState = false, finderMetadata = false, stopMode = "", extraEnv = {}) {
  const stateRoot = path.join(fixture.fixture, "state");
  const agentParent = path.join(fixture.fixture, "agents");
  mkdirSync(agentParent, { recursive: true });
  mkdirSync(path.join(stateRoot, "agents"), { recursive: true });
  mkdirSync(path.join(agentParent, "FixtureChild"), { recursive: true });
  mkdirSync(path.join(agentParent, ".codex"), { recursive: true });
  if (!existsSync(path.join(stateRoot, "agents", "registry.md"))) writeFileSync(path.join(stateRoot, "agents", "registry.md"), "fixture registry\n");
  if (!existsSync(path.join(agentParent, "FixtureChild", "AGENTS.md"))) writeFileSync(path.join(agentParent, "FixtureChild", "AGENTS.md"), "# Fixture child\n");
  if (!existsSync(path.join(agentParent, "FixtureChild", "agent.mjs"))) writeFileSync(path.join(agentParent, "FixtureChild", "agent.mjs"), "export const ready = true;\n");
  if (!existsSync(path.join(agentParent, ".codex", "AGENTS.md"))) writeFileSync(path.join(agentParent, ".codex", "AGENTS.md"), "# Runtime metadata, not a child agent\n");
  writeFileSync(path.join(agentParent, ".codex", "runtime-state"), `${Date.now()}\n`);
  return run(process.execPath, [
    ...(extraEnv.PRITHA_INSTANCE_TEST_PRELOAD ? ["--import", extraEnv.PRITHA_INSTANCE_TEST_PRELOAD] : []),
    path.join(fixture.checkout, "scripts", "pritha-instance.mjs"),
    "update", "--apply", "--yes", ...(expectedCommit ? ["--expected-commit", expectedCommit] : []), "--json",
  ], {
    cwd: fixture.checkout,
    timeout: 20_000,
    env: {
      ...process.env,
      PATH: `${fixture.fakeBin}${path.delimiter}${process.env.PATH || ""}`,
      TECHSCOPE_ROOT: fixture.checkout,
      PRITHA_STATE_ROOT: stateRoot,
      PRITHA_AGENT_PARENT: agentParent,
      PRITHA_INSTANCE_ID: "fixture",
      PRITHA_INSTANCE_ROLE: "replica",
      PRITHA_CONTROL_CENTER_PORT: String(port),
      PRITHA_TEST_RELEASE_VERSION: releaseVersion,
      PRITHA_TEST_MUTATE_AGENT_STATE: mutateAgentState ? "1" : "0",
      PRITHA_TEST_FINDER_METADATA: finderMetadata ? "1" : "0",
      PRITHA_TEST_STOP_MODE: stopMode,
      PRITHA_UPDATE_HEALTH_TIMEOUT_MS: "1000",
      PRITHA_UPDATE_ROLLBACK_HEALTH_TIMEOUT_MS: "3000",
      PRITHA_UPDATE_HEALTH_REQUEST_TIMEOUT_MS: "500",
      PRITHA_UPDATE_STRICT_HEALTH_TIMEOUT_MS: "4000",
      ...extraEnv,
    },
  });
}

test("instance update blocks dirty/diverged trees and restores the previous build after a failed healthcheck", async () => {
  const fixture = makeFixture();
  const port = await freePort();
  let rollbackPid = null;
  try {
    writeFileSync(path.join(fixture.checkout, "dirty.txt"), "dirty\n");
    const dirty = invoke(fixture, port);
    assert.equal(dirty.status, 1);
    assert.match(dirty.stdout, /uncommitted or untracked changes/);
    rmSync(path.join(fixture.checkout, "dirty.txt"));

    const rollback = invoke(fixture, port);
    assert.equal(rollback.status, 1, rollback.stderr || rollback.stdout);
    const payload = JSON.parse(rollback.stdout);
    assert.equal(payload.status, "health-failed-rolled-back");
    assert.equal(payload.rollbackHealth.ok, true);
    assert.equal(readFileSync(path.join(fixture.checkout, "interfaces", "control-center", ".next", "version"), "utf8"), "good\n");
    assert.equal(readFileSync(path.join(fixture.checkout, "interfaces", "control-center", "next-env.d.ts"), "utf8"), "stable next env\n");
    assert.equal(readFileSync(path.join(fixture.checkout, "interfaces", "control-center", "tsconfig.json"), "utf8"), "{}\n");
    assert.equal(readFileSync(path.join(fixture.fixture, "state", "agents", "registry.md"), "utf8"), "fixture registry\n");
    assert.equal(readFileSync(path.join(fixture.fixture, "agents", "FixtureChild", "agent.mjs"), "utf8"), "export const ready = true;\n");
    const release = JSON.parse(readFileSync(payload.manifest, "utf8"));
    assert.equal(release.schema, "pritha-instance-release-v2");
    assert.equal(release.bootstrap.ok, true);
    assert.equal(release.bootstrap.memory_documents, 1);
    assert.equal(release.pre_isolation.agent_state.sha256, release.after_bootstrap_isolation.agent_state.sha256);
    assert.equal(release.pre_isolation.protected_state.sha256, release.after_bootstrap_isolation.protected_state.sha256);
    assert.equal(statSync(payload.manifest).mode & 0o777, 0o600);
    rollbackPid = payload.rollbackPid;
    assert.ok(Number.isInteger(rollbackPid));
    process.kill(rollbackPid, "SIGTERM");
    rollbackPid = null;

    writeFileSync(path.join(fixture.checkout, "local.txt"), "local\n");
    git(fixture.checkout, "add", "local.txt");
    git(fixture.checkout, "commit", "-m", "local divergence");
    writeFileSync(path.join(fixture.remoteWork, "remote.txt"), "remote\n");
    git(fixture.remoteWork, "add", "remote.txt");
    git(fixture.remoteWork, "commit", "-m", "remote divergence");
    git(fixture.remoteWork, "push", "origin", "main");

    const diverged = invoke(fixture, port);
    assert.equal(diverged.status, 1);
    assert.match(diverged.stdout, /diverged or cannot fast-forward/);
  } finally {
    if (rollbackPid) {
      try { process.kill(rollbackPid, "SIGTERM"); } catch { /* already stopped */ }
    }
    rmSync(fixture.fixture, { recursive: true, force: true });
  }
});

test("instance update pins the target and preserves agent fingerprints through a successful release", async () => {
  const fixture = makeFixture();
  const port = await freePort();
  let pid = null;
  try {
    const vm = path.join(fixture.fixture, "agents/FixtureChild/.runtime/vm/fixture");
    mkdirSync(vm, { recursive: true });
    writeFileSync(path.join(vm, "disk"), "initial disk\n");
    writeFileSync(path.join(vm, "ha.stderr.log"), "initial log\n");
    const target = git(fixture.remoteWork, "rev-parse", "HEAD");
    const deployed = invoke(fixture, port, "good", target, false, true, "", { PRITHA_TEST_MUTATE_VM_STATE: "1" });
    assert.equal(deployed.status, 0, deployed.stderr || deployed.stdout);
    const payload = JSON.parse(deployed.stdout);
    assert.equal(payload.status, "deployed");
    assert.equal(payload.finalHead, target);
    assert.equal(payload.finalGitClean, true);
    assert.equal(payload.health.ok, true);
    assert.equal(payload.health.warmup.ok, true);
    assert.equal(payload.health.strict.ok, true);
    assert.equal(payload.health.strict.releaseMatch, true);
    assert.equal(payload.health.strict.payload.pages.length, 7);
    assert.equal(payload.health.strict.payload.pages.find(page => page.path === "/voice").attempts, 2);
    assert.equal(payload.health.strict.payload.chunks.length, 1);
    assert.equal(payload.health.strict.payload.checks.find((item) => item.id === "health-contract").release.buildId, "candidate-build");
    assert.equal(payload.isolationMatch, true);
    assert.deepEqual(payload.pre_isolation.child_agent_folders, payload.postIsolation.child_agent_folders);
    assert.deepEqual(payload.postIsolation.child_agent_folders[0].fingerprint.mutable_vm_files, [
      ".runtime/vm/fixture/disk", ".runtime/vm/fixture/ha.stderr.log",
    ]);
    assert.match(readFileSync(path.join(vm, "disk"), "utf8"), /VM disk write/);
    assert.match(readFileSync(path.join(vm, "ha.stderr.log"), "utf8"), /VM log write/);
    assert.equal(payload.memoryDocuments, 1);
    assert.equal(payload.pre_isolation.agent_state.sha256, payload.postIsolation.agent_state.sha256);
    assert.equal(payload.pre_isolation.protected_state.sha256, payload.postIsolation.protected_state.sha256);
    assert.deepEqual(payload.postIsolation.protected_state.ignored_regular_files, [".DS_Store"]);
    assert.equal(readFileSync(path.join(fixture.fixture, "state", ".DS_Store"), "utf8"), "Finder display metadata\n");
    assert.equal(readFileSync(path.join(fixture.fixture, "agents", "FixtureChild", ".DS_Store"), "utf8"), "Finder display metadata\n");
    assert.equal(readFileSync(path.join(fixture.fixture, "state", "agents", "registry.md"), "utf8"), "fixture registry\n");
    assert.equal(readFileSync(path.join(fixture.fixture, "agents", "FixtureChild", "agent.mjs"), "utf8"), "export const ready = true;\n");
    pid = payload.pid;
    process.kill(pid, "SIGTERM");
    pid = null;
  } finally {
    if (pid) {
      try { process.kill(pid, "SIGTERM"); } catch { /* already stopped */ }
    }
    rmSync(fixture.fixture, { recursive: true, force: true });
  }
});

for (const fault of ["chunk", "chunk-html", "page", "no-chunks", "build", "commit", "instance", "timeout"]) {
  test(`instance update rolls back after a ${fault} fault despite a reachable health endpoint`, async () => {
    const fixture = makeFixture();
    let pid;
    try {
      const result = invoke(fixture, await freePort(), "good", null, false, false, "", { PRITHA_TEST_HEALTH_FAULT: fault });
      const payload = JSON.parse(result.stdout);
      pid = payload.rollbackPid || payload.pid;
      assert.equal(result.status, 1, result.stderr || result.stdout);
      assert.equal(payload.status, "health-failed-rolled-back");
      assert.equal(payload.health.ok, false);
      assert.equal(payload.rollbackHealth.ok, true);
      assert.equal(payload.rollbackHealth.strict.releaseMatch, true);
      assert.equal(payload.rollbackHealth.strict.payload.pages.length, 7);
      assert.equal(readFileSync(path.join(fixture.checkout, "interfaces/control-center/.next/BUILD_ID"), "utf8").trim(), "previous-build");
      const receipt = JSON.parse(readFileSync(payload.manifest, "utf8"));
      assert.equal(receipt.failed_stop.ok, true);
      assert.equal(receipt.build_id, "candidate-build");
      assert.equal(receipt.previous_build_id, "previous-build");
    } finally {
      if (pid) { try { process.kill(pid, "SIGTERM"); } catch {} }
      rmSync(fixture.fixture, { recursive: true, force: true });
    }
  });
}

test("instance update requires a staged build identity before stopping the service", async () => {
  const fixture = makeFixture();
  try {
    const result = invoke(fixture, await freePort(), "good", null, false, false, "", { PRITHA_TEST_HEALTH_FAULT: "missing-build-id" });
    assert.equal(result.status, 1);
    assert.equal(JSON.parse(result.stdout).status, "build-identity-unavailable");
    assert.equal(existsSync(path.join(fixture.fixture, "state/setup/fixture-runtime.pid")), false);
    assert.equal(readFileSync(path.join(fixture.checkout, "interfaces/control-center/.next/BUILD_ID"), "utf8").trim(), "previous-build");
  } finally { rmSync(fixture.fixture, { recursive: true, force: true }); }
});

test("invalid release timeout stops before advancing the checkout or rebuilding memory", async () => {
  const fixture = makeFixture();
  try {
    const before = git(fixture.checkout, "rev-parse", "HEAD");
    const result = invoke(fixture, await freePort(), "good", null, false, false, "", { PRITHA_UPDATE_STRICT_HEALTH_TIMEOUT_MS: "Infinity" });
    assert.equal(result.status, 1);
    assert.match(JSON.parse(result.stdout).error, /PRITHA_UPDATE_STRICT_HEALTH_TIMEOUT_MS must be/);
    assert.equal(git(fixture.checkout, "rev-parse", "HEAD"), before);
    assert.equal(existsSync(path.join(fixture.fixture, "state/memory/techscope.sqlite")), false);
  } finally { rmSync(fixture.fixture, { recursive: true, force: true }); }
});

test("instance update stops before the UI swap when bootstrap changes local agent state", async () => {
  const fixture = makeFixture();
  const port = await freePort();
  try {
    const target = git(fixture.remoteWork, "rev-parse", "HEAD");
    const result = invoke(fixture, port, "good", target, true);
    assert.equal(result.status, 1, result.stderr || result.stdout);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.status, "instance-isolation-changed");
    assert.equal(payload.isolationMatch, false);
    assert.equal(readFileSync(path.join(fixture.checkout, "interfaces", "control-center", ".next", "version"), "utf8"), "good\n");
  } finally {
    rmSync(fixture.fixture, { recursive: true, force: true });
  }
});

test("Finder exception protects other dotfiles and similarly named directories or symlinks", async () => {
  const fixture = makeFixture();
  const state = path.join(fixture.fixture, "state");
  const agents = path.join(fixture.fixture, "agents");
  mkdirSync(state);
  mkdirSync(agents);
  const port = await freePort();
  const snapshot = () => {
    const result = run(process.execPath, [path.join(fixture.checkout, "scripts/pritha-instance.mjs"), "status", "--json"], {
      cwd: fixture.checkout,
      env: { ...process.env, TECHSCOPE_ROOT: fixture.checkout, PRITHA_STATE_ROOT: state, PRITHA_AGENT_PARENT: agents, PRITHA_INSTANCE_ID: "fixture", PRITHA_CONTROL_CENTER_PORT: String(port) },
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return JSON.parse(result.stdout).isolation.protected_state.sha256;
  };
  try {
    const empty = snapshot();
    const metadata = path.join(state, ".DS_Store");
    writeFileSync(metadata, "Finder");
    assert.equal(snapshot(), empty);
    writeFileSync(path.join(state, ".operator-state"), "private setting");
    const protectedFile = snapshot();
    assert.notEqual(protectedFile, empty);
    rmSync(metadata);
    symlinkSync("first", metadata);
    const firstLink = snapshot();
    assert.notEqual(firstLink, protectedFile);
    rmSync(metadata);
    symlinkSync("second", metadata);
    assert.notEqual(snapshot(), firstLink);
    rmSync(metadata);
    mkdirSync(metadata);
    writeFileSync(path.join(metadata, "settings.json"), "{}");
    assert.notEqual(snapshot(), protectedFile);
  } finally { rmSync(fixture.fixture, { recursive: true, force: true }); }
});

test("mutable child VM contents preserve configuration, file types and primary state checks", async () => {
  const fixture = makeFixture();
  const state = path.join(fixture.fixture, "state");
  const agents = path.join(fixture.fixture, "agents");
  const child = path.join(agents, "FixtureChild");
  const vm = path.join(child, ".runtime/vm/fixture");
  const disk = path.join(vm, "disk");
  const port = await freePort();
  mkdirSync(state);
  mkdirSync(vm, { recursive: true });
  writeFileSync(path.join(child, "AGENTS.md"), "# Fixture child\n");
  const snapshot = () => {
    const result = run(process.execPath, [path.join(fixture.checkout, "scripts/pritha-instance.mjs"), "status", "--json"], {
      cwd: fixture.checkout,
      env: { ...process.env, PRITHA_ROOT: fixture.checkout, TECHSCOPE_ROOT: fixture.checkout, PRITHA_STATE_ROOT: state, PRITHA_AGENT_PARENT: agents, PRITHA_INSTANCE_ID: "fixture", PRITHA_CONTROL_CENTER_PORT: String(port) },
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return JSON.parse(result.stdout).isolation;
  };
  const childHash = () => snapshot().child_agent_folders[0].fingerprint.sha256;
  try {
    writeFileSync(disk, "disk contents");
    writeFileSync(path.join(vm, "ha.stdout.log"), "log contents");
    const original = childHash();
    writeFileSync(disk, "different disk contents and size");
    writeFileSync(path.join(vm, "ha.stdout.log"), "growing log contents");
    assert.equal(childHash(), original);
    for (const relative of ["agent.mjs", ".runtime/vm/fixture/config.yaml", ".runtime/vm/fixture/disk.backup", ".runtime/vm/fixture/other.log", ".runtime/disk"]) {
      const file = path.join(child, relative);
      writeFileSync(file, "first");
      const first = childHash();
      writeFileSync(file, "second");
      assert.notEqual(childHash(), first, `${relative} contents must stay protected`);
      rmSync(file);
    }
    const mode = statSync(disk).mode & 0o7777;
    chmodSync(disk, mode ^ 0o100);
    assert.notEqual(childHash(), original, "runtime file permissions must stay protected");
    chmodSync(disk, mode);
    rmSync(disk);
    const missing = childHash();
    assert.notEqual(missing, original, "removing a disk must stay detectable");
    symlinkSync("first-target", disk);
    const linked = childHash();
    assert.notEqual(linked, original);
    assert.deepEqual(snapshot().child_agent_folders[0].fingerprint.mutable_vm_files, [".runtime/vm/fixture/ha.stdout.log"]);
    rmSync(disk);
    symlinkSync("second-target", disk);
    assert.notEqual(childHash(), linked, "symlink targets must stay protected");
    rmSync(disk);
    mkdirSync(disk);
    assert.notEqual(childHash(), original, "a directory must not be treated as a mutable disk file");
    writeFileSync(path.join(disk, "config.json"), "first");
    const directory = childHash();
    writeFileSync(path.join(disk, "config.json"), "second");
    assert.notEqual(childHash(), directory);
    const primaryDisk = path.join(state, ".runtime/vm/fixture/disk");
    mkdirSync(path.dirname(primaryDisk), { recursive: true });
    writeFileSync(primaryDisk, "first");
    const primary = snapshot().protected_state.sha256;
    writeFileSync(primaryDisk, "second");
    assert.notEqual(snapshot().protected_state.sha256, primary, "the exception must not apply to primary state");
  } finally { rmSync(fixture.fixture, { recursive: true, force: true }); }
});

test("rollback retries an owned child's delayed stop once before restoring the previous build", async () => {
  const fixture = makeFixture();
  let pid = null;
  try {
    const result = invoke(fixture, await freePort(), "bad", null, false, false, "delay-once");
    assert.equal(result.status, 1, result.stderr || result.stdout);
    const payload = JSON.parse(result.stdout);
    pid = payload.rollbackPid;
    assert.equal(payload.status, "health-failed-rolled-back");
    assert.equal(payload.rollbackHealth.ok, true);
    const manifest = JSON.parse(readFileSync(payload.manifest, "utf8"));
    assert.equal(manifest.failed_stop.ok, true);
    assert.equal(manifest.failed_stop.error, null);
    assert.equal(manifest.failed_stop.previousAttempt.payload.error, "control_center_did_not_stop_within_grace_period");
    assert.equal(readFileSync(path.join(fixture.fixture, "state", "setup", "rollback-stop-attempts"), "utf8"), "2");
    assert.equal(readFileSync(path.join(fixture.checkout, "interfaces", "control-center", ".next", "version"), "utf8"), "good\n");
  } finally {
    if (pid) { try { process.kill(pid, "SIGTERM"); } catch { /* already stopped */ } }
    rmSync(fixture.fixture, { recursive: true, force: true });
  }
});

for (const mode of ["delay-always", "owner", "malformed", "missing-ok"]) {
  test(`rollback preserves both builds when managed stop is unconfirmed: ${mode}`, async () => {
    const fixture = makeFixture();
    try {
      const result = invoke(fixture, await freePort(), "bad", null, false, false, mode);
      assert.equal(result.status, 1, result.stderr || result.stdout);
      const payload = JSON.parse(result.stdout);
      assert.equal(payload.status, "rollback-stop-failed");
      assert.equal(payload.failureReason, "health-failed");
      assert.equal(payload.rollbackPerformed, false);
      assert.equal(payload.rollbackPid, undefined);
      const manifest = JSON.parse(readFileSync(payload.manifest, "utf8"));
      assert.equal(manifest.rollback_performed, false);
      assert.equal(manifest.failed_stop.ok, false);
      assert.equal(readFileSync(path.join(fixture.fixture, "state", "setup", "rollback-stop-attempts"), "utf8"), mode === "delay-always" ? "2" : "1");
      const ui = path.join(fixture.checkout, "interfaces", "control-center");
      assert.equal(readFileSync(path.join(ui, ".next", "version"), "utf8"), "bad\n");
      assert.equal(readFileSync(path.join(ui, ".next-pritha-previous", "version"), "utf8"), "good\n");
      assert.equal(readFileSync(path.join(path.dirname(payload.manifest), "previous.next", "version"), "utf8"), "good\n");
    } finally {
      const pidFile = path.join(fixture.fixture, "state", "setup", "fixture-runtime.pid");
      if (existsSync(pidFile)) { try { process.kill(Number(readFileSync(pidFile, "utf8")), "SIGTERM"); } catch { /* fixture child already exited */ } }
      rmSync(fixture.fixture, { recursive: true, force: true });
    }
  });
}

test("verified deployment is recorded before a failed retired-build cleanup", async () => {
  const fixture = makeFixture(), port = await freePort(); let pid;
  try {
    const target = git(fixture.remoteWork, "rev-parse", "HEAD");
    const preload = path.join(fixture.fixture, "cleanup-fault.mjs");
    const evidencePath = path.join(fixture.fixture, "cleanup-evidence.json");
    writeFileSync(preload, `
import fs from "node:fs";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";
const original = fs.rmSync; let retiredCalls = 0;
fs.rmSync = (file, options) => {
  if (String(file).endsWith("/.next-pritha-previous") && ++retiredCalls === 2) {
    const releases = path.join(process.env.PRITHA_STATE_ROOT, "releases");
    const manifests = fs.readdirSync(releases).map(name => path.join(releases, name, "release.json")).filter(file => fs.existsSync(file));
    fs.writeFileSync(${JSON.stringify(evidencePath)}, JSON.stringify({ options, receipt: manifests.length ? JSON.parse(fs.readFileSync(manifests[0], "utf8")) : null }));
    const error = new Error("retired Finder metadata remains"); error.code = "ENOTEMPTY"; throw error;
  }
  return original(file, options);
};
syncBuiltinESMExports();
`);
    const deployed = invoke(fixture, port, "good", target, false, false, "", { PRITHA_INSTANCE_TEST_PRELOAD: preload });
    const payload = JSON.parse(deployed.stdout);
    const runtimePid = path.join(fixture.fixture, "state/setup/fixture-runtime.pid");
    pid = existsSync(runtimePid) ? Number(readFileSync(runtimePid, "utf8")) : payload.pid;
    assert.equal(deployed.status, 0, deployed.stderr || deployed.stdout);
    assert.equal(payload.status, "deployed");
    assert.equal(payload.health.ok, true);
    assert.equal(payload.isolationMatch, true);
    assert.equal(payload.finalHead, target);
    assert.equal(payload.finalGitClean, true);
    const evidence = JSON.parse(readFileSync(evidencePath, "utf8"));
    assert.equal(evidence.receipt.status, "deployed");
    assert.equal(evidence.receipt.cleanup.status, "pending");
    assert.equal(evidence.receipt.final_head, target);
    assert.equal(evidence.receipt.health.ok, true);
    assert.equal(evidence.options.maxRetries, 5);
    assert.equal(evidence.options.retryDelay, 100);
    const manifest = JSON.parse(readFileSync(payload.manifest, "utf8"));
    assert.equal(manifest.status, "deployed");
    assert.equal(manifest.cleanup.status, "pending");
    assert.equal(manifest.cleanup.code, "ENOTEMPTY");
    assert.deepEqual(payload.cleanup, manifest.cleanup);
    assert.equal(existsSync(manifest.cleanup.path), true);
    assert.equal(readFileSync(path.join(fixture.checkout, "interfaces/control-center/.next/BUILD_ID"), "utf8").trim(), "candidate-build");
    assert.equal(statSync(payload.manifest).mode & 0o777, 0o600);
  } finally {
    if (pid) { try { process.kill(pid, "SIGTERM"); } catch {} }
    rmSync(fixture.fixture, { recursive: true, force: true });
  }
});


test("cleanup receipt update failure retains the earlier verified deployment atomically", async () => {
  const fixture = makeFixture(), port = await freePort(); let pid;
  try {
    const target = git(fixture.remoteWork, "rev-parse", "HEAD");
    const preload = path.join(fixture.fixture, "receipt-fault.mjs");
    writeFileSync(preload, `
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const original = fs.renameSync; let receiptWrites = 0;
fs.renameSync = (from, to) => {
  if (String(to).endsWith("/release.json") && ++receiptWrites === 2) {
    const error = new Error("fixture cannot replace cleanup receipt"); error.code = "ENOSPC"; throw error;
  }
  return original(from, to);
};
syncBuiltinESMExports();
`);
    const deployed = invoke(fixture, port, "good", target, false, false, "", { PRITHA_INSTANCE_TEST_PRELOAD: preload });
    const payload = JSON.parse(deployed.stdout);
    const runtimePid = path.join(fixture.fixture, "state/setup/fixture-runtime.pid");
    pid = existsSync(runtimePid) ? Number(readFileSync(runtimePid, "utf8")) : payload.pid;
    assert.equal(deployed.status, 0, deployed.stderr || deployed.stdout);
    assert.equal(payload.status, "deployed");
    assert.equal(payload.health.ok, true);
    assert.equal(payload.isolationMatch, true);
    assert.equal(payload.cleanup.status, "complete");
    assert.equal(payload.cleanupReceiptError.code, "ENOSPC");
    assert.equal(existsSync(payload.cleanup.path), false);
    const manifest = JSON.parse(readFileSync(payload.manifest, "utf8"));
    assert.equal(manifest.status, "deployed");
    assert.equal(manifest.final_head, target);
    assert.equal(manifest.health.ok, true);
    assert.equal(manifest.cleanup.status, "pending");
    assert.equal(statSync(payload.manifest).mode & 0o777, 0o600);
  } finally {
    if (pid) { try { process.kill(pid, "SIGTERM"); } catch {} }
    rmSync(fixture.fixture, { recursive: true, force: true });
  }
});
