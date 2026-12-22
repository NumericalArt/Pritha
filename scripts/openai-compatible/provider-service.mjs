import {directAccountIdentity,directChatLimits} from './direct-chat.mjs';
import {DIRECT_CHAT_TRANSPORT,DIRECT_AGENT_TRANSPORT,isLightweightTransport,supportsDirectChat} from '../lib/provider-profile.mjs';
import {deepSeekMetadata,deepSeekCredentialIdentity} from './deepseek.mjs';
import {deepSeekHarnessInstallation,DSH_VERSION} from '../deepseek-harness/profile.mjs';
import {createHash} from 'node:crypto';
import {readProviderCredential,providerCredentialError} from '../lib/provider-credential.mjs';
import {providerJson} from '../lib/provider-http.mjs';
import {normalizeLocalProviderUrl,normalizeProviderPreset} from '../lib/provider-profile.mjs';
import {providerSandboxDependency} from '../lib/provider-sandbox.mjs';
import {ProviderTaskError} from '../lib/provider-task-runtime.mjs';
import {probeCompatibleCli} from './cli-probe.mjs';
import {hostFileAttachmentVerified} from '../lib/provider-file-attachments.mjs';
import {localCliCapabilityError,readLocalServerConfiguration,startOwnedLocalServer,inspectOwnedLocalServer,LOCAL_SERVER_PROBE_TIMEOUT_MS} from './owned-local-server.mjs';
import {localRegistrations,findLocalRegistration} from './local-server-registry.mjs';
import {OPENROUTER_BASE_URL,OPENROUTER_HEADERS,normalizeOpenRouterAccount,normalizeOpenRouterModels,openRouterShortlist,normalizeLocalModels,ollamaModelMetadata,lmStudioModelMetadata} from './catalog.mjs';

export const LOCAL_DISCOVERY_ENDPOINTS=Object.freeze(['http://127.0.0.1:11434/v1','http://127.0.0.1:1234/v1']);
const messages={deepseek_harness_unavailable:'The pinned DeepSeek Harness runtime is missing or could not be verified.',provider_metadata_invalid:'The provider returned incomplete model or balance information.',runtime_identity_mismatch:'The credential for this task has changed. Restore its original connection or switch sessions.',provider_pending_auth:'Connect the selected provider in Settings.',provider_model_unavailable:'Select a model from this server’s current catalog.',provider_tools_unverified:'The selected model has not declared tool support.',provider_protocol_unverified:'This model server has not declared the required Responses protocol.',provider_effort_unavailable:'The selected model does not declare this reasoning setting. Choose one of its supported values.',provider_runtime_unavailable:'A compatible installed Codex CLI is required.',provider_sandbox_unavailable:'A verified host sandbox is required.',provider_billing_required:'The current key budget is exhausted.',provider_rate_limited:'The provider currently limits new requests.',provider_local_cloud_model:'This model uses a remote backend and cannot run in Local offline mode.',provider_offline_unverified:'This local server is reachable, but its network isolation has not been verified.',provider_unavailable:'The selected provider is temporarily unavailable.'};
Object.assign(messages,{provider_local_configuration_invalid:'Review the private Local server manifest before running this model.',provider_local_configuration_mismatch:'The selected Local model or source differs from its private server configuration.',provider_local_binary_changed:'The installed Local server changed. Review and configure it again.',provider_local_process_unverified:'A Local model process needs ownership or exit verification before another task can start.'});
messages.provider_chat_protocol_unavailable='Choose a model with a text Chat Completions endpoint.';
messages.provider_local_cli_limits='Codex CLI requires at least 8,192 context tokens and 1,024 output tokens. Select Lightweight for this model.';
messages.provider_local_startup_timeout='The local model did not finish loading in time. Try again when this Mac has less CPU work.';
messages.provider_local_model_disabled='This Local model is disabled. Choose an enabled model or enable its registration.';
messages.provider_local_installation_changed='The installed oMLX release or model snapshot differs from the verified installation.';
messages.provider_local_busy='Another Local model is using the single inference slot.';
// Local owns one inference server at a time (owned-local-server.mjs holds an exclusive
// lease), so a second Local task waits for the slot instead of failing on the lease.
function capabilities(connectorId){return {steer:false,interrupt:true,approvals:true,tools:false,attachments:{files:false,images:false},usage:'observed',resume:true,sandbox:'host-enforced',offline:false,...(connectorId==='local'?{parallelLimit:1}:{})};}
function result(connectorId,status,code,extra={}){return {connectorId,status,version:null,checkedAt:new Date().toISOString(),capabilities:capabilities(connectorId),models:[],account:null,shortlist:[],endpoint:null,error:code?{code,message:messages[code] || messages.provider_unavailable}:null,...extra};}
function statusFor(code){return code==='provider_pending_auth'?'pending-auth':code==='provider_rate_limited'?'rate-limited':code==='provider_billing_required'?'billing-required':'error';}
function modelFailure(model,preset,transport){
  if(!model)return 'provider_model_unavailable';if(model.cloud)return 'provider_local_cloud_model';
  if(isLightweightTransport(transport)){
    if(transport===DIRECT_AGENT_TRANSPORT && !model.tools)return 'provider_tools_unverified';
    if(model.chatCompletions===false || !model.inputModalities?.includes('text'))return 'provider_chat_protocol_unavailable';
  }else{
    if(!model.responses)return 'provider_protocol_unverified';if(!model.tools)return 'provider_tools_unverified';
  }
  if(!model.efforts.includes(preset.reasoningEffort) || preset.thinkingBudget!==undefined && (!model.thinkingBudget || preset.thinkingBudget<1 || preset.reasoningEffort==='none'))return 'provider_effort_unavailable';
  return null;
}

