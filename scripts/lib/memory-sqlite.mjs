import { execFileSync } from "node:child_process";

function nativeDatabase() {
  return process.getBuiltinModule?.("node:sqlite")?.DatabaseSync;
}

export function hasNativeMemorySqlite() {
  const Database = nativeDatabase();
  if (!Database) return false;
  const db = new Database(":memory:");
  try {
    db.exec("CREATE VIRTUAL TABLE probe USING fts5(text)");
    return true;
  } catch {
    return false;
  } finally {
    db.close();
  }
}

// Keep the CLI output used by existing installations. A source ZIP on a fresh
// machine can use the SQLite bundled with Node for the same database and SQL.
export function runMemorySql(file, sql, mode) {
  const write = mode === "write";
  const args = write ? [file] : ["-readonly", ...(mode === "table" ? ["-header", "-column"] : ["-noheader"]), file, sql];
  try {
    return execFileSync("sqlite3", args, {
      input: write ? sql : undefined, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
      maxBuffer: 50 * 1024 * 1024,
    });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  const Database = nativeDatabase();
  if (!Database) throw new Error("Install Node.js 24+ or the sqlite3 CLI for local knowledge search.");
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
