import assert from 'node:assert/strict';
import {lstatSync,readFileSync,realpathSync} from 'node:fs';

const fields = {inputTokens:'input_tokens',cachedInputTokens:'cached_input_tokens',cacheWriteInputTokens:'cache_write_input_tokens',
  outputTokens:'output_tokens',reasoningOutputTokens:'reasoning_output_tokens',totalTokens:'total_tokens'};

// Inspect only the native archive for this bound attempt. Preserve the executor's own
// recovery rule. No thread/resume, unarchive, subscription or model request is needed.
export async function auditArchive(connection, receipt, cwd, observedUsage) {
  assert.equal(receipt.thread_cleanup,'archived');
  const {thread} = await connection.request('thread/read',{threadId:receipt.thread_id,includeTurns:true},10_000);
  assert.ok(thread.id === receipt.thread_id && thread.cwd === realpathSync(cwd) && thread.ephemeral === false);
  const [first,tail,...extra] = thread.turns;
  assert.equal(extra.length,0);
  assert.equal(first.id,receipt.turn_id);
  assert.equal(first.status,receipt.turn_status);
  assert.ok(['completed','failed','interrupted'].includes(first.status));
  assert.ok(lstatSync(thread.path).isFile());
  const events = readFileSync(thread.path,'utf8').trim().split('\n').map(l=>JSON.parse(l));
  const meta = events.find(e=>e.type === 'session_meta')?.payload;
  assert.equal(meta?.id,thread.id);
  assert.equal(meta.cwd,thread.cwd);
  const contexts = events.filter(e=>e.type === 'turn_context').map(e=>e.payload);
  assert.ok(contexts.length && contexts.every(c=>c.model === receipt.model_observed && c.effort === receipt.effort_requested && c.approval_policy === 'never'));
  const records = events.filter(e=>e.type === 'token_usage_record').map(e=>e.payload);
  assert.ok(records.length && records.every(r=>r.thread_id === thread.id && r.turn_id === first.id && r.response_id));
  assert.equal(new Set(records.map(r=>r.response_id)).size,records.length);
  const cumulative = records.at(-1).thread_token_usage;
  for (const [camel,snake] of Object.entries(fields)) {
    const total = records.reduce((s,r)=>s+r.usage[snake],0);
    assert.ok(Number.isSafeInteger(total) && total >= 0);
    assert.equal(total,cumulative[snake]);
    assert.equal(total,observedUsage[camel],snake);
  }
  assert.equal(cumulative.cache_write_input_tokens,0);
  assert.equal(receipt.tokens_used,cumulative.input_tokens - cumulative.cached_input_tokens + cumulative.output_tokens);
  if (tail) {
    assert.ok(first.status === 'completed' && tail.status === 'interrupted' && tail.items.length === 0 && tail.startedAt >= first.completedAt);
    const end = events.findIndex(e=>e.type === 'event_msg' && e.payload.type === 'task_complete' && e.payload.turn_id === first.id);
    assert.ok(end >= 0);
    const after = events.slice(end+1);
    assert.ok(after.some(e=>e.payload?.type === 'task_started' && e.payload.turn_id === tail.id));
    assert.ok(after.some(e=>e.payload?.type === 'turn_aborted' && e.payload.turn_id === tail.id));
    assert.ok(after.some(e=>e.payload?.type === 'thread_goal_updated' && e.payload.goal?.status === 'paused' && e.payload.goal.tokensUsed === receipt.tokens_used));
    assert.ok(after.every(e=> (e.type === 'turn_context' && e.payload.turn_id === tail.id)
      || (e.type === 'response_item' && e.payload.type === 'message' && e.payload.role === 'developer')
      || (e.type === 'event_msg' && ['task_started','thread_goal_updated','turn_aborted'].includes(e.payload.type))));
  }
  return {nativeTurns:thread.turns.length,billedResponses:records.length,emptyInterruptedTailMs:tail?.durationMs ?? null,
    maxRequestInput:Math.max(...records.map(r=>r.usage.input_tokens)),singleProductiveTurn:true};
}
