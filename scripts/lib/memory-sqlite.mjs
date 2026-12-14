import { execFileSync, spawnSync } from "node:child_process";

const ftsProbe = "CREATE VIRTUAL TABLE probe USING fts5(text)";
let backend;

function nativeDatabase() {
  return process.getBuiltinModule?.("node:sqlite")?.DatabaseSync;
}

export function hasNativeMemorySqlite() {
  const Database = nativeDatabase();
  if (!Database) return false;
  const db = new Database(":memory:");
  try {
    db.exec(ftsProbe);
    return true;
  } catch {
    return false;
  } finally {
    db.close();
  }
}

function memoryBackend() {
  if (backend) return backend;
  // Some macOS sqlite3 binaries lack FTS5. Probe an empty database before
  // opening the index so a failed CLI rebuild cannot affect existing data.
  const cli = spawnSync("sqlite3", [":memory:", ftsProbe], { stdio: "ignore", timeout: 5000 });
  if (cli.status === 0) backend = "cli";
  else if (hasNativeMemorySqlite()) backend = "node";
  else throw new Error("Install Node.js 24+ or a sqlite3 CLI with FTS5 for local knowledge search.");
  return backend;
}

export function runMemorySql(file, sql, mode) {
  const write = mode === "write";
  if (memoryBackend() === "cli") {
    const args = write ? ["-bail", file] : ["-readonly", ...(mode === "table" ? ["-header", "-column"] : ["-noheader"]), file, sql];
    return execFileSync("sqlite3", args, {
      input: write ? sql : undefined, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
      maxBuffer: 50 * 1024 * 1024,
    });
  }

  const Database = nativeDatabase();
  const db = new Database(file, { readOnly: !write });
  try {
    if (write) {
      db.exec(sql);
      return "";
    }
    const rows = db.prepare(sql).all();
    if (!rows.length) return "";
    if (mode === "scalar") return String(Object.values(rows[0])[0]);
    const columns = Object.keys(rows[0]);
    const widths = columns.map(key => rows.reduce((w, row) => Math.max(w, String(row[key] ?? "").length), key.length));
    const line = cells => cells.map((value, i) => value.padEnd(widths[i])).join("  ").trimEnd();
    return [line(columns), line(widths.map(width => "-".repeat(width))),
      ...rows.map(row => line(columns.map(key => String(row[key] ?? ""))))].join("\n") + "\n";
  } finally {
    db.close();
  }
}
