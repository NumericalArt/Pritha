import { listClaudeModels } from '../claude/messages-client.mjs';
import { normalizeNeuralDeepModels } from '../neuraldeep/provider-service.mjs';
import { normalizeOpenRouterAccount, normalizeOpenRouterModels, OPENROUTER_BASE_URL } from '../openai-compatible/catalog.mjs';
import { providerJson, ProviderHttpError } from './provider-http.mjs';

const openaiBase = 'https://api.openai.com/v1';
function authorization(key) {
  if (typeof key !== 'string' || !/^[\x21-\x7e]{1,8192}$/.test(key)) throw new ProviderHttpError(401, 'provider_pending_auth');
  return { authorization: 'Bearer ' + key };
}

// The Models list also includes speech, embedding, image and Realtime models.
function openAIChatModel(id) {
  return typeof id === 'string' && /^(?:gpt-[0-9]|chatgpt-|o[1-9](?:-|$)|ft:)/.test(id) &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]{0,191}$/.test(id) &&
    !/-(?:audio|realtime|transcribe|tts|image|embedding|search|deep-research|codex|instruct|pro)(?:-|$)/.test(id);
}

export async function requestOpenAIText(model, messages, { apiKey, signal, fetchImpl, transport = 'chat-completions' }) {
  if (!openAIChatModel(model)) throw new ProviderHttpError(400, 'provider_chat_model_invalid');
  if (!Array.isArray(messages) || !messages.length || messages.length > 100 || messages.some(message =>
    !message || !['user', 'assistant'].includes(message.role) || typeof message.content !== 'string' ||
    Object.keys(message).some(field => field !== 'role' && field !== 'content')
  )) throw new ProviderHttpError(400, 'provider_input_invalid');

  const responses = transport === 'responses';
  if (!responses && transport !== 'chat-completions') throw new ProviderHttpError(400, 'provider_input_invalid');
  const result = await providerJson(openaiBase + (responses ? '/responses' : '/chat/completions'), {
    method: 'POST', headers: authorization(apiKey), fetchImpl, signal, timeoutMs: 60_000,
    jsonBody: responses ? { model, input: messages, max_output_tokens: 4096, store: false }
      : { model, messages, max_completion_tokens: 4096, store: false },
  });
  // OpenAI can return the dated snapshot of the requested alias.
  const dated = typeof result.model === 'string' && result.model.startsWith(model + '-') &&
    /^\d{4}-\d{2}-\d{2}$/.test(result.model.slice(model.length + 1));
  if (result.model !== model && !dated) throw new ProviderHttpError(422, 'runtime_identity_mismatch');
  if (responses) {
    if (result.incomplete_details?.reason === 'max_output_tokens') throw new ProviderHttpError(422, 'provider_output_limit');
    if (result.status !== 'completed' || !Array.isArray(result.output)) throw new ProviderHttpError(502, 'provider_response_invalid');
    const content = [];
    for (const item of result.output) {
      if (item?.type === 'reasoning') continue;
      if (item?.type !== 'message' || item.role !== 'assistant' || !Array.isArray(item.content)) throw new ProviderHttpError(502, 'provider_response_invalid');
      for (const part of item.content) {
        const text = part?.type === 'output_text' ? part.text : part?.type === 'refusal' ? part.refusal : null;
        if (typeof text !== 'string') throw new ProviderHttpError(502, 'provider_response_invalid');
        content.push({type: 'text', text});
      }
    }
    if (!content.length) throw new ProviderHttpError(502, 'provider_response_invalid');
    return {content};
  }
  const choice = result.choices?.[0];
  if (choice?.finish_reason === 'length') throw new ProviderHttpError(422, 'provider_output_limit');
  if (choice?.finish_reason !== 'stop' || choice.message?.role !== 'assistant' ||
    typeof choice.message.content !== 'string' || choice.message.tool_calls?.length) throw new ProviderHttpError(502, 'provider_response_invalid');
  return { content: [{ type: 'text', text: choice.message.content }] };
}

export async function desktopChatModels(provider, key, fetchImpl = globalThis.fetch) {
  const options = { headers: authorization(key), fetchImpl };
  let rows;
  if (provider === 'openai') {
    const catalog = await providerJson(openaiBase + '/models', options);
    if (!Array.isArray(catalog.data)) throw new ProviderHttpError(502, 'provider_metadata_invalid');
    rows = catalog.data.filter(row => openAIChatModel(row?.id));
  } else if (provider === 'claude') {
    rows = (await listClaudeModels({ apiKey: key, fetchImpl })).filter(row => row.lifecycle !== 'retired');
  } else if (provider === 'openrouter') {
    const account = normalizeOpenRouterAccount(await providerJson(OPENROUTER_BASE_URL + '/key', options));
    if (account.managementOnly) throw new ProviderHttpError(403, 'provider_pending_auth');
    const catalog = await providerJson(OPENROUTER_BASE_URL + '/models', { ...options, maxBytes: 8 * 1024 * 1024 });
    rows = normalizeOpenRouterModels(catalog).filter(row => row.chatCompletions && !row.id.startsWith('openrouter/'));
  } else if (provider === 'neuraldeep') {
    rows = normalizeNeuralDeepModels(await providerJson('https://api.neuraldeep.ru/v1/models', options)).filter(row => row.available !== false);
  } else {
    throw new ProviderHttpError(400, 'provider_input_invalid');
  }
  return rows.filter(row => /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,191}$/.test(row.id)).map(row => ({ id: row.id, label: row.label || row.id }));
}