/** Metadata probes only. Never a completion, model load/download, login or service start. */
export class CompatibleProviderService {
  constructor(options){if(!['openrouter','local','deepseek'].includes(options.connectorId))throw new Error('provider_profile_invalid');this.options=options;this.connectorId=options.connectorId;this.cache=new Map();this.pending=new Map();}
  credential(){return (this.options.readCredential || readProviderCredential)(this.connectorId,{stateRoot:this.options.stateRoot,env:this.options.env || process.env});}
  pinConfiguration(preset){
    if(isLightweightTransport(preset.transport) && supportsDirectChat(this.connectorId)){
      if(this.connectorId==='local')return {...preset,directConnection:(this.options.localConfiguration || readLocalServerConfiguration)(this.options,preset).identity};
      const key=this.credential();
      if(!key)throw new ProviderTaskError('provider_pending_auth',messages.provider_pending_auth,401);
      return {...preset,directConnection:directAccountIdentity(key)};
    }
    if(this.connectorId!=='deepseek')return preset;
    const key=this.credential();
    if(!key)throw new ProviderTaskError('provider_pending_auth',messages.provider_pending_auth,401);
    return {...preset,transport:preset.transport ?? 'codex-cli',credentialIdentity:deepSeekCredentialIdentity(key)};
  }
  async snapshot(input){
    let preset,key='',transport;
    try{
      // Task bindings add a host sandbox policy to the saved preset. Validate
      // that boundary separately; it is not an upstream model setting.
      const {sandbox,credentialIdentity,directConnection,transport:selectedTransport,...configuration}=input || {};
      if(selectedTransport!==undefined && selectedTransport!=='codex-cli' &&
          !(this.connectorId==='deepseek' && selectedTransport==='deepseek-harness') &&
          !(supportsDirectChat(this.connectorId) && isLightweightTransport(selectedTransport)))throw new Error('provider_metadata_invalid');
      if(directConnection!==undefined && (!isLightweightTransport(selectedTransport) || !/^[a-f0-9]{64}$/.test(directConnection)))throw new Error('provider_metadata_invalid');
      transport=selectedTransport ?? 'codex-cli';
      if(credentialIdentity!==undefined && (this.connectorId!=='deepseek' || !/^[a-f0-9]{64}$/.test(credentialIdentity)))throw new Error('provider_metadata_invalid');
      if(sandbox!==undefined && !['read-only','workspace-write'].includes(sandbox))throw new Error('provider_sandbox_invalid');
      preset=normalizeProviderPreset(this.connectorId,configuration);
    }catch{return result(this.connectorId,'configured','provider_metadata_invalid');}
    if(this.connectorId==='local' && input.directConnection){
      try{if((this.options.localConfiguration || readLocalServerConfiguration)(this.options,preset).identity!==input.directConnection)return result('local','error','runtime_identity_mismatch');}
      catch(error){return result('local','error',Object.hasOwn(messages,error.code)?error.code:'provider_local_configuration_invalid');}
    }
    if(this.connectorId!=='local'){
      try{key=this.credential();}
      catch(error){return result(this.connectorId,'error',null,{error:providerCredentialError(error)});}
      if(!key)return result(this.connectorId,'not-configured','provider_pending_auth');
      if(input?.directConnection && input.directConnection!==directAccountIdentity(key) || input?.credentialIdentity && input.credentialIdentity!==deepSeekCredentialIdentity(key))return result(this.connectorId,'error','runtime_identity_mismatch');
    }
    let registrations=[];
    if(this.connectorId==='local' && !this.options.localConfiguration && this.options.root && this.options.stateRoot){
      try{registrations=localRegistrations(this.options);}
      catch{
        // A broken optional registry must leave the independent primary usable.
        try{if(!findLocalRegistration(this.options,preset.modelId).primary)throw new Error();}
        catch{return result('local','error','provider_local_configuration_invalid');}
      }
    }
    const identity=createHash('sha256').update(JSON.stringify([preset,key,transport,registrations])).digest('hex'),saved=this.cache.get(identity);
    // A failed check is kept only briefly: a transient result must not refuse the
    // next 15 seconds of requests (a Local task failed this way under load, 2026-11-15).
    if(saved && Date.now()-saved.at<(saved.result.status==='ready'?15000:2000))return saved.result;
    if(this.pending.has(identity))return this.pending.get(identity);
    const pending=this.probe(preset,key,transport).then(value=>{
      // Other registered models are choices in the same source's picker. Only
      // the selected model's owned process can establish readiness.
      value={...value,models:[...value.models]};
      for(const {config,enabled} of registrations){
        if(enabled && config.endpoint===preset.baseUrl && config.model.id!==preset.modelId && !value.models.some(row=>row.id===config.model.id)){
          value.models.push({...config.model,inputModalities:['text'],cloud:false,source:'configured-local'});
        }
      }
      this.cache.set(identity,{at:Date.now(),result:value});if(this.cache.size>16)this.cache.delete(this.cache.keys().next().value);return value;
    }).finally(()=>this.pending.delete(identity));
    this.pending.set(identity,pending);return pending;
  }
  async runtime(transport){
    if(isLightweightTransport(transport)){
      if(this.connectorId==='local' || transport===DIRECT_AGENT_TRANSPORT)try{(this.options.probeSandbox || providerSandboxDependency)(this.options.root);}catch{return {version:null,code:'provider_sandbox_unavailable'};}
      return {version:null,code:null};
    }
    if(transport==='deepseek-harness'){
      try{(this.options.probeHarness || deepSeekHarnessInstallation)(this.options);}
      catch{return {version:null,code:'deepseek_harness_unavailable'};}
      try{(this.options.probeSandbox || providerSandboxDependency)(this.options.root);}catch{return {version:DSH_VERSION,code:'provider_sandbox_unavailable'};}
      return {version:DSH_VERSION,code:null};
    }
    const cli=await (this.options.probeCli || probeCompatibleCli)({...this.options,connectorId:this.connectorId});
    if(!cli.available)return {version:cli.version,code:'provider_runtime_unavailable'};
    try{(this.options.probeSandbox || providerSandboxDependency)(this.options.root);}catch{return {version:cli.version,code:'provider_sandbox_unavailable'};}
    return {version:cli.version,code:null};
  }
  async probe(preset,key,transport){
    try{
      const metadata=this.connectorId==='deepseek' ? deepSeekMetadata(key,this.options.fetchImpl) :
        this.connectorId==='openrouter'?this.openrouter(preset,key):this.local(preset);
      const [runtime,data]=await Promise.all([this.runtime(transport),metadata]);
      const model=data.models.find(row=>row.id===preset.modelId);
      const code=data.code || modelFailure(model,preset,transport) ||
        (this.connectorId==='local' && data.offlineVerified && !isLightweightTransport(transport) && localCliCapabilityError(model)) || runtime.code;
      const extra={...data,version:runtime.version};delete extra.code;
      if(code)return result(this.connectorId,['provider_pending_auth','provider_billing_required','provider_rate_limited'].includes(code)?statusFor(code):'configured',code,extra);
      if(this.connectorId==='local' && !data.offlineVerified)return result('local','configured','provider_offline_unverified',extra);
      return result(this.connectorId,'ready',null,{...extra,capabilities:{...capabilities(this.connectorId),tools:transport!==DIRECT_CHAT_TRANSPORT,approvals:transport!==DIRECT_CHAT_TRANSPORT,offline:this.connectorId==='local',attachments:{files:!isLightweightTransport(transport) && transport!=='deepseek-harness' && hostFileAttachmentVerified(this.connectorId,runtime.version),images:false},contextTokens:model.contextTokens,outputTokens:this.connectorId==='deepseek'?Math.min(model.outputTokens,16384):model.outputTokens,...(isLightweightTransport(transport)?directChatLimits(model.contextTokens,model.outputTokens):{}),reasoningControl:model.reasoningControl===true,parallelLimit:1}});
    }catch(error){return result(this.connectorId,statusFor(error.code),Object.hasOwn(messages,error.code)?error.code:'provider_unavailable');}
  }
  async openrouter(preset,key){
    const options={fetchImpl:this.options.fetchImpl,headers:{authorization:'Bearer '+key,...OPENROUTER_HEADERS},timeoutMs:5000};
    const [keyPayload,catalog]=await Promise.all([providerJson(OPENROUTER_BASE_URL+'/key',{...options,maxBytes:128000}),providerJson(OPENROUTER_BASE_URL+'/models',{...options,maxBytes:8*1024*1024})]);
    const account=normalizeOpenRouterAccount(keyPayload),models=normalizeOpenRouterModels(catalog);
    const code=account.managementOnly || account.expiresAt && Date.parse(account.expiresAt)<=Date.now()?'provider_pending_auth':account.remainingUsd===0?'provider_billing_required':null;
    return {account,models,shortlist:openRouterShortlist(models),code};
  }
  async local(preset){
    const endpoint=preset.baseUrl?normalizeLocalProviderUrl(preset.baseUrl):null;
    // Discovery reports every candidate and never silently selects another server.
    if(!endpoint)return {models:[],endpoint:null,discovery:await this.discover(),code:'provider_model_unavailable'};
    let config;try{config=(this.options.localConfiguration || readLocalServerConfiguration)(this.options,preset);}catch(error){if(error.code!=='provider_offline_unverified')throw error;}
    if(config){
      if(this.localProbe?.identity===config.identity && this.localProbe.until===Infinity)return this.localProbe.promise;
      let active;
      try{active=await (this.options.inspectLocalServer || inspectOwnedLocalServer)(this.options,config);}
      catch(error){
        // A task's own server is still loading its model: the runtime is in use, not broken.
        if(error.code==='provider_local_starting')return {models:[{...config.model,source:'owned-local',cloud:false,inputModalities:['text']}],endpoint,account:null,offlineVerified:true,busy:true};
        throw error;
      }
      if(active)return {models:[active],endpoint,account:null,offlineVerified:true};
      // Both harnesses probe the same owned model. Coalesce concurrent previews
      // and reuse their verified metadata without launching a second server.
      if(this.localProbe?.identity===config.identity && Date.now()<this.localProbe.until)return this.localProbe.promise;
      const probe={identity:config.identity,until:Infinity};
      probe.promise=(async()=>{
        const server=await (this.options.startLocalServer || startOwnedLocalServer)({...this.options,metadataProbe:true,transport:DIRECT_CHAT_TRANSPORT,timeoutMs:LOCAL_SERVER_PROBE_TIMEOUT_MS},config);
        const result=await server.close();if(!result.processTreeExited)throw Object.assign(new Error('Local process needs review.'),{code:'provider_local_process_unverified'});
        return {models:[server.model],endpoint,account:null,offlineVerified:true};
      })();
      this.localProbe=probe;
      try{const data=await probe.promise;probe.until=Date.now()+15000;return data;}
      catch(error){probe.until=0;throw error;}
    }
    const options={fetchImpl:this.options.fetchImpl,timeoutMs:5000},origin=new URL(endpoint).origin;
    let models=normalizeLocalModels(await providerJson(endpoint+'/models',options));
    // Native read-only metadata distinguishes tool support without inference.
    // No key, cookie or ambient Authorization header is ever sent to localhost.
    try{
      const payload=await providerJson(origin+'/api/v1/models',options);models=lmStudioModelMetadata(models,payload);
    }catch{/* An OpenAI-compatible server need not implement LM Studio metadata. */}
    const selected=models.find(row=>row.id===preset.modelId);
    if(selected && selected.source==='openai-compatible')try{
      const payload=await providerJson(origin+'/api/show',{...options,method:'POST',jsonBody:{model:selected.id}});
      models=models.map(row=>row.id===selected.id?ollamaModelMetadata(row,payload):row);
    }catch{/* Unknown capabilities remain unverified; no inference probe. */}
    return {models,endpoint,account:null};
  }
  async discover(){return Promise.all(LOCAL_DISCOVERY_ENDPOINTS.map(async endpoint=>{
    try{return {endpoint,status:'reachable',models:normalizeLocalModels(await providerJson(endpoint+'/models',{fetchImpl:this.options.fetchImpl,timeoutMs:1500}))};}
    catch{return {endpoint,status:'unavailable',models:[]};}
  }));}
  async require(preset){
    const snapshot=await this.snapshot(preset);
    if(snapshot.error?.code==='provider_local_busy')throw new ProviderTaskError('provider_slots_full',snapshot.error.message,429);
    if(snapshot.status!=='ready')throw new ProviderTaskError(snapshot.error?.code || 'provider_unavailable',snapshot.error?.message,snapshot.status==='rate-limited'?429:snapshot.status==='billing-required'?402:503);
    return snapshot;
  }
}
