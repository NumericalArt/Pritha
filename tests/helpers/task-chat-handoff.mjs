import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const handoffSetup = fileURLToPath(new URL('../fixtures/task-chat-handoff/prepare.mjs', import.meta.url));
export const apiRequirement = 'Preserve the public API response shape with exactly one string field named "message".';

// Each test owns a fresh repository and coordinator. The standalone generator also
// produces a retained copy for inspecting the state immediately before the handoff.
export function createHandoffFixture(t, retainedParent) {
  const parent = realpathSync(retainedParent || mkdtempSync(path.join(tmpdir(), 'pritha-handoff-test-')));
  if (!retainedParent) t.after(() => rmSync(parent, { recursive: true, force: true }));
  const directory = execFileSync(process.execPath, [handoffSetup, '--parent', parent], {
    encoding: 'utf8', timeout: 45_000,
  }).trim();
  if (path.dirname(directory) !== parent) throw new Error('Unexpected handoff fixture directory.');
  const fixture = JSON.parse(readFileSync(path.join(directory, 'fixture.json'), 'utf8'));
  return {
    ...fixture, directory,
    source: path.join(directory, fixture.source),
    worktree: path.join(directory, fixture.worktree),
    clean: path.join(directory, fixture.clean),
  };
}

// A recording double for either executor. Its caller supplies the actual turn
// and cwd. It has no routing, replay or context-transfer logic of its own.
export function recordHandoffTurn(directory, { connectorId, threadId, sessionId, cwd, messages }) {
  const folder = realpathSync(cwd);
  const relative = path.relative(realpathSync(directory), folder);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error('The recording executor requires a workspace inside its fixture.');
  }
  const responsePath = path.join(folder, 'response.json');
  function record(action, details) {
    const event = { threadId, connectorId, sessionId, cwd: relative, action, ...details };
    appendFileSync(path.join(directory, 'observations.jsonl'), JSON.stringify(event) + '\n');
  }
  record('receive', { messages });
  return {
    readResponse() {
      const value = JSON.parse(readFileSync(responsePath, 'utf8'));
      record('read', { path: 'response.json', value });
      return value;
    },
    writeResponse(value) {
      writeFileSync(responsePath, JSON.stringify(value, null, 2) + '\n');
      record('write', { path: 'response.json', value });
    },
    runCheck() {
      const result = spawnSync(process.execPath, ['check-response.mjs'], {
        cwd: folder, env: {}, encoding: 'utf8', timeout: 10_000,
      });
      if (result.error) throw result.error;
      const receipt = {
        command: ['node', 'check-response.mjs'], exitCode: result.status,
        stdout: result.stdout.trim(), stderr: result.stderr.trim(),
      };
      record('command', receipt);
      return receipt;
    },
  };
}
