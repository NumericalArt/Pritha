import { spawnSync } from 'node:child_process';

const standaloneBin = '/Library/Developer/CommandLineTools/usr/bin';

function probeGit(executable, env) {
  return spawnSync(executable, ['--version'], { env, encoding: 'utf8', timeout: 3000 });
}

// Scope the fallback to the worker. Its Git subprocesses inherit PATH, including across provider environment filtering.
export function selectWorkerGitToolchain({ platform = process.platform, env = process.env, probe = probeGit } = {}) {
  if (platform !== 'darwin' || env.DEVELOPER_DIR) return;
  const selected = probe('git', env);
  if (selected.status === 0 || !/not agreed to the Xcode license/i.test([selected.stderr, selected.stdout].join('\n'))) return;
  if (probe(standaloneBin + '/git', env).status === 0) {
    env.PATH = env.PATH ? standaloneBin + ':' + env.PATH : standaloneBin;
  }
}
