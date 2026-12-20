import fs from 'node:fs';
import path from 'node:path';
import { devNull } from 'node:os';
import { execFileSync } from 'node:child_process';
import { privateStateFile } from '../lib/private-state-path.mjs';
import { hasNativeMemorySqlite } from '../lib/memory-sqlite.mjs';
import { digest } from './storage.mjs';
import { familyError } from './policy.mjs';

// The desktop runtime contains SQLite with FTS5. Older source runtimes can use the CLI.
const literal = value => "CAST(X'" + Buffer.from(value).toString('hex') + "' AS TEXT)";
let nativeFts;
function sql(file, statement, readonly = false) {
  nativeFts ??= hasNativeMemorySqlite();
  if (nativeFts) {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const db = new DatabaseSync(file, { readOnly: readonly });
    try {
      if (!readonly) { db.exec(statement); return ''; }
      return db.prepare(statement).all().map(row => Object.values(row)[0]).join('\n');
    } finally { db.close(); }
  }
  return execFileSync('sqlite3', ['-batch', '-bail', '-init', devNull, ...(readonly ? ['-readonly'] : []), file], {
    input: statement, encoding: 'utf8', timeout: 10000, maxBuffer: 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();
}

function installIndex(directory, file, definitions, fingerprint) {
  const tmp = fs.mkdtempSync(path.join(directory, '.reindex-'));
  try {
    const staged = path.join(tmp, 'index.sqlite');
    const rows = definitions.map(d => 'INSERT INTO facts VALUES (' +
      [d.key, d.definition, d.reason ?? ''].map(literal).join(',') + ');');
    sql(staged, ['BEGIN;', 'CREATE VIRTUAL TABLE facts USING fts5(key, definition, reason);',
      'CREATE TABLE meta (fingerprint TEXT NOT NULL);', ...rows, 'INSERT INTO meta VALUES (' + literal(fingerprint) + ');', 'COMMIT;'].join('\n'));
    fs.chmodSync(staged, 0o600);
    fs.renameSync(staged, file);
  } catch { throw familyError('family_index_unavailable', 503); }
  finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

export function searchDefinitions(store, directory, definitions, query = null, match = 'all') {
  const file = privateStateFile(store.stateRoot, path.join(directory, 'index.sqlite'));
  const fingerprint = digest(JSON.stringify([2, definitions.map(d => [d.key, d.revision, d.definition, d.reason])]));
  let matches = false;
  if (query !== null && fs.existsSync(file)) {
    try { matches = sql(file, 'SELECT fingerprint FROM meta;', true) === fingerprint; } catch { /* Rebuild from authored events. */ }
  }
  if (!matches) installIndex(directory, file, definitions, fingerprint);
  if (query === null) return { indexed: definitions.length };
  const words = query.normalize('NFKC').match(/[\p{L}\p{N}]+/gu)?.slice(0, 20) || [];
  if (!words.length) return [];
  const expression = words.map(word => '"' + word + '"*').join(match === 'any' ? ' OR ' : ' AND ');
  const statement = 'SELECT key FROM facts WHERE facts MATCH ' + literal(expression) + ' ORDER BY rank, key LIMIT 20;';
  let keys;
  try { keys = sql(file, statement, true); } catch {
    installIndex(directory, file, definitions, fingerprint);
    try { keys = sql(file, statement, true); } catch { throw familyError('family_index_unavailable', 503); }
  }
  const visible = new Map(definitions.map(d => [d.key, d]));
  return keys.split('\n').map(key => visible.get(key)).filter(Boolean);
}
