import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { prepareWorkspace } from "../interfaces/desktop/workspace.mjs";

test("desktop upgrades refresh shipped files while preserving local edits, deletions and private agents", t => {
  const temp = mkdtempSync(path.join(os.tmpdir(), "pritha-upgrade-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const profile = path.join(temp, "profile"), bundle = path.join(temp, "bundle");
  mkdirSync(path.join(bundle, "Pritha"), { recursive: true });
  function release(commit, contents) {
    const files = {};
    for (const [file, text] of Object.entries(contents)) {
      writeFileSync(path.join(bundle, "Pritha", file), text);
      files[file] = createHash("sha256").update(text).digest("hex");
    }
    return { commit, files };
  }
  const first = release("first", { guide: "old", workflow: "old", retired: "old", deleted: "old" });
  const { workspace, agents } = prepareWorkspace(bundle, profile, first);
  writeFileSync(path.join(workspace, "guide"), "my edit");
  rmSync(path.join(workspace, "deleted"));
  writeFileSync(path.join(agents, "private"), "mine");
  const second = release("second", { guide: "new", workflow: "new", deleted: "new", added: "new" });
  prepareWorkspace(bundle, profile, second);
  prepareWorkspace(bundle, profile, second);
  assert.equal(readFileSync(path.join(workspace, "guide"), "utf8"), "my edit");
  assert.equal(readFileSync(path.join(workspace, "workflow"), "utf8"), "new");
  assert.equal(readFileSync(path.join(workspace, "added"), "utf8"), "new");
  assert.ok(!existsSync(path.join(workspace, "deleted")) && !existsSync(path.join(workspace, "retired")));
  assert.equal(readFileSync(path.join(agents, "private"), "utf8"), "mine");
  assert.throws(() => prepareWorkspace(bundle, profile, { commit: "bad", files: { "../outside": "bad" } }), /Invalid desktop inventory path/);
});
