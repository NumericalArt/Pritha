import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os, { availableParallelism } from "node:os";
import path from "node:path";
import { OTHER_CHECKS_ALLOWANCE_MS, QUALITY_GATE_TIMEOUT_MS, UNIT_TEST_TIMEOUT_MS } from "../scripts/lib/quality-limits.mjs";

test("quality-gate schedules every unit test file once with bounded concurrency", () => {
  const result = spawnSync("node", ["scripts/quality-gate.mjs", "--dry-run", "--json"], {
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.schema, "techscope-quality-gate-v1");
  assert.equal(payload.status, "planned");
  assert.equal(payload.failed, 0);
  assert.deepEqual(
    payload.checks.map((check) => check.id),
    [
      "env-doctor",
      "privacy-audit",
      "validate-memory",
      "rebuild-memory",
      "smoke-test",
      "unit-tests",
      "agents-mother-test",
      "telegram-dry-run",
    ],
  );
  assert.ok(payload.checks.every((check) => check.status === "planned"));
  const files = readdirSync("tests", { recursive: true })
    .filter(file => file.endsWith(".test.mjs"))
    .map(file => path.join("tests", file))
    .sort();
  const workers = Math.min(3, availableParallelism());
  assert.equal(payload.checks.find(check => check.id === "unit-tests").command,
    ["node", "--test", `--test-concurrency=${workers}`, ...files].join(" "));
});

test("quality-gate simulated failure returns a clear failing check", () => {
  const result = spawnSync("node", ["scripts/quality-gate.mjs", "--dry-run", "--json", "--simulate-fail=smoke-test"], {
    encoding: "utf8",
  });
  assert.notEqual(result.status, 0);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.status, "fail");
  assert.equal(payload.failed, 1);
  const failed = payload.checks.find((check) => check.id === "smoke-test");
  assert.equal(failed.status, "fail");
  assert.match(failed.stderr, /simulated failure for smoke-test/);
});

test("quality-gate emits GitHub annotations without breaking JSON output", () => {
  const result = spawnSync("node", [
    "scripts/quality-gate.mjs",
    "--dry-run",
    "--json",
    "--github-annotations",
    "--simulate-fail=smoke-test",
  ], {
    encoding: "utf8",
  });
  assert.notEqual(result.status, 0);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.failed, 1);
  assert.match(result.stderr, /::error title=Quality gate failed%3A Smoke test::/);
  assert.match(result.stderr, /Command: node scripts\/smoke-test\.mjs/);
});

test("quality-gate markdown output includes a summary table", () => {
  const result = spawnSync("node", ["scripts/quality-gate.mjs", "--dry-run", "--markdown"], {
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /# Pritha Quality Gate: planned/);
  assert.match(result.stdout, /\| Status \| Check \| Command \| Duration \|/);
});

test("quality-gate self-test profile omits heavier Agents Mother inspection", () => {
  const result = spawnSync("node", ["scripts/quality-gate.mjs", "--profile", "self-test", "--dry-run", "--json"], {
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.profile, "self-test");
  assert.deepEqual(
    payload.checks.map((check) => check.id),
    ["env-doctor", "privacy-audit", "validate-memory", "rebuild-memory", "smoke-test", "unit-tests", "telegram-dry-run"],
  );
});

test("the unit tests have thirty minutes, and every script that starts the gate waits longer than that", () => {
  // The limits stop a run that hangs. They were raised on 2026-12-04 by the user's decision, when the
  // suite had outgrown fifteen minutes; a change of these numbers is a decision, not a repair.
  assert.equal(UNIT_TEST_TIMEOUT_MS, 30 * 60 * 1000);
  assert.equal(OTHER_CHECKS_ALLOWANCE_MS, 5 * 60 * 1000);
  assert.equal(QUALITY_GATE_TIMEOUT_MS, UNIT_TEST_TIMEOUT_MS + OTHER_CHECKS_ALLOWANCE_MS);

  const read = file => readFileSync(file, "utf8");
  const gate = read("scripts/quality-gate.mjs");
  assert.match(gate, /import \{ UNIT_TEST_TIMEOUT_MS \} from "\.\/lib\/quality-limits\.mjs";/);
  assert.match(gate, /\["unit-tests", "Unit tests", "node", \["--test", [^\n]+, \.\.\.unitTestFiles\], \{\n    timeoutMs: UNIT_TEST_TIMEOUT_MS,/);

  // The scripts that start the gate take their wait from the same place, so none of them can end a
  // gate whose unit tests are still inside their limit. `starts` is how often a file starts the gate;
  // the self-test also starts it once as a dry run, which runs no test.
  const callers = {
    "scripts/self-test.mjs": { starts: 2, call: /\["scripts\/quality-gate\.mjs", "--profile", "self-test", "--json"\], \{ timeoutMs: QUALITY_GATE_TIMEOUT_MS \}\)/ },
    "scripts/setup.mjs": { starts: 1, call: /run\("node", \["scripts\/quality-gate\.mjs"\], \{ timeoutMs: QUALITY_GATE_TIMEOUT_MS \}\)/ },
    "scripts/audit-report.mjs": { starts: 1, call: /runSyncProbe\("node", \["scripts\/quality-gate\.mjs", "--json"\], \{\n    cwd: ROOT,\n    encoding: "utf8",\n    stdio: \["ignore", "pipe", "pipe"\],\n    timeout: QUALITY_GATE_TIMEOUT_MS,/ },
  };
  const startsOf = source => source.split('["scripts/quality-gate.mjs"').length - 1;
  for (const [file, { starts, call }] of Object.entries(callers)) {
    const source = read(file);
    assert.match(source, /import \{ QUALITY_GATE_TIMEOUT_MS \} from "\.\/lib\/quality-limits\.mjs";/, file);
    assert.match(source, call, file);
    assert.equal(startsOf(source), starts, `${file} starts the gate nowhere else`);
  }
  // No other script starts the gate: a new one has to be listed here and take the same wait.
  const others = readdirSync("scripts", { recursive: true })
    .filter(name => /\.mjs$/.test(name)).map(name => path.join("scripts", name))
    .filter(file => !Object.hasOwn(callers, file) && startsOf(read(file)) > 0);
  assert.deepEqual(others, []);
  // The setup announces the wait on stderr, so that `--json` still prints one document.
  assert.match(read("scripts/setup.mjs"), /if \(!skipQuality\) console\.error\("Running the quality gate with the whole unit suite\./);
});

test("the audit report renders a gate result it is given, without starting the gate", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "pritha-audit-report-"));
  try {
    const input = path.join(directory, "gate.json"), output = path.join(directory, "report.md");
    writeFileSync(input, JSON.stringify({
      schema: "techscope-quality-gate-v1", status: "pass", failed: 0, createdAt: "2026-12-04T10:00:00.000Z",
      checks: [{ id: "unit-tests", name: "Unit tests", command: "node --test", status: "pass", durationMs: 1016000 }],
    }));
    const started = Date.now();
    const result = spawnSync("node", ["scripts/audit-report.mjs", "--phase", "16", "--title", "Fixture report", "--output", output, "--input", input], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.ok(Date.now() - started < 30000, "a given result is rendered at once");
    const report = readFileSync(output, "utf8");
    assert.match(report, /\| pass \| Unit tests \| `node --test` \| 1016000ms \|/);
    assert.match(report, /- Status: `pass`/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
