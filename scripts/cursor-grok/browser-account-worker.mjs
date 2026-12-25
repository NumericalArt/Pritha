import {resolvePrithaRoot,resolvePrithaStateRoot} from '../lib/paths.mjs';
import {grokInstallation} from './installation.mjs';

// Only the parent Settings request receives the verification link over IPC.
const action=process.argv[2];
if (!process.send || !['login','status'].includes(action)) process.exit(1);
const root=resolvePrithaRoot(),instance={root,stateRoot:resolvePrithaStateRoot({root})};
const controller=new AbortController();
const stop=()=>controller.abort();
process.once('disconnect',stop);
process.once('SIGTERM',stop);
function notify(message) {
  if (process.connected) process.send(message,error=>{if(error)stop();});
}
try {
  const install=grokInstallation(instance);
  const {grokAccountCommand}=await import('./account-command.mjs');
  const status=()=>grokAccountCommand(instance,install,{signal:controller.signal});
  let account=await status();
  if (!account.signedIn && action==='login' && !controller.signal.aborted) {
    await grokAccountCommand(instance,install,{login:true,signal:controller.signal,
      onVerificationLink:url=>notify({state:'waiting',url})});
    account=await status();
  }
  if (account.signedIn && account.identity) notify({state:'connected',tier:account.tier});
  else notify({state:!account.signedIn && action==='status'?'idle':'failed'});
} catch (error) {
  notify({state:error.code==='cursor_login_busy'?'busy':error.code==='cursor_cli_unavailable'?'uninstalled':'failed'});
} finally { if(process.connected)process.disconnect(); }
