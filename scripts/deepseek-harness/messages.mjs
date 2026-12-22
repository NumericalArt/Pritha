import { randomBytes } from 'node:crypto';
import { listenClaudeApiProxy } from '../claude/api-proxy.mjs';
import { ClaudeResponseUsage } from '../claude/request-budget.mjs';

const fail = code => Object.assign(new Error('The model response could not be verified.'), {code});

/** Release a model step to the harness only after the provider has confirmed its
 * model, terminal frame and allowed tools. The real credential stays in Pritha. */
export async function harnessMessages({connectorId, apiKey, model, timeoutMs, maxOutputTokens, tools = [],
  beforeRequest, onProviderRequest, fetchImpl = globalThis.fetch, maxRequests = 32}) {
  const token = randomBytes(32).toString('hex');
  const allowed = new Set(tools);
  let count = 0, lastError = null, total = null;
  const observed = [];
  const proxy = await listenClaudeApiProxy({messagesProvider: connectorId, localToken: token, apiKey, model, timeoutMs,
    maxOutputTokens, allowedTools: tools, beforeRequest, fetchImpl: async (url, init) => {
      const start = Date.now();
      let attempted = false, status = 0, receipt = null;
      try {
        if (!new URL(url).pathname.endsWith('/messages') || count >= maxRequests) throw fail('provider_request_limit');
        const requested = JSON.parse(init.body);
        ++count;
        attempted = true;
        const response = await fetchImpl(url, init);
        status = response.status;
        if (!response.ok) {
          lastError = ({401:'provider_pending_auth',403:'provider_pending_auth',402:'provider_billing_required',429:'provider_rate_limited'})[response.status] || 'provider_unavailable';
          return response;
        }
        let size = 0;
        const chunks = [];
        for await (const chunk of response.body) {
          if ((size += chunk.byteLength) > 8 * 1024 * 1024) throw fail('provider_output_limit');
          chunks.push(Buffer.from(chunk));
        }
        const body = Buffer.concat(chunks, size);
        const offered = new Set((requested.tools ?? []).map(tool=>tool.name));
        const verifyMessage = message => {
          if (message?.model !== model) throw fail('provider_model_identity_mismatch');
        };
        const verifyBlocks = blocks => {
          for (const block of blocks) {
            if (block?.type === 'server_tool_use' || block?.type === 'tool_use' && (!allowed.has(block.name) || !offered.has(block.name)))
              throw fail('provider_tool_identity_mismatch');
          }
        };
        if (requested.stream) {
          for (const line of body.toString('utf8').split('\n')) {
            if (!line.startsWith('data:')) continue;
            const frame = JSON.parse(line.slice(5));
            if (frame.type === 'content_block_start') verifyBlocks([frame.content_block]);
            if (frame.type === 'message_start') { verifyMessage(frame.message); verifyBlocks(frame.message.content ?? []); }
          }
        } else {
          const message = JSON.parse(body);
          verifyMessage(message); verifyBlocks(message.content);
        }
        const usage = new ClaudeResponseUsage(model, requested.stream === true);
        usage.push(body);
        const result = usage.finish();
        if (observed.includes(result.messageId)) throw fail('provider_usage_conflict');
        observed.push(result.messageId);
        receipt = result.usage;
        total = Object.fromEntries(Object.entries(result.usage).map(([field, value]) => [field, (total?.[field] ?? 0) + value]));
        return new Response(body, {headers: {'content-type': requested.stream ? 'text/event-stream' : 'application/json'}});
      } catch (error) {
        lastError = error.code === 'provider_usage_invalid' ? 'provider_response_unconfirmed' : error.code || 'provider_response_unconfirmed';
        throw error;
      } finally {
        await onProviderRequest?.({method:'POST', path:'/v1/messages', upstreamAttempted:attempted, status,
          durationMs:Date.now()-start, usage:receipt, usageKnown:Boolean(receipt), error:lastError ? {code:lastError} : null});
      }
    }});
  return {endpoint: {url: proxy.baseUrl, token}, close: proxy.close, stats: () => ({requests:count, confirmed:observed.length, usage:total, error:lastError})};
}
