import { startAcpTaskRun } from '../lib/acp/task-runner.mjs';
import { listenNativeProviderTunnel } from '../claude/native-tunnel.mjs';
import { googleError, verifyGoogleAgent } from './profile.mjs';
import { acquireGuest } from './linux-control.mjs';

export async function startGoogleRun(options,service) {
  const identity=options.credentialIdentity;
  if(!/^[a-f0-9]{64}$/.test(identity || '') || !options.model || options.transport!=='antigravity-cli')throw googleError('runtime_identity_mismatch');
  let profile;
  try{await service.assertAccount(identity);profile=service.profile(service.installation(),identity);}
  catch(error){error.promptNotSent=true;throw error;}
  return startAcpTaskRun(options,{connectorId:'google',segmentId:'antigravity-cli',profile,connect:async({signal})=>{
    const tunnel=await listenNativeProviderTunnel('google',{signal});
    let guest;
    try {if(profile.isolation==='google-linux')guest=await acquireGuest(profile.paths,signal);}
    catch(error){await tunnel.close();throw error;}
    return {clientOptions:{nativeTunnelPort:tunnel.port,inspectAgent:verifyGoogleAgent,guestExecutor:guest},close:async()=>{await tunnel.close();await guest?.close();},
      beforePrompt:async check=>{await service.assertAccount(identity);await check();}};
  }});
}
