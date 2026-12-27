import {existsSync,lstatSync,readlinkSync,symlinkSync} from 'node:fs';
import path from 'node:path';
import {privateStateDirectory,privateStateFile} from '../lib/private-state-path.mjs';
import {GROK_VERSION,grokAccountHome,grokError} from './installation.mjs';
import {digest} from '../lib/acp/protocol.mjs';

const validModel=id=>typeof id==='string' && /^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,199}$/.test(id);
const automatic=value=>typeof value==='string' && /^(?:auto|automatic|default|auto-select)$/i.test(value);
export function grokAuthFile(instance){
  const home=grokAccountHome(instance);
  const file=home && privateStateFile(instance.stateRoot,path.join(home,'.grok','auth.json'),{createDirectory:false});
  if(!file || !existsSync(file))throw grokError('cursor_account_storage_unconfirmed');
  const stat=lstatSync(file);
  if(!stat.isFile() || stat.nlink!==1 || stat.uid!==process.getuid() || (stat.mode&0o077)!==0 || stat.size<1 || stat.size>262144)
    throw grokError('cursor_account_unconfirmed');
  return file;
}

export function verifyGrokAgent(init){
  const caps=init.agentCapabilities;
  if(init._meta?.agentVersion!==GROK_VERSION || !init.authMethods?.some(row=>row.id==='grok.com') ||
    caps?.mcpCapabilities?.http!==true || !(caps.sessionCapabilities?.resume || caps.loadSession===true))
    throw grokError('cursor_acp_incompatible');
}

export function grokModelOptions(result,config,expected){
  const native=result.models ?? result._meta?.modelState;
  if(Array.isArray(config) && config.some(row=>row?.category==='model' && row.type==='select')){
    if(native?.currentModelId && config.find(row=>row?.category==='model')?.currentValue!==native.currentModelId)
      throw grokError('acp_model_unconfirmed');
    return config;
  }
  if(!validModel(native?.currentModelId) || !Array.isArray(native.availableModels) || native.availableModels.length>512 ||
      native.availableModels.some(m=>!validModel(m?.modelId)) || expected && native.currentModelId!==expected)
    throw grokError('acp_model_unconfirmed');
  return [{id:'model',type:'select',category:'model',currentValue:native.currentModelId,
    options:native.availableModels.map(m=>({value:m.modelId,name:m.name}))}];
}

export function grokCatalogue(config){
  const matches=Array.isArray(config)?config.filter(o=>o?.category==='model' && o.type==='select'):[];
  if(matches.length!==1 || !Array.isArray(matches[0].options))throw grokError('acp_model_unconfirmed');
  const options=matches[0].options.flatMap(o=>Array.isArray(o?.options)?o.options:[o]);
  if(!options.length || options.length>512 || options.some(o=>!validModel(o?.value)) || new Set(options.map(o=>o.value)).size!==options.length)
    throw grokError('acp_model_unconfirmed');
  const models=options.map(o=>{
    const routed=automatic(o.value) || automatic(o.name);
    const name=typeof o.name==='string' && /^[^\x00-\x1f\x7f]{1,160}$/.test(o.name)?o.name:o.value;
    return {id:o.value,label:routed?'Model chosen by client':name,selection:routed?'automatic':'exact',efforts:['default']};
  });
  const selected=matches[0].currentValue;
  if(!models.some(m=>m.id===selected))throw grokError('acp_model_unconfirmed');
  return {models,selected};
}

// These are notifications from the pinned CLI. Only session/new or resume can
// confirm a binding. A global catalogue update cannot select a session model.
export function grokNotice(method,params){
  switch(method){
    case '_x.ai/settings/update':
    case '_x.ai/announcements/update':
    case '_x.ai/sessions/changed':
      return {};
    case '_x.ai/mcp_initialized':
    case '_x.ai/mcp/tools_changed':
    case '_x.ai/queue/changed':
    case '_x.ai/session/prompt_complete':
      return typeof params.sessionId==='string'?{sessionId:params.sessionId}:null;
    case '_x.ai/session_notification':
      if(typeof params.sessionId!=='string')return null;
      if(params.update?.sessionUpdate==='response_completed')return {sessionId:params.sessionId,responseCompleted:true};
      // The ACP prompt response and host tool receipts establish completion.
      return ['turn_completed','session_summary_generated','interaction_resolved'].includes(params.update?.sessionUpdate)?{sessionId:params.sessionId}:null;
    case '_x.ai/agent_host/session_ended':
      return typeof params.sessionId==='string'?{sessionId:params.sessionId,ended:true}:null;
    case '_x.ai/models/update':
      return {modelId:grokCatalogue(grokModelOptions({models:params})).selected};
    default:
      return null;
  }
}

// Grok joins parts of an opaque tool ID with a newline. Keep a stable key
// across announcements, permission requests and history without storing it raw.
export function grokToolId(value){
  if(typeof value!=='string' || !value.length || value.length>256 || /[\x00-\x09\x0b-\x1f\x7f]/.test(value))return null;
  return value.includes('\n') || value.startsWith('grok-id:')?'grok-id:'+digest(value):value;
}

export function grokProfile(instance,install,accountId,model){
  const diagnostic=accountId==='diagnostic';
  if((!diagnostic && !/^[a-f0-9]{64}$/.test(accountId)) || (model!==undefined && (diagnostic || !validModel(model))))
    throw grokError('cursor_account_unconfirmed');
  const auth=diagnostic?null:grokAuthFile(instance);
  const launcher=path.join(instance.root,'scripts','cursor-grok','launch.mjs');
  const accountReader=path.join(instance.root,'scripts','cursor-grok','account.mjs');
  return {id:'cursor-grok',revision:GROK_VERSION,accountId,isolation:'cursor-grok',command:process.execPath,
    args:[launcher,install.command,accountId,...(model?[model]:[])],readOnlyRoots:[install.command,launcher,accountReader,...(auth?[auth]:[])],
    prepareHome(home){
      if(!auth)return [];
      const dir=privateStateDirectory(home,path.join(home,'.grok')),link=path.join(dir,'auth.json');
      try{symlinkSync(auth,link);}catch(error){if(error.code!=='EEXIST')throw error;}
      if(!lstatSync(link).isSymbolicLink() || readlinkSync(link)!==auth)throw grokError('cursor_account_unconfirmed');
      return [];
    },
    sessionModelOptions:(result,config)=>grokModelOptions(result,config,model),providerNotice:grokNotice,normalizeToolId:grokToolId,
    classifyError(method,error){if(method.startsWith('session/') && error.code===-32000)return 'provider_pending_auth';}
  };
}
