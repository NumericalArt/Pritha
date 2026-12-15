import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { auditPublicSnapshot, checkPublicDistribution, readGitSnapshot } from "../scripts/check-public-distribution.mjs";

const script = fileURLToPath(new URL("../scripts/check-public-distribution.mjs", import.meta.url));

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), "pritha-public-tree-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const write = (file, content) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
  };
  git("init", "--quiet");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.com");
  write("README.md", "# Shared knowledge\n");
  git("add", "README.md");
  git("commit", "--quiet", "-m", "Shared baseline");
  return { root, git, write };
}

test("the full desktop snapshot preserves committed Unicode paths and binary contents", t => {
  const { root, git, write } = fixture(t);
  const file = "docs/справка/знания.bin";
  const bytes = Buffer.from([0, 10, 13, 128, 255]);
  write(file, bytes);
  git("add", "--", file);
  git("commit", "--quiet", "-m", "Shared binary");
  write(file, "unpublished replacement");
  write("untracked.md", "unpublished document");

  const snapshot = readGitSnapshot(root, "HEAD", { allContents: true });
  assert.deepEqual(snapshot.get(file).bytes, bytes);
  assert.equal(snapshot.has("untracked.md"), false);
  assert.deepEqual(auditPublicSnapshot(snapshot), checkPublicDistribution(root, "HEAD"));
});

test("ordinary staging keeps legacy registries, child reports and assistant worktrees out of the index", t => {
  const { root, git, write } = fixture(t);
  write(".gitignore", readFileSync(new URL("../.gitignore", import.meta.url)));
  const privateFiles = ["11_agents/registry.md", "11_agents/contracts/worker.md",
    "11_agents/reports/2026-12-01-worker-review.md", ".claude/worktrees/worker/README.md",
    "backup/pritha.sqlite", ".env.preview"];
  for (const file of privateFiles) write(file, "private fixture");
  const shared = "11_agents/reports/2026-12-01-pritha-platform-review.md";
  write(shared, "# Platform review\n");
  git("add", "-A");
  assert.deepEqual(git("diff", "--cached", "--name-only").split("\n"), [".gitignore", shared]);
  assert.deepEqual(checkPublicDistribution(root).violations, []);
});

test("forced state, a copied scaffold and a renamed staged contract are rejected even with a clean working copy", t => {
  const { root, git, write } = fixture(t);
  const files = [".private/agents/reports/copied.md", "unknown/delivery/outcome-lineage.json", "03_reviews/innocent.md", "03_reviews/moved.md"];
  write(".gitignore", ".private/\n");
  write(files[0], "fixture");
  write(files[1], "{}");
  write(files[2], "---\r\ntype: agent-contract\r\n---\r\n# Fixture\r\n");
  write(files[3], "---\nprivacy: local-private\n---\n# Private fixture\n");
  git("add", "-f", "--", ...files);
  write(files[2], "# Working copy\n");
  assert.deepEqual(checkPublicDistribution(root).violations, files.sort());
});

test("every outgoing commit is checked even when the tip has removed a copied agent", t => {
  const { root, git, write } = fixture(t);
  const base = git("rev-parse", "HEAD");
  git("update-ref", "refs/remotes/origin/main", base);
  write("backup/worker/delivery/outcome-lineage.json", "{}");
  git("add", "backup");
  git("commit", "--quiet", "-m", "Accidental copy");
  const bad = git("rev-parse", "HEAD");
  git("rm", "-rq", "backup");
  git("commit", "--quiet", "-m", "Remove copy");
  assert.deepEqual(checkPublicDistribution(root).violations, []);
  const result = spawnSync(process.execPath, [script, "--outgoing", "HEAD", base], {
    cwd: root, encoding: "utf8", env: { ...process.env, PRITHA_ROOT: root, TECHSCOPE_ROOT: root },
  });
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes(bad));
  const audit = spawnSync(process.execPath, [path.join(path.dirname(script), "pre-push-audit.mjs"), "--json"], {
    cwd: root, encoding: "utf8", env: { ...process.env, PRITHA_ROOT: root, TECHSCOPE_ROOT: root },
  });
  const check = JSON.parse(audit.stdout).checks.find(item => item.id === "public-distribution");
  assert.equal(check.status, "fail");
  assert.ok(check.detail.includes(bad));
});

test("the reviewed example passes intact and rejects edits and additional projects", t => {
  const { root, git, write } = fixture(t);
  const example = "examples/brief-desk-nd";
  const source = fileURLToPath(new URL("../03_reviews/2026-11-01-brief-desk-adoption.json", import.meta.url));
  const inventory = "03_reviews/" + path.basename(source);
  const review = JSON.parse(readFileSync(source, "utf8"));
  write(inventory, JSON.stringify(review));
  cpSync(path.join(path.dirname(path.dirname(source)), example), path.join(root, example), { recursive: true });
  git("add", ".");
  assert.deepEqual(checkPublicDistribution(root).violations, []);

  const changed = [example + "/project/README.md", "examples/another/project/README.md", example + "/project/copied/README.md"];
  for (const file of changed) write(file, "# Extra or modified file\n");
  git("add", ".");
  assert.deepEqual(checkPublicDistribution(root).violations, changed.sort());

  review.files.push({ path: "project/copied/AGENTS.md", target_sha256: "f".repeat(64) });
  write(inventory, JSON.stringify(review));
  git("add", inventory);
  assert.throws(() => checkPublicDistribution(root), /invalid_inventory/);
});
