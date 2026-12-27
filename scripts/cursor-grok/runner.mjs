import {startAcpTaskRun} from '../lib/acp/task-runner.mjs';
import {listenNativeProviderTunnel} from '../claude/native-tunnel.mjs';
import {verifyGrokAgent} from './profile.mjs';
import {grokError} from './installation.mjs';

export async function startCursorRun(options,service){
  const {credentialIdentity,model,transport}=options;
  let profile;
  try{
    if(transport!=='grok-build' || !model || !/^[a-f0-9]{64}$/.test(credentialIdentity??''))throw grokError('runtime_identity_mismatch');
    await service.assertAccount(credentialIdentity);
    profile=service.profile(service.installation(),credentialIdentity,model);
  }catch(error){error.promptNotSent=true;throw error;}
  return startAcpTaskRun(options,{connectorId:'cursor',segmentId:'grok-build',profile,streamText:true,connect:async({signal,tools})=>{
    const tunnel=await listenNativeProviderTunnel('cursor',{signal});
    return {profile:{...profile,args:[...profile.args,...tools]},clientOptions:{nativeTunnelPort:tunnel.port,inspectAgent:verifyGrokAgent},close:tunnel.close,
      beforePrompt:async check=>{await service.assertAccount(credentialIdentity);await check();}};
  }});
}
