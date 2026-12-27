import {saveMetadata,linuxInstallation} from './linux-state.mjs';
import {fileURLToPath} from 'node:url';
import {loadPrithaRuntimeEnv} from '../lib/env.mjs';
import {listenGoogleAccountTunnel,listenNativeProviderTunnel} from '../claude/native-tunnel.mjs';
import {withGuest,installGuestPrograms,installGuestHelpers} from './linux-control.mjs';
import {guestMetadata,runGuestCommand,verifyLinuxIsolation} from './linux-transport.mjs';
import {linuxPaths,installLinuxAssets,guestFailure} from './linux-installation.mjs';

if(process.argv[1]===fileURLToPath(import.meta.url)){
  const [action,...rest]=process.argv.slice(2);
  const instance=loadPrithaRuntimeEnv({target:{...process.env},pathOnly:true});
  const controller=new AbortController();
  for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>controller.abort());
  let tunnel;
  try{
    if(rest.length || !['install','verify','status','login','probe'].includes(action))throw guestFailure('Choose install, verify, status, login or probe.');
    const p=action==='install'?await installLinuxAssets(instance):linuxPaths(instance);
    if(action==='probe'){
      const {probeGoogleAcp}=await import('./service.mjs');
      const {linuxProfile}=await import('./linux-profile.mjs');
      const {verifyGoogleAgent}=await import('./profile.mjs');
      const install=linuxInstallation(instance);
      if(!install)throw guestFailure('google_linux_unavailable');
      const catalog=await probeGoogleAcp(instance,linuxProfile(install,'diagnostic',{discovery:true}),{inspectAgent:init=>{
        verifyGoogleAgent(init);console.log('Verified the installed Google ACP agent inside the Linux guest.');}});
      console.log(JSON.stringify({models:catalog.models.map(model=>model.id),selected:catalog.selected}));
    }else{
      const options={signal:controller.signal};
      tunnel=action==='login' || action==='status'
        ? await listenGoogleAccountTunnel(options)
        : await listenNativeProviderTunnel('google',options);
      const result=await withGuest(p,async()=>{
        if(action==='install')await installGuestPrograms(p);
        else await installGuestHelpers(p);
        if(['verify','install'].includes(action))return verifyLinuxIsolation(p,tunnel.port);
        if(action==='login')await runGuestCommand(p,{mode:'login',proxy:tunnel.port,stdio:'inherit',signal:controller.signal});
        return guestMetadata(p,'status',tunnel.port);
      },{create:action==='install',signal:controller.signal});
      if(action==='install' || action==='verify'){
        if(result.nonRoot!==true || result.privateLoopback!==true || result.externalRoute!==false || result.workspaceEmpty!==true ||
           result.version!=='1.6.2' || result.hostMcp!==true || result.egressAllowlist!==true)
          throw guestFailure('google_linux_isolation_unavailable');
        saveMetadata(p,'installed.json',result);
        console.log('Verified Antigravity 1.6.2 on Linux: private loopback, non-root, empty workspace, authenticated host MCP and restricted egress. Guest stopped.');
      }else{
        saveMetadata(p,'account.json',result);
        console.log(result.signedIn?(result.identity?'Google account verified inside the Linux guest.':'Signed in; the exact Google identity is unconfirmed.'):'Google sign-in is required inside the Linux guest.');
        process.exitCode=result.signedIn && result.identity?0:1;
      }
    }
  }catch(error){console.error(typeof error.code==='string' && /^[a-z0-9_]+$/.test(error.code)?error.code:'google_linux_setup_failed');process.exitCode=1;}
  finally{await tunnel?.close();}
}
