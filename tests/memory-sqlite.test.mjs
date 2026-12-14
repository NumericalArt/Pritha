import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { hasNativeMemorySqlite } from "../scripts/lib/memory-sqlite.mjs";

test("a sqlite3 CLI without FTS5 never opens the index when Node provides full-text search", { skip: !hasNativeMemorySqlite() }, t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pritha-fts-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, "sqlite3"), `#!/bin/sh
if [ "$1" != ":memory:" ]; then
  : > opened-index
fi
exit 1
`, { mode: 0o755 });
  const moduleUrl = new URL("../scripts/lib/memory-sqlite.mjs", import.meta.url).href;
  const program = `
    import { runMemorySql } from ${JSON.stringify(moduleUrl)};
    runMemorySql("memory.sqlite", "CREATE VIRTUAL TABLE notes USING fts5(text); INSERT INTO notes VALUES ('bootstrap');", "write");
    console.log(runMemorySql("memory.sqlite", "SELECT text FROM notes WHERE notes MATCH 'bootstrap'", "scalar"));
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", program], {
    cwd: dir, env: { ...process.env, PATH: dir }, encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "bootstrap");
  assert.equal(existsSync(path.join(dir, "opened-index")), false);
});
