import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';
import {openAcpClient} from '../lib/acp/client.mjs';
import {privateStateDirectory} from '../lib/private-state-path.mjs';
import {resolvePrithaStatePathFrom} from '../lib/paths.mjs';
import {listenNativeProviderTunnel} from '../claude/native-tunnel.mjs';
import {grokAccountCommand} from './account-command.mjs';
import {GROK_VERSION,grokError,grokInstallation} from './installation.mjs';
import {grokCatalogue,grokProfile,verifyGrokAgent} from './profile.mjs';

export async function probeGrok(instance,profile,onAgent){
  const parent=privateStateDirectory(instance.stateRoot,resolvePrithaStatePathFrom(instance,'private','cursor-grok','probes'));
  const dir=mkdtempSync(path.join(parent,'run-')),cwd=path.join(dir,'empty');
  let client,tunnel,catalogue,exited=true;
  try{
    mkdirSync(cwd,{mode:0o700});
    tunnel=await listenNativeProviderTunnel('cursor');
    client=await openAcpClient({root:instance.root,stateRoot:path.join(dir,'state'),cwd,profile,nativeTunnelPort:tunnel.port,
      chatId:'catalogue',segmentId:'grok-build',inspectAgent:init=>{verifyGrokAgent(init);onAgent?.();},
      inspectOptions:opts=>{
        if(profile.accountId==='diagnostic')throw grokError('cursor_account_unconfirmed');
        catalogue=grokCatalogue(opts);
      }});
    if(!catalogue)throw grokError('acp_model_unconfirmed');
    return catalogue;
  }catch(error){exited=error.processTreeExited!==false;throw error;}
  finally{
    try{await client?.close();}catch(error){exited=false;throw error;}
    finally{await tunnel?.close();if(exited)rmSync(dir,{recursive:true,force:true});}
  }
}

const reasons={
  cursor_cli_unavailable:'Install the pinned Grok Build CLI for this Pritha instance.',
  provider_pending_auth:'Sign in to Grok Build for this Pritha instance.',
  cursor_account_unconfirmed:'Grok Build could not confirm the native account.',
  cursor_account_storage_unconfirmed:'Grok Build signed in, but its private native session store could not be verified.',
  cursor_acp_incompatible:'The installed Grok Build agent did not confirm the required ACP capabilities.',
  runtime_identity_mismatch:'The bound Grok Build account or billing plan changed.',
  provider_model_unavailable:'Choose a model advertised by the connected Grok Build account.',
  acp_model_unconfirmed:'Grok Build has not confirmed the session model.',
  provider_effort_unavailable:'Grok Build uses the selected model’s default reasoning level.',
  provider_unavailable:'Grok Build could not start a verified session.'
};
const capabilities=ready=>({steer:false,interrupt:ready,approvals:ready,tools:ready,attachments:{files:false,images:false},usage:'unavailable',
  resume:ready,sandbox:'host-enforced',offline:false,parallelLimit:1});

export class CursorProviderService{
  constructor(instance,deps={}){this.instance=instance;this.deps=deps;this.pending=new Map();}
  installation(){return (this.deps.installation??grokInstallation)(this.instance);}
  account(install){return (this.deps.account??grokAccountCommand)(this.instance,install);}
  profile(install,identity,model){return (this.deps.profile??grokProfile)(this.instance,install,identity,model);}
  async assertAccount(expected,install=this.installation()){
    const account=await this.account(install);
    if(!account.signedIn)throw grokError('provider_pending_auth');
    if(!/^[a-f0-9]{64}$/.test(account.identity??''))throw grokError('cursor_account_unconfirmed');
    if(expected!==undefined && expected!==account.identity)throw grokError('runtime_identity_mismatch');
    return account;
  }
  async catalogue(install,identity){
    if(this.cache?.identity===identity && this.cache.until>Date.now())return this.cache.data;
    if(this.pending.has(identity))return this.pending.get(identity);
    const query=(this.deps.probe??probeGrok)(this.instance,this.profile(install,identity)).then(data=>{
      this.cache={identity,data,until:Date.now()+15000};return data;
    }).finally(()=>this.pending.delete(identity));
    this.pending.set(identity,query);return query;
  }
  async check(preset={}){
    if(preset.transport!==undefined && preset.transport!=='grok-build')throw grokError('runtime_identity_mismatch');
    if(preset.reasoningEffort && preset.reasoningEffort!=='default' || preset.thinkingBudget!=null)throw grokError('provider_effort_unavailable');
    const install=this.installation(),account=await this.assertAccount(preset.credentialIdentity,install);
    const data=await this.catalogue(install,account.identity);
    await this.assertAccount(account.identity,install);
    const model=data.models.find(m=>m.id===(preset.modelId || data.selected));
    return {account,data,model};
  }
  async pinConfiguration(preset){
    const {account,model}=await this.check(preset);
    if(!model)throw grokError('provider_model_unavailable');
    return {...preset,modelId:model.id,transport:'grok-build',credentialIdentity:account.identity};
  }
  async snapshot(preset={}){
    const base={connectorId:'cursor',checkedAt:new Date().toISOString(),models:[],model:null,billing:{source:'native-account',tier:null},
      capabilities:capabilities(false),error:null};
    try{
      const {account,data,model}=await this.check(preset);
      return {...base,status:model?'ready':'configured',version:GROK_VERSION,models:data.models,model:model??null,
        billing:{source:'native-account',tier:account.tier},capabilities:capabilities(Boolean(model)),
        error:model?null:{code:'provider_model_unavailable',message:reasons.provider_model_unavailable}};
    }catch(error){
      const code=Object.hasOwn(reasons,error.code)?error.code:'provider_unavailable';
      return {...base,status:code==='cursor_cli_unavailable'?'not-configured':code==='provider_pending_auth'?'pending-auth':'configured',
        version:code==='cursor_cli_unavailable'?null:GROK_VERSION,error:{code,message:reasons[code]}};
    }
  }
  async require(preset){
    const view=await this.snapshot(preset);
    if(view.status!=='ready')throw Object.assign(grokError(view.error.code),{status:409});
    return view;
  }
}
