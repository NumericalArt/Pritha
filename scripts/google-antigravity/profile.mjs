import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { privateStateDirectory, privateStateFile } from '../lib/private-state-path.mjs';
import { AGY_VERSION } from './installation.mjs';

const launch=fileURLToPath(new URL('./launch.mjs',import.meta.url));
const accountReader=fileURLToPath(new URL('./account.mjs',import.meta.url));
export const googleError=code=>Object.assign(new Error('Google Antigravity could not verify this Task Chat connection.'),{code});
const settings=JSON.stringify({permissions:{allow:['mcp(pritha/*)'],deny:['read_file(*)','write_file(*)','command(*)','read_url(*)','execute_url(*)','unsandboxed(*)']}});
function prepareHome(home) {
  const dir=privateStateDirectory(home,path.join(home,'.gemini','antigravity-cli'));
  const file=privateStateFile(home,path.join(dir,'settings.json'));
  if (!existsSync(file))writeFileSync(file,settings,{flag:'wx',mode:0o400});
  if (readFileSync(file,'utf8')!==settings) throw googleError('google_settings_changed');
  return [file];
}

export function googleProfile(installation,accountId,{discovery=false}={}) {
  if(!discovery && !/^[a-f0-9]{64}$/.test(accountId))throw googleError('google_account_unconfirmed');
  return {id:'google-antigravity',revision:AGY_VERSION,accountId,command:process.execPath,
    args:[launch,installation.command,discovery?'catalogue':accountId],isolation:'google-antigravity',
    readOnlyRoots:[installation.command,launch,accountReader],prepareHome,classifyError(method,error){
      if (!['session/new','session/resume','session/load'].includes(method))return;
      if (error.code===-32000)return 'provider_pending_auth';
      if (error.code===-32603 && typeof error.message==='string' &&
          /language server failed to start: listen tcp(?: 127\.0\.0\.1:0: bind: operation not permitted|: lookup localhost: no such host)/i.test(error.message))
        return 'google_acp_ipc_unavailable';
    }};
}

export function verifyGoogleAgent(init) {
  if(init.agentInfo?.name!=='Antigravity ACP Server' || init.agentInfo.version!==AGY_VERSION ||
      !init.agentCapabilities?.mcpCapabilities?.http || !(init.agentCapabilities.sessionCapabilities?.resume || init.agentCapabilities.loadSession) ||
      !init.authMethods?.some(row=>row.id==='oauth-personal')) throw googleError('google_acp_incompatible');
}

const exact=id=>typeof id==='string' && /^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,199}$/.test(id) && !/^(?:auto|default|automatic)$/i.test(id);
export function googleModels(config) {
  const choices=Array.isArray(config)?config.filter(o=>o?.category==='model' && o.type==='select'):[];
  if(choices.length!==1 || !Array.isArray(choices[0].options))throw googleError('acp_model_unconfirmed');
  const group=choices[0],options=group.options.flatMap(o=>Array.isArray(o?.options)?o.options:[o]);
  if(options.length>512)throw googleError('acp_model_unconfirmed');
  const models=options.filter(o=>exact(o?.value)).map(o=>({id:o.value,label:typeof o.name==='string' && /^[^\x00-\x1f\x7f]{1,160}$/.test(o.name)?o.name:o.value,efforts:['default']}));
  if(new Set(models.map(o=>o.id)).size!==models.length || !models.length)throw googleError('acp_model_unconfirmed');
  return {models,selected:models.some(o=>o.id===group.currentValue)?group.currentValue:null};
}
