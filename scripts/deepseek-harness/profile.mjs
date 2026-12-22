import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolvePrithaStatePathFrom } from '../lib/paths.mjs';
import { privateStateDirectory } from '../lib/private-state-path.mjs';

export const DSH_VERSION = '0.3.0-rc.4';
const launcher = fileURLToPath(new URL('./launch.mjs', import.meta.url));
const verified = new Map();
const fail = () => Object.assign(new Error('The pinned DeepSeek Harness installation is unavailable.'), {code: 'deepseek_harness_unavailable'});
function pinnedFile(file, expected) {
  const resolved = realpathSync(file);
  const stat = statSync(resolved, {bigint: true});
  const stamp = [stat.dev, stat.ino, stat.size, stat.ctimeNs].join(':');
  if (verified.get(resolved) !== stamp) {
    if (!stat.isFile() || createHash('sha256').update(readFileSync(resolved)).digest('hex') !== expected) throw fail();
    verified.set(resolved, stamp);
  }
  return resolved;
}

export function deepSeekHarnessInstallation({root, stateRoot}) {
  try {
    const location = resolvePrithaStatePathFrom({root, stateRoot}, 'private', 'provider-runtimes', 'deepseek-harness', DSH_VERSION);
    const directory = privateStateDirectory(stateRoot,location,{create:false});
    if (!directory) throw fail();
    const modules = realpathSync(path.join(directory, 'node_modules'));
    const command = pinnedFile(path.join(directory, 'runtime', 'node'), '83f766c7d54f39f0f8f99bf6ae4364c1db505399c2fb270155d3d975d2789c37');
    const entry = pinnedFile(path.join(modules, '@deepseek-ai/dsh/lib/bin.js'), 'd35e3bd512c438ff509e4b0d0a39fc63d07076d340ea9d6a2a848c3a7c7e74ce');
    pinnedFile(path.join(modules, '@deepseek-ai/dsh-acp/lib/index.js'), '724a2e3858eb7c89be61f83e2f93d746e8174e5a0304f8501f6ba9d815281289');
    if (JSON.parse(readFileSync(path.join(modules, '@deepseek-ai/dsh/package.json'), 'utf8')).version !== DSH_VERSION) throw fail();
    return {modules, command, entry};
  } catch { throw fail(); }
}

export function deepSeekHarnessProfile({installation, connectorId, model, effort = 'default', accountId, contextTokens, outputTokens}) {
  if (!['claude', 'deepseek'].includes(connectorId) || !Number.isSafeInteger(contextTokens) || !Number.isSafeInteger(outputTokens) ||
      outputTokens < 1 || contextTokens <= outputTokens) throw fail();
  const provider = connectorId === 'deepseek' ? 'deepseek-official' : 'pritha-anthropic';
  return {id: 'deepseek-harness-' + connectorId, revision: DSH_VERSION, accountId,
    acpModelValue: JSON.stringify([provider, model]), command: installation.command,
    args: [launcher, installation.entry, connectorId, model, effort, String(contextTokens), String(outputTokens)], readOnlyRoots: [installation.modules, launcher]};
}
