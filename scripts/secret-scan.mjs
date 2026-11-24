#!/usr/bin/env node
// Scans the repository history for credentials with gitleaks.
//   node scripts/secret-scan.mjs            self-check, then scan; exit 1 on a finding
//   node scripts/secret-scan.mjs self-check  only prove that the scanner finds a planted credential
//   --json                                   machine-readable result
import path from "node:path";
import process from "node:process";
import { resolvePrithaRoot } from "./lib/paths.mjs";
import { checkRepositorySecrets, findGitleaks, scannerSelfCheck } from "./lib/secret-scan.mjs";

const args = process.argv.slice(2);
const json = args.includes("--json");
const command = args.find((arg) => !arg.startsWith("--")) || "scan";
const root = resolvePrithaRoot();
const binary = findGitleaks();

let result;
if (!["scan", "self-check"].includes(command)) {
  result = { status: "fail", detail: `unknown command: ${command}`, findings: [] };
} else if (command === "self-check" && binary) {
  const probe = scannerSelfCheck({ binary, config: path.join(root, ".gitleaks.toml") });
  result = probe.ok
    ? { status: "pass", detail: "the scanner reports a planted credential with this configuration", findings: [] }
    : { status: "fail", detail: probe.error ? `the scanner self-check could not run (${probe.error})` : "the scanner reported nothing for a planted credential: .gitleaks.toml loads no rules", findings: [] };
} else {
  result = checkRepositorySecrets({ root, binary });
}

if (json) console.log(JSON.stringify({ schema: "pritha-secret-scan-v1", command, ...result }, null, 2));
else {
  console.log(`Pritha secret scan (${command}): ${result.status}`);
  console.log(`- ${result.detail}`);
}
// A missing scanner is not a clean result.
process.exit(result.status === "pass" ? 0 : result.status === "missing" ? 2 : 1);
