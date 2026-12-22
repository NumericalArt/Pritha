import {AGY_VERSION} from './installation.mjs';
import {googleError} from './profile.mjs';

export function linuxProfile(installation,account,{discovery=false}={}) {
  if(installation.executor!=='linux' || !(discovery && account==='diagnostic' || /^[a-f0-9]{64}$/.test(account)))
    throw googleError('google_account_unconfirmed');
  return {id:'google-antigravity-linux',revision:AGY_VERSION,accountId:account,isolation:'google-linux',paths:installation.paths,command:process.execPath,args:[],
    classifyError(method,error){
      if(['session/new','session/resume','session/load'].includes(method) && error.code===-32000)return 'provider_pending_auth';
    }};
}
