// Audit the Git index. Unstaged edits, ignore rules and the current instance's
// private files cannot mask or supply bytes in the proposed public checkout.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { CHILD_AGENT_TYPES, isRetiredChildPath, platformReport } from "./lib/child-agent-artifacts.mjs";
import { parseFrontmatterData } from "./lib/frontmatter.mjs";
import { resolvePrithaRoot } from "./lib/paths.mjs";
import { briefDeskMemoryFiles, validateBriefDeskInventory } from "./install-brief-desk.mjs";

const example = "examples/brief-desk-nd/";
const inventory = "03_reviews/2026-11-01-brief-desk-adoption.json";
const contractFixtures = new Set([
  "tests/fixtures/contracts/valid-agent-contract.md",
  "tests/fixtures/contracts/invalid-agent-contract.md",
]);
const stateDirectory = /(?:^|\/)(?:\.private|\.memory-private|\.snapshots|\.queue|\.tools|\.logs|\.claude\/(?:worktrees|projects|settings\.local\.json)|\.codex\/(?:worktrees|sessions|archived_sessions)|Pritha-(?:state|agents)|secure-handoffs)(?:\/|$)/i;
const stateFile = /(?:^|\/)(?:\.pritha-(?:instance|bundled-example|setup)\.json|\.techscope-setup\.json|\.env(?:\..+)?|[^/]+\.sqlite(?:3)?(?:-(?:wal|shm|journal))?|last-rebuild\.sql|last-self-test\.json)$/i;
const childMarker = /(?:^|\/)(?:delivery\/outcome-lineage\.json|agent-memory\/|agents\/(?:contracts|reports|profiles|research|worktrees|registry\.md)(?:\/|$))/i;

function git(root, args, options = {}) {
  return execFileSync("git", args, { cwd: root, maxBuffer: 96 * 1024 * 1024, ...options });
}

export function readGitSnapshot(root, commit, { allContents = false } = {}) {
  const args = commit ? ["ls-tree", "-r", "-z", commit] : ["ls-files", "--stage", "-z"];
  const entries = git(root, args).toString().split("\0").filter(Boolean).map(record => {
    const tab = record.indexOf("\t");
    const [mode, second, third] = record.slice(0, tab).split(" ");
    if (!commit && third !== "0") throw new Error("Resolve the unmerged index before checking the distribution.");
    return { file: record.slice(tab + 1), mode, oid: commit ? third : second };
  });
  const ids = [...new Set(entries.filter(({ file, mode }) => mode.startsWith("100") &&
    (allContents || /\.(?:md|json)$/i.test(file) || file.startsWith(example))).map(entry => entry.oid))];
  const blobs = new Map();
  if (ids.length) {
    const batch = git(root, ["cat-file", "--batch"], { input: ids.join("\n") + "\n" });
    let cursor = 0;
    for (const id of ids) {
      const newline = batch.indexOf(10, cursor);
      const [oid, type, size] = batch.toString("ascii", cursor, newline).split(" ");
      if (id !== oid || type !== "blob") throw new Error("Could not read a staged distribution file.");
      cursor = newline + 1;
      blobs.set(oid, batch.subarray(cursor, cursor + Number(size)));
      cursor += Number(size) + 1;
    }
  }
  return new Map(entries.map(({ file, mode, oid }) => [file, { mode, bytes: blobs.get(oid) }]));
}

function checkExample(index, errors) {
  const bundled = [...index.keys()].filter(file => file.startsWith("examples/"));
  if (!bundled.length && !index.has(inventory)) return new Set();
  const review = JSON.parse(index.get(inventory)?.bytes?.toString() || "null");
  const expected = new Set();
  for (const { path: relative, target_sha256: digest } of validateBriefDeskInventory(review)) {
    const file = example + relative;
    expected.add(file);
    const bytes = index.get(file)?.bytes;
    if (!bytes || createHash("sha256").update(bytes).digest("hex") !== digest) errors.add(file);
  }
  for (const file of bundled) if (!expected.has(file)) errors.add(file);
  return expected;
}

function isChildDocument(file, data, bundledMemory) {
  if (["private", "local-private"].includes(data.privacy) || data.memory_domain === "user-model") return true;
  if (bundledMemory) return false;
  // The factory ships blank templates and two synthetic contract parser inputs.
  if (file.startsWith("08_templates/") &&
      (data.type === "template" || String(data.id || "").startsWith("{{"))) return false;
  if (contractFixtures.has(file) && data.type === "agent-contract" && !data.subject) return false;
  if (data.subject?.kind === "child-agent") return true;
  if (platformReport.test(file) && /^(?:agent-(?:operations|test|deployment|delivery)-report|agent-post-creation-review)$/.test(data.type)) return false;
  return CHILD_AGENT_TYPES.has(data.type);
}

export function auditPublicSnapshot(index) {
  const errors = new Set();
  const reviewedExample = checkExample(index, errors);
  for (const [file, { mode, bytes }] of index) {
    if (!mode.startsWith("100") || isRetiredChildPath(file) || stateDirectory.test(file) ||
        (stateFile.test(file) && path.posix.basename(file) !== ".env.example") ||
        file.endsWith("-voice-session-memory.md") || /(?:^|\/)\.memory\//.test(file) && ![".memory/schema.sql", ".memory/README.md"].includes(file)) {
      errors.add(file);
      continue;
    }
    const bundledMemory = reviewedExample.has(file) && briefDeskMemoryFiles.has(file.slice(example.length));
    if (childMarker.test(file) && !bundledMemory) errors.add(file);
    if (/\/operations\/manifest\.json$/.test(file) && file !== example + "project/operations/manifest.json") errors.add(file);
    if (file.toLowerCase().endsWith(".md")) {
      const source = bytes.toString().replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
      if (isChildDocument(file, parseFrontmatterData(source) || {}, bundledMemory)) errors.add(file);
    }
    if (file.toLowerCase().endsWith(".json") && /"schema"\s*:\s*"pritha-(?:child-outcome-lineage|instance|example-import)-v1"/.test(bytes.toString())) errors.add(file);
  }
  return { files: index.size, exampleFiles: reviewedExample.size, violations: [...errors].sort() };
}

export function checkPublicDistribution(root, commit) {
  return auditPublicSnapshot(readGitSnapshot(root, commit));
}

function resolveCommit(root, ref) {
  return git(root, ["rev-parse", "--verify", "--end-of-options", ref + "^{commit}"]).toString().trim();
}

export function checkOutgoingDistribution(root, tip, base, { includeTip = true } = {}) {
  const head = resolveCommit(root, tip);
  const old = resolveCommit(root, base);
  const commits = git(root, ["rev-list", "--reverse", head, "--not", old]).toString().trim();
  const revisions = new Set(commits ? commits.split("\n") : []);
  if (includeTip) revisions.add(head);
  for (const revision of revisions) {
    const result = checkPublicDistribution(root, revision);
    if (result.violations.length) throw new Error(`Public distribution rejected at ${revision}:\n${result.violations.join("\n")}`);
  }
  return revisions.size;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const root = resolvePrithaRoot();
    const [option, tip, base, extra] = process.argv.slice(2);
    if (option === "--outgoing" && tip && base && !extra) {
      const count = checkOutgoingDistribution(root, tip, base);
      console.log(`Public distribution verified for ${count} outgoing revision(s).`);
    } else if (option === undefined) {
      const result = checkPublicDistribution(root);
      console.log(JSON.stringify(result, null, 2));
      if (result.violations.length) process.exitCode = 1;
    } else {
      throw new Error("Usage: node scripts/check-public-distribution.mjs [--outgoing <tip> <base>]");
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
