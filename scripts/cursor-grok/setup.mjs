import {loadPrithaRuntimeEnv} from '../lib/env.mjs';
import {grokAccountCommand} from './account-command.mjs';
import {grokInstallation,installGrok,grokError} from './installation.mjs';
import {grokProfile} from './profile.mjs';
import {probeGrok} from './service.mjs';

const controller=new AbortController();
for(const name of ['SIGINT','SIGTERM'])process.once(name,()=>controller.abort());
try{
  const [action,...rest]=process.argv.slice(2);
  if(rest.length || !['install','login','status','probe'].includes(action))throw grokError('cursor_setup_action_invalid');
  const instance=loadPrithaRuntimeEnv({target:{...process.env},pathOnly:true});
  const install=action==='install'?await installGrok(instance):grokInstallation(instance);
  if(action==='install')console.log('Verified Grok Build '+install.version+' for this Pritha instance.');
  else{
    if(action==='login')await grokAccountCommand(instance,install,{login:true,signal:controller.signal});
    const account=await grokAccountCommand(instance,install,{signal:controller.signal});
    if(account.signedIn && !account.identity)throw grokError('cursor_account_unconfirmed');
    if(action==='probe'){
      const result=await probeGrok(instance,grokProfile(instance,install,account.identity??'diagnostic'),()=>console.log('Grok Build reports ACP v1, native sign-in, session restoration and HTTP MCP support.'));
      console.log(JSON.stringify({models:result.models.map(m=>m.id),selected:result.selected}));
    }else{
      if(!account.signedIn)throw grokError('provider_pending_auth');
      console.log(account.tier?'Verified the Grok Build account. The subscription tier is '+account.tier+'.':'Verified the Grok Build account. Grok Build did not report a billing plan.');
    }
  }
}catch(error){console.error(/^[a-z][a-z_]{1,79}$/.test(error.code??'')?error.code:'cursor_setup_failed');process.exitCode=1;}
