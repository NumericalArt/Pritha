import { startAcpTaskRun } from '../lib/acp/task-runner.mjs';
import { readProviderCredential } from '../lib/provider-credential.mjs';
import { deepSeekCredentialIdentity, isDeepSeekModel } from '../openai-compatible/deepseek.mjs';
import { deepSeekHarnessInstallation, deepSeekHarnessProfile } from './profile.mjs';
import { harnessMessages } from './messages.mjs';

const fail = code => Object.assign(new Error('The DeepSeek Harness turn could not complete.'), {code});
export async function startDeepSeekHarnessRun(options, dependencies = {}) {
  const {root,stateRoot,model,timeoutMs} = options;
  if (!isDeepSeekModel(model)) throw fail('provider_input_invalid');
  const key = (dependencies.readCredential || readProviderCredential)('deepseek', {stateRoot, env:options.env || process.env});
  if (!key) throw fail('provider_pending_auth');
  const accountId = deepSeekCredentialIdentity(key);
  if (options.credentialIdentity !== accountId) throw fail('runtime_identity_mismatch');
  const installation = dependencies.installation || deepSeekHarnessInstallation({root, stateRoot});
  const profile = deepSeekHarnessProfile({installation, connectorId:'deepseek', model, effort:options.effort, accountId,
    contextTokens:options.modelContextTokens,outputTokens:options.maxOutputTokens});
  return startAcpTaskRun(options,{connectorId:'deepseek',segmentId:'deepseek-harness',profile,connect:async({tools,check})=>{
    const messages = await harnessMessages({connectorId:'deepseek',apiKey:key,model,timeoutMs,
      maxOutputTokens:options.maxOutputTokens || 8192,tools,fetchImpl:dependencies.fetchImpl,
      onProviderRequest:options.onProviderRequest,beforeRequest:check});
    return {clientOptions:{modelEndpoint:messages.endpoint},close:messages.close,
      usage:()=>messages.stats().usage,failure:()=>messages.stats().error,verifyTurn(turn){
        const {error,requests,confirmed}=messages.stats();
        if (error || !turn.replayed && (confirmed<1 || confirmed!==requests)) throw fail(error || 'provider_response_unconfirmed');
      }};
  }});
}
