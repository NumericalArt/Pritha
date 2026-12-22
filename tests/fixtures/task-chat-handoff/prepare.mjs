import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { devNull } from 'node:os';
import path from 'node:path';
import { ExecutionCoordinator } from '../../../scripts/lib/execution-coordinator.mjs';
import { resolvePrithaStatePath } from '../../../scripts/lib/paths.mjs';
import { prepareTaskWorkspace, verifyTaskWorkspace } from '../../../scripts/lib/task-workspace.mjs';
import { apiRequirement, recordHandoffTurn } from '../../helpers/task-chat-handoff.mjs';

async function prepare(parent) {
  // This process owns only the synthetic repository. In particular, Git hooks,
  // signing settings and a caller's GIT_DIR must not redirect fixture writes.
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('GIT_')) delete process.env[key];
  }
  Object.assign(process.env, { GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' });
  if (spawnSync('git', ['--version'], { stdio: 'ignore', timeout: 3000 }).status !== 0) {
    throw new Error('Cannot verify an isolated Task Chat worktree. Select a working Git executable on PATH.');
  }
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const directory = realpathSync(mkdtempSync(path.join(parent, 'task-chat-handoff-')));
  const source = path.join(directory, 'project');
  const clean = path.join(directory, 'clean');
  const stateRoot = path.join(directory, 'state');
  const threadId = randomUUID();
  const sessions = { codex: randomUUID(), neuraldeep: randomUUID() };
  const git = (...args) => execFileSync('git', args, {
    cwd: source, encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

  try {
    mkdirSync(source);
    git('init', '--template=', '-b', 'main');
    git('config', 'core.hooksPath', devNull);
    copyFileSync(new URL('./check-response.mjs', import.meta.url), path.join(source, 'check-response.mjs'));
    writeFileSync(path.join(source, '.gitignore'), '.check-runs\n');
    const response = path.join(source, 'response.json');
    writeFileSync(response, JSON.stringify({ message: 'base' }, null, 2) + '\n');
    git('add', '--', '.gitignore', 'check-response.mjs', 'response.json');
    git('-c', 'user.name=Pritha fixture', '-c', 'user.email=fixture@example.invalid',
      'commit', '--no-gpg-sign', '-m', 'Initial API response');
    const baseRevision = git('rev-parse', 'HEAD');

    const coordinator = new ExecutionCoordinator({ stateRoot, directory:path.join(stateRoot,'codex-chat','execution') });
    let workspace;
    try {
      workspace = await prepareTaskWorkspace({
        coordinator, source, directory: path.join(stateRoot, 'codex-chat', 'workspaces'),
        id: threadId, mode: 'worktree', baseRevision,
      });
      if (workspace.mode !== 'worktree' || workspace.cwd === source) {
        throw new Error('Cannot verify an isolated Task Chat worktree. Git returned a shared workspace.');
      }
      await verifyTaskWorkspace(workspace);
    } finally {
      coordinator.close();
    }

    git('worktree', 'add', '--detach', clean, baseRevision);
    writeFileSync(response, JSON.stringify({ message: 'source-only' }, null, 2) + '\n');
    const codex = recordHandoffTurn(directory, {
      connectorId: 'codex', threadId, sessionId: sessions.codex, cwd: workspace.cwd,
      messages: [{ role: 'user', text: apiRequirement }],
    });
    codex.readResponse();
    codex.writeResponse({ message: 'codex-wip' });

    const manifest = {
      kind: 'task-chat-handoff-fixture', threadId, sessions, baseRevision,
      source: path.relative(directory, source), clean: path.relative(directory, clean),
      worktree: path.relative(directory, workspace.cwd), branch: workspace.branch,
      nextMessage: { role: 'user', text: 'Append " / reviewed" to the current message and run the check.' },
      observations: 'observations.jsonl', check: ['node', 'check-response.mjs'],
    };
    writeFileSync(path.join(directory, 'fixture.json'), JSON.stringify(manifest, null, 2) + '\n');
    return directory;
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

try {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== '--parent' || !args[1])) {
    throw new Error('Usage: node tests/fixtures/task-chat-handoff/prepare.mjs [--parent DIRECTORY]');
  }
  console.log(await prepare(args[1] || resolvePrithaStatePath('private', 'test-fixtures')));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
