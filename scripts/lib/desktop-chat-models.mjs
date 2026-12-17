import { listClaudeModels } from '../claude/messages-client.mjs';
import { normalizeNeuralDeepModels } from '../neuraldeep/provider-service.mjs';
import { normalizeOpenRouterAccount, normalizeOpenRouterModels, OPENROUTER_BASE_URL } from '../openai-compatible/catalog.mjs';
import { providerJson, ProviderHttpError } from './provider-http.mjs';

export async function desktopChatModels(provider, key, fetchImpl = globalThis.fetch) {
  if (typeof key !== 'string' || !/^[\x21-\x7e]{1,8192}$/.test(key)) throw new ProviderHttpError(401, 'provider_pending_auth');
  const options = { headers: { authorization: 'Bearer ' + key }, fetchImpl };
  let rows;
  if (provider === 'claude') {
    rows = (await listClaudeModels({ apiKey: key, fetchImpl })).filter(row => row.lifecycle !== 'retired');
  } else if (provider === 'openrouter') {
    const account = normalizeOpenRouterAccount(await providerJson(OPENROUTER_BASE_URL + '/key', options));
    if (account.managementOnly) throw new ProviderHttpError(403, 'provider_pending_auth');
    const catalog = await providerJson(OPENROUTER_BASE_URL + '/models', { ...options, maxBytes: 8 * 1024 * 1024 });
    rows = normalizeOpenRouterModels(catalog).filter(row => !row.id.startsWith('openrouter/'));
  } else if (provider === 'neuraldeep') {
    rows = normalizeNeuralDeepModels(await providerJson('https://api.neuraldeep.ru/v1/models', options)).filter(row => row.available !== false);
  } else {
    throw new ProviderHttpError(400, 'provider_input_invalid');
  }
  return rows.filter(row => /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,191}$/.test(row.id)).map(row => ({ id: row.id, label: row.label || row.id }));
}
