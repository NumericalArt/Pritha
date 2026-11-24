#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { resolvePrithaRoot } from "./lib/paths.mjs";
import { parseFrontmatterData } from "./lib/frontmatter.mjs";
import { checkOutgoingDistribution, checkPublicDistribution } from "./check-public-distribution.mjs";
import { CHILD_AGENT_TYPES, isRetiredChildPath } from "./lib/child-agent-artifacts.mjs";
import { containsForbiddenText, isForbiddenRawPath, isMemorySnapshotPath, isPrivacyTextTarget } from "./lib/privacy.mjs";
import { checkRepositorySecrets } from "./lib/secret-scan.mjs";

const ROOT = resolvePrithaRoot();
const args = new Set(process.argv.slice(2));
const jsonMode = args.has("--json");
const strictMode = args.has("--strict");

function git(args, options = {}) {
  const result = spawnSync("git", args, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: options.maxBuffer || 30 * 1024 * 1024,
  });
  return {
    ok: result.status === 0,
    status: result.status ?? 1,
    stdout: String(result.stdout || ""),
    stderr: String(result.stderr || ""),
  };
}

function commandExists(command) {
  const result = spawnSync("sh", ["-lc", `command -v ${command}`], {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  return result.status === 0 ? result.stdout.trim() : "";
}

function trackedFiles() {
  const result = git(["ls-files", "-z"]);
  if (!result.ok) throw new Error(result.stderr || "git ls-files failed");
  return result.stdout.split("\0").filter(Boolean);
}

function publicationBase() {
  const mergeBase = git(["merge-base", "HEAD", "origin/main"]);
  const base = mergeBase.stdout.trim();
  // An unknown base cannot establish that child-agent publication is safe.
  // Keep this audit offline; the operator must resolve local refs/history first.
  if (!mergeBase.ok || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(base)) {
    throw new Error("Cannot determine publication changes: git merge-base HEAD origin/main did not return a valid commit. Check local origin/main and repository history, then rerun the audit. No fetch was attempted.");
  }
  return base;
}

function changedAgentArtifacts() {
  const base = publicationBase();
  const diff = git(["diff", "--name-only", "--diff-filter=ACDMRTUXB", "-z", base, "--", "11_agents"]);
  if (!diff.ok) throw new Error(diff.stderr || "git diff publication guard failed");
  const untracked = git(["ls-files", "--others", "--exclude-standard", "-z", "--", "11_agents"]);
  if (!untracked.ok) throw new Error(untracked.stderr || "git ls-files publication guard failed");
  return [...new Set([...diff.stdout.split("\0"), ...untracked.stdout.split("\0")].filter(Boolean))];
}

function prohibitedChildAgentChanges() {
  const indexed = new Set(trackedFiles());
  return changedAgentArtifacts().filter((relPath) => {
    const fullPath = path.join(ROOT, relPath);
    // A staged removal of a retired collection keeps it out of the public tree.
    if (!existsSync(fullPath)) return indexed.has(relPath) || !isRetiredChildPath(relPath);
    try {
      const metadata = parseFrontmatterData(readFileSync(fullPath, "utf8")) || {};
      return String(metadata.subject?.kind || "") === "child-agent"
        || CHILD_AGENT_TYPES.has(String(metadata.type || ""));
    } catch {
      return true;
    }
  });
}

function childAgentPublicationCheck() {
  const id = "instance-local-child-agent-publication";
  try {
    const changes = prohibitedChildAgentChanges();
    return {
      id,
      status: changes.length ? "fail" : "pass",
      detail: changes.length
        ? changes.join("\n")
        : "no new, modified, renamed, or deleted child-agent lifecycle artifacts under tracked 11_agents",
    };
  } catch (error) {
    // Report the failure without skipping the remaining privacy checks.
    return { id, status: "fail", detail: error instanceof Error ? error.message : "Child-agent publication inspection failed." };
  }
}

function textFilesWithMatches(files, pattern) {
  const matches = [];
  for (const relPath of files) {
    const fullPath = path.join(ROOT, relPath);
    if (!existsSync(fullPath)) continue;
    let text = "";
    try {
      text = readFileSync(fullPath, "utf8");
    } catch {
      continue;
    }
    const lines = text.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      if (pattern.test(lines[index])) {
        matches.push({ file: relPath, line: index + 1, text: lines[index].trim().slice(0, 220) });
      }
      pattern.lastIndex = 0;
    }
  }
  return matches;
}

function compact(matches, limit = 80) {
  return {
    count: matches.length,
    sample: matches.slice(0, limit),
    truncated: Math.max(0, matches.length - limit),
  };
}

const files = trackedFiles();
const childAgentPublication = childAgentPublicationCheck();
const rawMediaPattern = /^01_sources\/raw\/.*\.(mp4|wav|mov|mkv|webm|mp3|m4a|avi|flac)$/i;
const maxRegularFileBytes = 95 * 1024 * 1024;
const requiredMemorySnapshotFiles = [
  ".memory/README.md",
  ".memory/schema.sql",
];
const generatedMemoryIndexFiles = [
  ".memory/techscope.sqlite",
  ".memory/pritha.sqlite",
  ".memory/last-rebuild.sql",
  ".memory/last-self-test.json",
];
const secretHistory = git(["log", "--all", "--oneline", "--", ".env", ".env.local", "*.token", "secrets/*", "secure-handoffs/*"]);
const forbiddenTracked = files.filter((file) => existsSync(path.join(ROOT, file)) && (
  file === ".env" ||
  file === ".env.local" ||
  file === ".pritha-setup.json" ||
  file === ".techscope-setup.json" ||
  /^\.memory\/(?:pritha|techscope)\.sqlite(?:-(?:wal|shm|journal))?$/.test(file) ||
  file.endsWith(".token") ||
  file.startsWith("secrets/") ||
  file.startsWith(".queue/") ||
  file.startsWith(".logs/") ||
  file.startsWith(".tools/") ||
  file.startsWith(".snapshots/audit/") ||
  file === ".memory/last-self-test.json" ||
  file.startsWith("secure-handoffs/")
));
const forbiddenRawMedia = files.filter((file) => rawMediaPattern.test(file));
const forbiddenRawSources = files.filter((file) => isForbiddenRawPath(file));
const oversizedTrackedFiles = files.filter((file) => {
  try {
    return statSync(path.join(ROOT, file)).size > maxRegularFileBytes;
  } catch {
    return false;
  }
});
const missingMemorySnapshot = requiredMemorySnapshotFiles.filter((file) => !existsSync(path.join(ROOT, file)));
const untrackedMemorySnapshot = requiredMemorySnapshotFiles.filter((file) => existsSync(path.join(ROOT, file)) && !files.includes(file));
const ignoredMemorySnapshot = requiredMemorySnapshotFiles.filter((file) => {
  const result = git(["check-ignore", "-q", "--", file]);
  return result.status === 0;
});
const trackedGeneratedMemoryIndexes = generatedMemoryIndexFiles.filter((file) => files.includes(file) && existsSync(path.join(ROOT, file)));
const historicalKnowledgePattern = /^(?:00_inbox|01_sources|02_briefs|03_reviews|04_standards|05_decisions|06_subagents|07_workflows|08_templates|09_archive|10_wiki|11_agents|12_marketing)\//;
const portableRuntimeFiles = files.filter((file) => !historicalKnowledgePattern.test(file));
const localPathMatches = textFilesWithMatches(portableRuntimeFiles, /\/Users\/[A-Za-z0-9._-]+|\/home\/[A-Za-z0-9._-]+/g);
const tailscaleHostnamePattern = new RegExp([
  String.raw`(?:https?:\/\/)?[a-z0-9-]+\.tail[0-9a-z-]+\.ts\.net`,
  "tail" + "691439",
  "ivans" + "-mac" + "-mini",
  String.raw`[a-z0-9-]+\.tailnet\.ts\.net`,
].join("|"), "gi");
const tailscaleHostMatches = textFilesWithMatches(files, tailscaleHostnamePattern);
const longTokenCandidates = textFilesWithMatches(files, /[A-Za-z0-9_-]{40,}/g);
const telegramIdMatches = textFilesWithMatches(files, /\b\d{9,12}\b/g).filter((match) =>
  /telegram|allowed_users|user_id|chat_id/i.test(match.text) || /telegram/i.test(match.file),
);
const privacyContentMatches = files.flatMap((file) => {
  if (!isPrivacyTextTarget(file) && !isMemorySnapshotPath(file) && !file.endsWith(".md")) return [];
  const fullPath = path.join(ROOT, file);
  if (!existsSync(fullPath)) return [];
  try {
    return containsForbiddenText(file, readFileSync(fullPath, "utf8"));
  } catch {
    return [];
  }
});

const optionalScanners = {
  trufflehog: commandExists("trufflehog"),
};
// When gitleaks is installed it runs: a self-check that it can find a planted
// credential with this repository's configuration, then a scan of the history.
const secretScan = checkRepositorySecrets({ root: ROOT });

function distributionCheck() {
  const id = "public-distribution";
  try {
    const { violations } = checkPublicDistribution(ROOT);
    if (violations.length) return { id, status: "fail", detail: violations.join("\n") };
    // The staged tree can retire legacy files at the current published base.
    // Check every commit that would actually be sent, even if its tip is clean.
    const count = checkOutgoingDistribution(ROOT, "HEAD", publicationBase(), { includeTip: false });
    return { id, status: "pass", detail: `Public index, example inventory and ${count} outgoing revision(s) verified` };
  } catch (error) {
    return { id, status: "fail", detail: error.message };
  }
}

const checks = [
  childAgentPublication,
  distributionCheck(),
  {
    id: "secret-history",
    status: secretHistory.stdout.trim() ? "fail" : "pass",
    detail: secretHistory.stdout.trim() || "no tracked secret-file history found",
  },
  {
    id: "forbidden-tracked-files",
    status: forbiddenTracked.length ? "fail" : "pass",
    detail: forbiddenTracked.length ? forbiddenTracked.join("\n") : "no forbidden tracked files",
  },
  {
    id: "raw-source-artifacts",
    status: forbiddenRawSources.length ? "fail" : "pass",
    detail: forbiddenRawSources.length ? forbiddenRawSources.join("\n") : "no raw source/transcript/media artifacts tracked",
  },
  {
    id: "raw-audio-video-media",
    status: forbiddenRawMedia.length ? "fail" : "pass",
    detail: forbiddenRawMedia.length ? forbiddenRawMedia.join("\n") : "no raw audio/video media tracked",
  },
  {
    id: "privacy-retention-patterns",
    status: privacyContentMatches.length ? "fail" : "pass",
    detail: compact(privacyContentMatches),
  },
  {
    id: "oversized-tracked-files",
    status: oversizedTrackedFiles.length ? "fail" : "pass",
    detail: oversizedTrackedFiles.length
      ? oversizedTrackedFiles.map((file) => {
          const size = statSync(path.join(ROOT, file)).size;
          return `${file} (${Math.round(size / 1024 / 1024)} MiB)`;
        }).join("\n")
      : "no tracked file exceeds 95 MiB",
  },
  {
    id: "portable-memory-snapshot",
    status: missingMemorySnapshot.length || ignoredMemorySnapshot.length ? "fail" : "pass",
    detail: missingMemorySnapshot.length || ignoredMemorySnapshot.length
      ? [
          missingMemorySnapshot.length ? `missing required files: ${missingMemorySnapshot.join(", ")}` : "",
          ignoredMemorySnapshot.length ? `ignored by gitignore: ${ignoredMemorySnapshot.join(", ")}` : "",
        ].filter(Boolean).join("\n")
      : "required .memory snapshot files exist and are not ignored",
  },
  {
    id: "portable-memory-tracking",
    status: untrackedMemorySnapshot.length ? "warn" : "pass",
    detail: untrackedMemorySnapshot.length
      ? `add before commit: ${untrackedMemorySnapshot.join(", ")}`
      : "portable .memory source files are tracked",
  },
  {
    id: "generated-memory-index-tracking",
    status: trackedGeneratedMemoryIndexes.length ? "fail" : "pass",
    detail: trackedGeneratedMemoryIndexes.length
      ? `generated memory indexes must stay untracked: ${trackedGeneratedMemoryIndexes.join(", ")}`
      : "generated SQLite and SQL dump memory indexes are untracked",
  },
  {
    id: "local-absolute-paths",
    status: localPathMatches.length ? "fail" : "pass",
    detail: compact(localPathMatches),
  },
  {
    id: "tailscale-hostnames",
    status: tailscaleHostMatches.length ? "fail" : "pass",
    detail: compact(tailscaleHostMatches),
  },
  {
    id: "long-token-candidates",
    status: longTokenCandidates.length ? "info" : "pass",
    detail: compact(longTokenCandidates),
  },
  {
    id: "telegram-id-candidates",
    status: telegramIdMatches.length ? "info" : "pass",
    detail: compact(telegramIdMatches),
  },
  {
    id: "secure-handoffs-location",
    status: existsSync(path.join(ROOT, "secure-handoffs")) ? "fail" : "pass",
    detail: existsSync(path.join(ROOT, "secure-handoffs")) ? "secure-handoffs exists inside repo" : "secure-handoffs not tracked inside repo",
  },
  {
    id: "gitleaks",
    status: secretScan.status,
    detail: secretScan.detail,
  },
  {
    id: "trufflehog",
    status: optionalScanners.trufflehog ? "available" : "missing",
    detail: optionalScanners.trufflehog || "install locally for one-time release scan",
  },
];

const failed = checks.filter((check) => check.status === "fail");
const warnings = checks.filter((check) => check.status === "warn" || check.status === "missing");
const payload = {
  schema: "pritha-pre-push-audit-v2",
  root: ROOT,
  status: failed.length === 0 ? "pass" : "fail",
  strict: strictMode,
  failed: failed.length,
  warnings: warnings.length,
  checks,
};

if (jsonMode) {
  console.log(JSON.stringify(payload, null, 2));
} else {
  console.log(`Pritha pre-push audit: ${payload.status}`);
  for (const check of checks) {
    console.log(`- ${check.status.toUpperCase()} ${check.id}`);
    if (typeof check.detail === "string") {
      console.log(`  ${check.detail.split("\n").slice(0, 6).join("\n  ")}`);
    } else {
      console.log(`  count=${check.detail.count}, truncated=${check.detail.truncated}`);
      for (const item of check.detail.sample.slice(0, 5)) {
        console.log(`  ${item.file}:${item.line}: ${item.text}`);
      }
    }
  }
}

if (failed.length > 0 || (strictMode && warnings.length > 0)) {
  process.exitCode = 1;
}
