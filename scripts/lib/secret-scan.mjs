import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** Finds the gitleaks binary on PATH without starting a shell. */
export function findGitleaks(env = process.env) {
  for (const directory of String(env.PATH || "").split(path.delimiter).filter(Boolean)) {
    const candidate = path.join(directory, "gitleaks");
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch { /* not in this directory */ }
  }
  return "";
}

/**
 * A value with the shape of a credential. It is assembled at run time so that
 * no source file of this repository contains such a value.
 */
export function plantedToken() {
  return ["ghp", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join("_");
}

function detect(binary, source, { config, ignorePath } = {}) {
  const output = mkdtempSync(path.join(os.tmpdir(), "pritha-secret-scan-"));
  const report = path.join(output, "report.json");
  try {
    const result = spawnSync(binary, [
      "detect", "--source", source, "--redact", "--no-banner", "--log-level", "error",
      "--report-format", "json", "--report-path", report,
      ...(config && existsSync(config) ? ["--config", config] : []),
      ...(ignorePath && existsSync(ignorePath) ? ["--gitleaks-ignore-path", ignorePath] : []),
    ], { encoding: "utf8", timeout: 120_000, maxBuffer: 8 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
    if (result.error || ![0, 1].includes(result.status)) {
      return { error: result.error?.code || `exit_${result.status}`, findings: [] };
    }
    // Only the location of a finding is kept. The report is written with
    // --redact, and the matched text is dropped here as well.
    const findings = JSON.parse(readFileSync(report, "utf8")).map((entry) => ({
      rule: String(entry.RuleID || ""),
      file: String(entry.File || ""),
      line: Number(entry.StartLine || 0),
      commit: String(entry.Commit || "").slice(0, 12),
      fingerprint: String(entry.Fingerprint || ""),
    }));
    return { error: null, findings };
  } catch (error) {
    return { error: error?.code || "report_unreadable", findings: [] };
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
}

/**
 * Proves that the scanner reports a credential when it runs with the given
 * configuration. A configuration that loads no rules reports nothing, and a
 * scan with it would say "clean" about any repository.
 */
export function scannerSelfCheck({ binary, config } = {}) {
  const repository = mkdtempSync(path.join(os.tmpdir(), "pritha-secret-probe-"));
  try {
    const git = (args) => spawnSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "user.name=probe", "-c", "user.email=probe@example.invalid", ...args],
      { cwd: repository, encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] });
    if (git(["init", "--quiet"]).status !== 0) return { ok: false, error: "probe_repository_failed", findings: 0 };
    writeFileSync(path.join(repository, "probe.txt"), `token = "${plantedToken()}"\n`);
    if (git(["add", "probe.txt"]).status !== 0 || git(["commit", "--quiet", "-m", "probe"]).status !== 0) {
      return { ok: false, error: "probe_repository_failed", findings: 0 };
    }
    const result = detect(binary, repository, { config });
    return { ok: !result.error && result.findings.length > 0, error: result.error, findings: result.findings.length };
  } finally {
    rmSync(repository, { recursive: true, force: true });
  }
}

/** Scans the history of a repository with its own configuration and ignore list. */
export function scanRepository({ binary, root } = {}) {
  return detect(binary, root, { config: path.join(root, ".gitleaks.toml"), ignorePath: path.join(root, ".gitleaksignore") });
}

/** Self-check first, then the scan: a scan is trusted only when the scanner can find something. */
export function checkRepositorySecrets({ root, binary = findGitleaks() } = {}) {
  if (!binary) return { status: "missing", detail: "gitleaks is not installed; the history was not scanned for credentials", findings: [] };
  const probe = scannerSelfCheck({ binary, config: path.join(root, ".gitleaks.toml") });
  if (!probe.ok) {
    return { status: "fail", findings: [], detail: probe.error
      ? `the scanner self-check could not run (${probe.error})`
      : "the scanner reported nothing for a planted credential: .gitleaks.toml loads no rules" };
  }
  const scan = scanRepository({ binary, root });
  if (scan.error) return { status: "fail", findings: [], detail: `the history scan could not run (${scan.error})` };
  if (scan.findings.length) {
    return { status: "fail", findings: scan.findings,
      detail: `${scan.findings.length} finding(s): ${scan.findings.slice(0, 5).map((entry) => `${entry.rule} ${entry.file}:${entry.line} (${entry.commit})`).join("; ")}` };
  }
  return { status: "pass", findings: [], detail: "history scanned with the default rules; no findings" };
}
