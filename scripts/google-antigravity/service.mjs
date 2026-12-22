import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { AGY_VERSION,googleAccountHome,googleInstallation,googleLoginEnvironment } from './installation.mjs';
import { inspectGoogleAccount } from './account.mjs';
import { googleError,googleModels,googleProfile,verifyGoogleAgent } from './profile.mjs';
import { openAcpClient } from '../lib/acp/client.mjs';
import { privateStateDirectory } from '../lib/private-state-path.mjs';
import { resolvePrithaStatePathFrom } from '../lib/paths.mjs';
import { listenNativeProviderTunnel } from '../claude/native-tunnel.mjs';
import { linuxInstallation,linuxAccount } from './linux-state.mjs';
import { linuxProfile } from './linux-profile.mjs';
import { acquireGuest } from './linux-control.mjs';

export async function probeGoogleAcp(instance,profile,{inspectAgent=verifyGoogleAgent}={}) {
  const parent=privateStateDirectory(instance.stateRoot,resolvePrithaStatePathFrom(instance,'private','google-antigravity','probes'));
  const temp=mkdtempSync(path.join(parent,'run-')),cwd=path.join(temp,'empty');
  let client,tunnel,guest,catalogue,exited=true;
  try {
    mkdirSync(cwd,{mode:0o700});
    tunnel=await listenNativeProviderTunnel('google');
    if(profile.isolation==='google-linux')guest=await acquireGuest(profile.paths);
    client=await openAcpClient({root:instance.root,stateRoot:path.join(temp,'state'),cwd,profile,nativeTunnelPort:tunnel.port,guestExecutor:guest,
      chatId:'catalogue',segmentId:'antigravity-cli',setupTimeoutMs:profile.isolation==='google-linux'?150000:12000,inspectAgent,inspectOptions:opts=>{catalogue=googleModels(opts);}});
    if(!catalogue)throw googleError('acp_model_unconfirmed');
    return catalogue;
  } catch(error){exited=error.processTreeExited!==false;throw error;}
  finally{
    try{await client?.close();}catch(error){exited=false;throw error;}
    finally{await tunnel?.close();await guest?.close();if(exited)rmSync(temp,{recursive:true,force:true});}
  }
}

const reasons={
  provider_pending_auth:'Complete native Google sign-in in this executor to connect Task Chat.',
  google_account_unconfirmed:'Antigravity has not confirmed the identity of the signed-in account.',
  google_cli_unavailable:'Install the pinned Antigravity CLI for this Pritha instance.',
  google_linux_busy:'The Linux executor is in use. Finish the current sign-in or turn and refresh its status.',
  google_linux_boot_failed:'The task-owned Linux executor could not start.',
  google_linux_recovery_required:'The private Linux guest needs recovery before another turn.',
  google_linux_shutdown_unconfirmed:'Shutdown of the private Linux guest could not be verified.',
  google_acp_incompatible:'The installed Google agent did not confirm the required ACP capabilities.',
  google_acp_ipc_unavailable:'Antigravity needs a private local listener. This executor cannot provide it with the current network isolation.',
  acp_model_unconfirmed:'Antigravity did not confirm its available models.',
  provider_model_unavailable:'Choose a model returned by the connected Google account.',
  runtime_identity_mismatch:'The Google account for this session changed. Restore its original connection or switch sessions.',
  provider_effort_unavailable:'This transport currently uses the reasoning level associated with the selected model.',
  provider_unavailable:'Google Antigravity could not start a verified session.'
};
const caps=ready=>({steer:false,interrupt:ready,approvals:ready,tools:ready,attachments:{files:false,images:false},usage:'unavailable',
  resume:ready,sandbox:'host-enforced',offline:false,parallelLimit:1});

export class GoogleProviderService {
  constructor(instance,dependencies={}){this.instance=instance;this.deps=dependencies;this.cache=null;this.pending=new Map();}
  installation(){return this.deps.installation?.() || linuxInstallation(this.instance) || googleInstallation(this.instance);}
  async account(install){
    if(this.deps.account)return this.deps.account();
    if(install.executor==='linux')return linuxAccount(install);
    const home=googleAccountHome(this.instance);
    return home?inspectGoogleAccount(install.command,home,googleLoginEnvironment(home)):{signedIn:false,identity:null};
  }
  async assertAccount(expected){
    const current=await this.account(this.installation());
    if(!current.signedIn)throw googleError('provider_pending_auth');
    if(!current.identity)throw googleError('google_account_unconfirmed');
    if(current.identity!==expected)throw googleError('runtime_identity_mismatch');
  }
  profile(install,identity,options){return (this.deps.profile || (install.executor==='linux'?linuxProfile:googleProfile))(install,identity,options);}
  async catalogue(install,account){
    const key=account.identity,now=Date.now();
    if(this.cache?.key===key && this.cache.until>now)return this.cache.data;
    if(this.pending.has(key))return this.pending.get(key);
    const discovery=this.profile(install,key);
    const pending=probeGoogleAcp(this.instance,discovery).then(data=>{
      this.cache={key,until:Date.now()+(install.executor==='linux'?60000:15000),data};return data;
    }).finally(()=>this.pending.delete(key));
    this.pending.set(key,pending);return pending;
  }
  async check(preset={},install=this.installation()){
    const account=await this.account(install);
    if(!account.signedIn)throw googleError('provider_pending_auth');
    if(preset.credentialIdentity && account.identity!==preset.credentialIdentity)throw googleError('runtime_identity_mismatch');
    if(!account.identity)throw googleError('google_account_unconfirmed');
    if(preset.transport!==undefined && preset.transport!=='antigravity-cli')throw googleError('runtime_identity_mismatch');
    if(preset.reasoningEffort && preset.reasoningEffort!=='default' || preset.thinkingBudget!=null)throw googleError('provider_effort_unavailable');
    const data=await this.catalogue(install,account);
    await this.assertAccount(account.identity);
    const model=data.models.find(m=>m.id===(preset.modelId || data.selected));
    return {data,model,identity:account.identity,version:install.version};
  }
  async pinConfiguration(preset){
    const {model,identity}=await this.check(preset);
    if(!model)throw googleError('provider_model_unavailable');
    return {...preset,modelId:model.id,transport:'antigravity-cli',credentialIdentity:identity};
  }
  async snapshot(preset){
    const base={connectorId:'google',checkedAt:new Date().toISOString(),models:[],model:null,capabilities:caps(false),error:null};
    try {
      const install=this.installation();
      base.executor=install.executor==='linux'?'linux':'macos';
      const {data,model,version}=await this.check(preset,install);
      return {...base,status:model?'ready':'configured',version,models:data.models,model:model || null,capabilities:caps(Boolean(model)),
        error:model?null:{code:'provider_model_unavailable',message:reasons.provider_model_unavailable}};
    }catch(error){
      const code=Object.hasOwn(reasons,error.code)?error.code:'provider_unavailable';
      return {...base,status:code==='provider_pending_auth'?'pending-auth':code==='google_cli_unavailable'?'not-configured':'configured',
        version:code==='google_cli_unavailable'?null:AGY_VERSION,error:{code,message:reasons[code]}};
    }
  }
  async require(preset){
    const view=await this.snapshot(preset);
    if(view.status!=='ready')throw Object.assign(googleError(view.error?.code || 'provider_model_unavailable'),{status:409});
    return view;
  }
}
