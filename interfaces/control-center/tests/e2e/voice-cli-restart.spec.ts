import { expect, test } from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { prithaRootEnvironment, resolvePrithaRoot, resolvePrithaStatePathFrom } from '../../../../scripts/lib/paths.mjs';
import { RuntimeSettingsStore } from '../../../../scripts/lib/runtime-settings-store.mjs';

test('#RA2 Voice CLI completion survives a Control Center restart while the process group holds a slot', async ({}, info) => {
  test.setTimeout(100_000);
  expect(process.env.PRITHA_E2E_ISOLATED_STATE).toBe('1');
  const root = resolvePrithaRoot();
  const directory = realpathSync(mkdtempSync(path.join(tmpdir(), 'voice-restart-')));
  try {
    const stateRoot = path.join(directory, 'state');
    mkdirSync(stateRoot);
    const file = resolvePrithaStatePathFrom({ root, stateRoot }, 'private', 'interface-lab', 'pritha-control-center', 'realtime', 'runtime-settings.json');
    const settings = new RuntimeSettingsStore(file, { allowedRoot: stateRoot });
    settings.mutate(current => ({ ...current, voiceDelegateRoute: {
      connectorId: 'codex', transport: 'codex-cli', modelId: 'voice-restart-model', questionSandbox: 'read-only',
    } }));
    const { stdout } = await promisify(execFile)('python3', [
      path.resolve('tests/fixtures/voice-cli-restart.py'), process.execPath, directory,
    ], { env: { ...process.env, ...prithaRootEnvironment(root) }, timeout: 90_000 });
    const result = JSON.parse(stdout);
    await info.attach('voice-cli-restart', { contentType: 'application/json', body: stdout });
    expect(result.answer).toBe('83');
    expect(result.serverPids[0]).not.toBe(result.serverPids[1]);
    expect(result.turnSlots).toEqual([1, 1, 0]);
    expect(result.terminalStates).toEqual(['completed', 'completed']);
    expect(result.cliLaunches).toBe(1);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
