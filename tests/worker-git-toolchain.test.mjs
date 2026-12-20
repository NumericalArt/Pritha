import test from 'node:test';
import assert from 'node:assert/strict';
import { selectWorkerGitToolchain } from '../scripts/lib/worker-git-toolchain.mjs';

test('a macOS worker can select the installed standalone Git after the Xcode license diagnostic', () => {
  const env = { PATH: '/usr/bin' };
  const commands = [];
  selectWorkerGitToolchain({ platform: 'darwin', env, probe(command) {
    commands.push(command);
    return command === 'git' ? { status: 69, stderr: 'You have not agreed to the Xcode license agreements.' } : { status: 0 };
  } });
  assert.deepEqual(commands, ['git', '/Library/Developer/CommandLineTools/usr/bin/git']);
  assert.equal(env.PATH, '/Library/Developer/CommandLineTools/usr/bin:/usr/bin');
});

test('workers preserve an explicit toolchain, working Git and unrelated failures', () => {
  for (const [platform, developerDir, result, probes] of [
    ['linux', undefined, {}, 0],
    ['darwin', '/selected', {}, 0],
    ['darwin', undefined, { status: 0 }, 1],
    ['darwin', undefined, { status: 1, stderr: 'Permission denied' }, 1],
    ['darwin', undefined, { status: 69, stdout: 'not agreed to the Xcode license' }, 2],
  ]) {
    const env = { PATH: '/chosen', DEVELOPER_DIR: developerDir };
    let count = 0;
    selectWorkerGitToolchain({ platform, env, probe() { count++; return result; } });
    assert.equal(count, probes);
    assert.equal(env.PATH, '/chosen');
  }
});
