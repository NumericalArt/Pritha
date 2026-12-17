// Each request gets only its public passages and question. Answer keys stay with the grader.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { loadPrithaRuntimeEnv } from '../../lib/env.mjs';
import { resolvePrithaRoot, resolvePrithaStatePathFrom } from '../../lib/paths.mjs';
import { readLocalServerConfiguration, startOwnedLocalServer } from '../../openai-compatible/owned-local-server.mjs';

const directory = path.resolve(process.argv[2]);
const { root, stateRoot } = loadPrithaRuntimeEnv({ root: resolvePrithaRoot(), pathOnly: true });
const privateRuns = resolvePrithaStatePathFrom({ root, stateRoot }, 'private', 'experiments');
if (path.dirname(directory) !== privateRuns) throw new Error('Use an isolated run in the selected private experiments directory');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const lock = JSON.parse(await readFile(path.join(directory, 'lock.json')));
const bytes = await readFile(path.join(directory, 'inputs.json'));
if (sha(bytes) !== lock.frozen['inputs.json'] || sha(await readFile(new URL(import.meta.url))) !== lock.harness['generate.mjs']) {
  throw new Error('Frozen inputs or generator changed');
}
const plan = JSON.parse(bytes);
const configRoot = root === stateRoot ? path.join(root, '.private') : stateRoot;
const installed = JSON.parse(await readFile(path.join(configRoot, 'local-runtime', 'server.json')));
const config = readLocalServerConfiguration({ root, stateRoot }, { baseUrl: installed.endpoint, modelId: plan.model });
const modelFile = config.args[config.args.indexOf('--model') + 1];
const modelHash = createHash('sha256');
for await (const chunk of createReadStream(modelFile)) modelHash.update(chunk);
const schema = {
  type: 'object', additionalProperties: false, required: ['status', 'answer', 'source'],
  properties: {status: {type: 'string', enum: ['answer', 'insufficient']}, answer: {type: 'string'},
    source: {type: 'string', enum: ['none', 'S1', 'S2', 'S3', 'S4', 'S5']}}
};
const recordsPath = path.join(directory, 'responses.jsonl');
let priorText = '';
try { priorText = await readFile(recordsPath, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
const completed = new Set(priorText.trim().split('\n').filter(Boolean).map(line => {
  const record = JSON.parse(line);
  if (record.inputs_sha256 !== lock.frozen['inputs.json']) throw new Error('Mismatched prior response');
  return record.id + record.variant;
}));
const metadata = {model: plan.model, modelFile: path.basename(modelFile), modelSha256: modelHash.digest('hex'),
  serverSha256: config.commandSha256, device: config.args[config.args.indexOf('--device') + 1],
  startedAt: new Date().toISOString(), ownedProcessExited: false};
const cancellation = new AbortController();
process.once('SIGINT', () => cancellation.abort());
process.once('SIGTERM', () => cancellation.abort());
const server = await startOwnedLocalServer({ root, stateRoot, timeoutMs: 55 * 60 * 1000, signal: cancellation.signal }, config);
try {
  for (const [id, variant] of plan.order) {
    if (completed.has(id + variant)) continue;
    await server.verify();
    const item = plan.inputs.find(row => row.id === id);
    const context = item.passages.map(p => `[${p.id}] ${p.path} / ${p.heading}\n${p.text}`).join('\n\n');
    const messages = [{role: 'system', content: plan.system[variant]},
      {role: 'user', content: `Публичные фрагменты:\n${context}\n\nВопрос: ${item.question}`}];
    const payload = {model: plan.model, messages, temperature: plan.temperature, seed: plan.seed,
      max_tokens: plan.max_tokens, stream: false, chat_template_kwargs: {enable_thinking: false},
      response_format: {type: 'json_schema', json_schema: {name: 'standard_answer', strict: true, schema}}};
    const clock = performance.now();
    const res = await fetch(server.baseUrl + '/chat/completions', {method: 'POST',
      headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload),
      signal: AbortSignal.any([cancellation.signal, AbortSignal.timeout(210_000)])});
    if (!res.ok) throw new Error(`Local inference HTTP ${res.status} for ${id}`);
    const result = await res.json();
    const choice = result.choices?.[0];
    const content = choice?.message?.content ?? '';
    let response = null;
    try { response = JSON.parse(content); } catch { /* The grader counts malformed responses. */ }
    const record = {id, variant, inputs_sha256: lock.frozen['inputs.json'], request_sha256: sha(JSON.stringify(payload)),
      user_sha256: sha(messages[1].content), elapsed_ms: Math.round(performance.now() - clock),
      usage: {input: result.usage?.prompt_tokens ?? null, output: result.usage?.completion_tokens ?? null},
      finish: choice?.finish_reason ?? null, response, invalid_final_text: response === null ? content : undefined};
    await appendFile(recordsPath, JSON.stringify(record) + '\n', {mode: 0o600});
    completed.add(id + variant);
    console.log(`Completed ${completed.size}/${plan.order.length}; ${record.elapsed_ms} ms`);
  }
} finally {
  const stopped = await server.close();
  metadata.ownedProcessExited = stopped.processTreeExited === true;
  metadata.finishedAt = new Date().toISOString();
  await writeFile(path.join(directory, 'runtime.json'), JSON.stringify(metadata, null, 2) + '\n', {mode: 0o600});
  if (!metadata.ownedProcessExited) throw new Error('Local inference process exit is unverified');
}
