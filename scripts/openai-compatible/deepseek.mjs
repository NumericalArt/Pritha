import { createHash } from 'node:crypto';
import { providerJson } from '../lib/provider-http.mjs';

export const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';
export const DEEPSEEK_EFFORTS = Object.freeze(['none', 'low', 'high', 'max']);
const supportedModels = new Set(['deepseek-flash', 'deepseek-v4-pro']);

// Published capabilities for these exact offerings, checked 2026-12-21.
// https://api-docs.deepseek.com/quick_start/pricing/
// https://api-docs.deepseek.com/api/list-models/
const publishedContext = 1_048_576;
const publishedOutput = 393_216;
export const isDeepSeekModel = id => supportedModels.has(id);
export const deepSeekCredentialIdentity = key => createHash('sha256').update('deepseek\0' + key).digest('hex');

function invalidMetadata() {
  throw Object.assign(new Error('DeepSeek metadata is invalid.'), {code:'provider_metadata_invalid'});
}

function modelCatalog(catalog) {
  if (catalog.object !== 'list' || !Array.isArray(catalog.data)) invalidMetadata();
  const models = [];
  const seen = new Set();
  for (const row of catalog.data) {
    if (!isDeepSeekModel(row?.id)) continue;
    if (row.object !== 'model' || row.owned_by !== 'deepseek' || seen.has(row.id)) invalidMetadata();
    seen.add(row.id);
    // The catalog permits omission of optional fields. Invalid supplied values
    // must not expand the model's declared capabilities.
    const {context_window:context = publishedContext, max_output_tokens:output = publishedOutput,
      input_modalities:inputs = ['text'], output_modalities:outputs = ['text']} = row;
    const levels = row.effort === undefined ? ['low','high','max'] : row.effort?.supported_levels;
    if (!Number.isSafeInteger(context) || !Number.isSafeInteger(output) || output < 1 || output >= context) invalidMetadata();
    if (!Array.isArray(inputs) || !Array.isArray(outputs) || !Array.isArray(levels) || !levels.every(level => typeof level === 'string')) invalidMetadata();
    if (!inputs.includes('text') || !outputs.includes('text')) continue;
    const efforts = DEEPSEEK_EFFORTS.filter(level => level === 'none' || levels.includes(level));
    models.push({id:row.id, tools:true, responses:true, reasoningControl:true, efforts:['default', ...efforts],
      contextTokens:context, outputTokens:output, inputModalities:['text']});
  }
  return models;
}

function accountBalance(payload) {
  if (typeof payload.is_available !== 'boolean' || !Array.isArray(payload.balance_infos)) invalidMetadata();
  const balances = {};
  for (const row of payload.balance_infos) {
    if (!['USD','CNY'].includes(row?.currency) || Object.hasOwn(balances,row.currency)) invalidMetadata();
    if (typeof row.total_balance !== 'string' || !/^-?\d{1,15}(?:\.\d{1,12})?$/.test(row.total_balance)) invalidMetadata();
    balances[row.currency] = Number(row.total_balance);
  }
  return {isAvailable:payload.is_available, balances};
}

export async function deepSeekMetadata(key, fetchImpl) {
  const options = {headers:{authorization:'Bearer ' + key}, fetchImpl, timeoutMs:5000, maxBytes:256000};
  const [catalog,balance] = await Promise.all([
    providerJson(DEEPSEEK_BASE_URL + '/models', options),
    providerJson(DEEPSEEK_BASE_URL + '/user/balance', options),
  ]);
  const account = accountBalance(balance);
  return {models:modelCatalog(catalog), endpoint:DEEPSEEK_BASE_URL, account, code:account.isAvailable ? null : 'provider_billing_required'};
}
