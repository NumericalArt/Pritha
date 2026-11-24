import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkRepositorySecrets, findGitleaks, plantedToken, scannerSelfCheck } from "../scripts/lib/secret-scan.mjs";

test("the gitleaks configuration starts from the default rules", () => {
  const config = readFileSync(".gitleaks.toml", "utf8");
  // Without this block gitleaks loads no rules and reports every repository as clean.
  assert.match(config, /^\[extend\]\nuseDefault = true$/m);
  assert.match(config, /^\[allowlist\]$/m);
});

test("the ignore list holds only reviewed fingerprints with a stated reason", () => {
  const lines = readFileSync(".gitleaksignore", "utf8").split("\n").filter(Boolean);
  const fingerprints = lines.filter((line) => !line.startsWith("#"));
  assert.ok(fingerprints.length > 0 && fingerprints.length <= 40);
  for (const line of fingerprints) assert.match(line, /^[0-9a-f]{40}:[^:\s]+:[a-z0-9-]+:\d+$/, line);
  assert.equal(new Set(fingerprints).size, fingerprints.length);
  // Every group of fingerprints follows a comment that says why it is not a secret.
  let reason = false;
  for (const line of lines.slice(3)) {
    if (line.startsWith("#")) reason = true;
    else assert.equal(reason, true, `no reason above ${line}`);
  }
});

test("the planted probe value is assembled at run time", () => {
  assert.match(plantedToken(), /^ghp_[A-Za-z0-9]{36}$/);
  for (const file of ["scripts/lib/secret-scan.mjs", "scripts/secret-scan.mjs", "tests/secret-scan.test.mjs"]) {
    assert.equal(readFileSync(file, "utf8").includes(plantedToken()), false, `${file} must not contain the probe value`);
  }
});

test("a missing scanner is reported, never read as a clean result", () => {
  assert.equal(findGitleaks({ PATH: "" }), "");
  const result = checkRepositorySecrets({ root: process.cwd(), binary: "" });
  assert.equal(result.status, "missing");
  assert.match(result.detail, /not scanned/);
});

test("where gitleaks is installed, a configuration without rules fails the self-check", () => {
  const binary = findGitleaks();
  // The CI secret-scan job always has the binary. A machine without it has nothing to probe.
  if (!binary) return;
  const directory = mkdtempSync(path.join(os.tmpdir(), "pritha-secret-config-"));
  try {
    const empty = path.join(directory, "no-rules.toml");
    writeFileSync(empty, "[allowlist]\ndescription = \"an allowlist alone defines no rules\"\npaths = ['''^nothing$''']\n");
    assert.deepEqual(scannerSelfCheck({ binary, config: empty }), { ok: false, error: null, findings: 0 });
    assert.deepEqual(scannerSelfCheck({ binary, config: path.resolve(".gitleaks.toml") }), { ok: true, error: null, findings: 1 });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
