// Entry inside the provider sandbox. The only model credential in this process
// is a short-lived capability for one Pritha loopback endpoint.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [entry, connector, model, effort, context, output] = process.argv.slice(2);
if (!['deepseek', 'claude'].includes(connector) || !/^[a-zA-Z0-9._-]{1,120}$/.test(model) ||
    !/^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.PRITHA_MODEL_BASE_URL ?? '')) throw new Error('Invalid harness launch profile');
const home = homedir();
const worktree = process.cwd();
process.chdir(home);
process.env.DSH_HOME = path.join(home, 'dsh-state');
const scratch = mkdtempSync(path.join(home, 'launch-'));
process.env.TMPDIR = scratch;
const patch = path.join(scratch, 'pritha.json');
const provider = connector === 'deepseek' ? 'deepseek-official' : 'pritha-anthropic';
const route = {apiKeyEnv: 'PRITHA_MODEL_CAPABILITY', baseURL: process.env.PRITHA_MODEL_BASE_URL,
  models: [{id: model, name: model, contextWindow: Number(context), maxTokens: Number(output)}]};
const disabled = ['tool-bash', 'tool-pwsh', 'tool-jobs', 'tool-fs', 'tool-fs-search', 'tool-skill', 'tool-subagent',
  'tool-subagent-fork', 'tool-subagent-control', 'tool-agent-team', 'tool-workflow', 'tool-todo', 'tool-goal', 'tool-web',
  'agent-instructions', 'skill-filesystem', 'upstream-skills', 'goal-round-driver', 'llm-retry', 'mcp-resources'];
const patches = disabled.map(id => ({id, disabled: true}));
patches.push({id: 'acp', config: {provider, model}}, {id: 'sandbox-policy', config: {mode: 'read-only', workspaceRoot: worktree}});
if (connector === 'deepseek') {
  patches.push({id: 'llm-deepseek', config: {...route,
    ...(effort === 'none' ? {thinking: 'disabled'} : effort && effort !== 'default' ? {reasoningEffort: effort} : {})}});
} else {
  patches.push({id: 'llm-deepseek', disabled: true}, {id: 'llm-deepseek-account', disabled: true},
    {id: 'llm-pi-ai', config: {providers: {[provider]: {...route, api: 'anthropic-messages', retryPolicy: {mode: 'normal', maxRetries: 0}}}}});
}
try {
  writeFileSync(patch, JSON.stringify(patches), {mode: 0o600, flag: 'wx'});
  process.argv = [process.execPath, entry, '--profile', 'acp', '--patch', patch];
  const {runCli} = await import(pathToFileURL(entry).href);
  await runCli();
} finally { rmSync(scratch, {recursive: true, force: true}); }
