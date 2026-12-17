// Run the frozen public QA packets through the native Codex App Server.
import { createHash } from 'node:crypto';
import { appendFile, mkdtemp, readFile, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { CodexAppServerConnection } from '../../agents-mother/execution-backends.mjs';
import { loadPrithaRuntimeEnv } from '../../lib/env.mjs';
import { resolvePrithaRoot, resolvePrithaStatePathFrom } from '../../lib/paths.mjs';

const model = 'gpt-6.3-astra';
const effort = 'max';
const schema = {
  type: 'object', additionalProperties: false, required: ['status', 'answer', 'source'],
  properties: {status: {type: 'string', enum: ['answer', 'insufficient']}, answer: {type: 'string'},
    source: {type: 'string', enum: ['none', 'S1', 'S2', 'S3', 'S4', 'S5']}}
};
const sha = data => createHash('sha256').update(data).digest('hex');
const [runArg, referenceArg] = process.argv.slice(2);
if (!runArg || !referenceArg) throw new Error('Expected the prepared private run directory and the public Qwen results JSON');
const directory = path.resolve(runArg);
const { root, stateRoot } = loadPrithaRuntimeEnv({ root: resolvePrithaRoot(), pathOnly: true });
if (path.dirname(directory) !== resolvePrithaStatePathFrom({root, stateRoot}, 'private', 'experiments')) {
  throw new Error('Select a prepared run in the current instance’s private experiment directory');
}
const file = name => path.join(directory, name);
const reference = JSON.parse(await readFile(referenceArg, 'utf8'));
const lockBytes = await readFile(file('lock.json'));
if (sha(lockBytes) !== reference.freeze_sha256) throw new Error('Freeze differs from the original experiment');
const inputs = await readFile(file('inputs.json'));
if (sha(inputs) !== reference.frozen_files['inputs.json']) throw new Error('Input packet integrity check failed');
const plan = JSON.parse(inputs);
const packets = new Map();
for (const item of plan.inputs) {
  const passages = item.passages.map(p => `[${p.id}] ${p.path} / ${p.heading}\n${p.text}`).join('\n\n');
  const prompt = `Публичные фрагменты:\n${passages}\n\nВопрос: ${item.question}`;
  const previous = reference.questions.find(q => q.id === item.id);
  if (sha(prompt) !== previous?.user_message_sha256) throw new Error('Prompt differs from the original Qwen request');
  packets.set(item.id, prompt);
}
const config = {
  model_reasoning_effort: effort, model_reasoning_summary: 'none', project_doc_max_bytes: 0,
  web_search: 'disabled', 'features.skip_host_skill_discovery': true,
  ...Object.fromEntries(['apps', 'hooks', 'memories', 'multi_agent', 'plugins', 'skill_search',
    'shell_tool', 'shell_snapshot', 'computer_use', 'unified_exec'].map(name => ['features.' + name, false]))
};
const settings = {model, modelProvider: 'openai', allowProviderModelFallback: false, ephemeral: true,
  sandbox: 'read-only', approvalPolicy: 'never', environments: [], selectedCapabilityRoots: [],
  runtimeWorkspaceRoots: [], dynamicTools: [], developerInstructions: '', config};
const manifest = {generator_sha256: sha(await readFile(new URL(import.meta.url))), freeze_sha256: sha(lockBytes),
  model, effort, transport: 'Codex App Server JSON-RPC over stdio', thread_settings: settings, output_schema: schema};
const manifestText = JSON.stringify(manifest, null, 2) + '\n';
try {
  await writeFile(file('codex-lock.json'), manifestText, {mode: 0o600, flag: 'wx'});
} catch (error) {
  if (error.code !== 'EEXIST' || await readFile(file('codex-lock.json'), 'utf8') !== manifestText) throw error;
}

// Keep only the final message, token counts, and the events needed to validate a trial.
class EvaluationConnection extends CodexAppServerConnection {
  dispatchNotification({method, params = {}}) {
    const trial = this.trial;
    if (!trial || params.threadId !== trial.threadId) return;
    if (method === 'model/rerouted') trial.rerouted = true;
    if (method === 'item/started' || method === 'item/completed') {
      const {item} = params;
      if (!['userMessage', 'reasoning', 'agentMessage'].includes(item.type)) trial.extraItems.add(item.type);
      if (method === 'item/completed' && item.type === 'agentMessage' && item.phase !== 'commentary') {
        trial.final = item.text;
      }
    }
    if (method === 'thread/tokenUsage/updated') {
      trial.usage = params.tokenUsage.last;
      super.dispatchNotification({method, params: {turnId: params.turnId}});
    }
    if (method === 'turn/completed') {
      const {id, status, error, durationMs} = params.turn;
      trial.elapsed = Math.round(performance.now() - trial.started);
      super.dispatchNotification({method, params: {id, status, error: error?.message, durationMs}});
    }
  }
}

const cwd = await mkdtemp(path.join(tmpdir(), 'public-qa-'));
const connection = new EvaluationConnection({cwd, codexBin: process.env.PRITHA_CODEX_BIN || process.env.CODEX_APP_RUNTIME_CLI_PATH || 'codex'});
const meta = {model, effort, transport: manifest.transport, startedAt: new Date().toISOString(), ownedProcessExited: false};
const recordsPath = file('responses.jsonl');
try {
  await connection.start();
  await connection.request('initialize', {clientInfo: {name: 'public-standards-eval', version: '1.0'},
    capabilities: {experimentalApi: true, optOutNotificationMethods: ['item/agentMessage/delta',
      'item/reasoning/textDelta', 'item/reasoning/summaryTextDelta', 'item/reasoning/summaryPartAdded']}});
  connection.notify('initialized');
  const account = await connection.request('account/read', {refreshToken: false});
  meta.auth = account.account?.type;
  if (meta.auth !== 'chatgpt') throw new Error('The run requires the signed-in Codex ChatGPT transport');
  let cursor, entry;
  do {
    const page = await connection.request('model/list', {includeHidden: true, limit: 100, cursor});
    entry = page.data.find(x => x.model === model);
    cursor = page.nextCursor;
  } while (!entry && cursor);
  meta.catalogEfforts = entry?.supportedReasoningEfforts.map(x => x.reasoningEffort) ?? [];
  if (!meta.catalogEfforts.includes(effort)) throw new Error('The selected Codex binary does not advertise this model at max');
  let count = 0;
  // Start fresh rather than overwriting or silently mixing trial sets after a failure.
  await writeFile(recordsPath, '', {mode: 0o600, flag: 'wx'});
  for (const [id, variant] of plan.order) {
    const prompt = packets.get(id);
    const baseInstructions = plan.system[variant];
    if (baseInstructions !== reference.system_prompts[variant]) throw new Error('System prompt mismatch');
    const thread = await connection.request('thread/start', {...settings, cwd, baseInstructions}, 45_000);
    if (thread.model !== model || thread.reasoningEffort !== effort || thread.modelProvider !== 'openai' ||
        !thread.thread.ephemeral || thread.instructionSources?.length) throw new Error('Thread settings or instruction sources changed');
    meta.cliVersion = thread.thread.cliVersion;
    const threadId = thread.thread.id;
    const trial = {threadId, extraItems: new Set(), rerouted: false, started: performance.now()};
    connection.trial = trial;
    const turnSettings = {model, effort, summary: 'none', outputSchema: schema, input: [{type: 'text', text: prompt}]};
    const {turn} = await connection.request('turn/start', {...turnSettings, threadId}, 45_000);
    const finished = await connection.waitForNotification(m => m.method === 'turn/completed' && m.params.id === turn.id, 300_000);
    if (finished.params.status !== 'completed') throw new Error(`Incomplete trial ${id}/${variant}: ${finished.params.error || finished.params.status}`);
    if (trial.rerouted || trial.extraItems.size) throw new Error(`Invalid model routing or tool activity on ${id}/${variant}`);
    if (!trial.usage) await connection.waitForNotification(m => m.method === 'thread/tokenUsage/updated' && m.params.turnId === turn.id, 5_000);
    const u = trial.usage;
    if (![u?.inputTokens, u?.outputTokens, u?.cachedInputTokens, u?.reasoningOutputTokens, u?.totalTokens]
      .every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error('Missing token counts from Codex');
    let response = null;
    try { response = JSON.parse(trial.final); } catch { /* An invalid final answer fails the frozen rubric. */ }
    const record = {id, variant, inputs_sha256: sha(inputs), user_sha256: sha(prompt),
      request_sha256: sha(JSON.stringify({baseInstructions, turnSettings})), elapsed_ms: trial.elapsed,
      usage: {input: u.inputTokens, output: u.outputTokens, cached_input: u.cachedInputTokens,
        reasoning_output: u.reasoningOutputTokens, total: u.totalTokens},
      finish: 'stop', response, invalid_final_text: response === null ? trial.final : undefined,
      native: {model: thread.model, effort: thread.reasoningEffort, provider: thread.modelProvider,
        ephemeral: thread.thread.ephemeral, service_tier: thread.serviceTier, cli_version: thread.thread.cliVersion,
        rerouted: trial.rerouted, extra_items: [...trial.extraItems], instruction_sources: thread.instructionSources?.length ?? 0,
        status: finished.params.status, server_duration_ms: finished.params.durationMs}};
    await appendFile(recordsPath, JSON.stringify(record) + '\n', {mode: 0o600});
    console.log(`Completed ${++count}/${plan.order.length} in ${trial.elapsed} ms`);
    connection.trial = null;
    connection.recentNotifications.length = 0;
    connection.agentText.clear();
    await connection.request('thread/unsubscribe', {threadId});
  }
} finally {
  const child = connection.child;
  const exited = child ? once(child, 'exit') : Promise.resolve();
  connection.stop();
  await exited;
  meta.ownedProcessExited = true;
  meta.finishedAt = new Date().toISOString();
  await writeFile(file('runtime.json'), JSON.stringify(meta, null, 2) + '\n', {mode: 0o600});
  await rmdir(cwd);
}
