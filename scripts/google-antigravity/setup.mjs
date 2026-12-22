import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { loadPrithaRuntimeEnv } from '../lib/env.mjs';
import { googleInstallation, googleAccountHome, googleLoginEnvironment, installGoogleCli } from './installation.mjs';
import { probeGoogleAcp } from './service.mjs';
import { googleProfile, verifyGoogleAgent } from './profile.mjs';

try {
  const instance=loadPrithaRuntimeEnv({target:{...process.env},pathOnly:true});
  const [action,...rest]=process.argv.slice(2);
  if (rest.length || !['install','status','login','probe'].includes(action)) throw new Error('Use install, status, login, or probe.');
  const install=action==='install'?await installGoogleCli(instance):googleInstallation(instance);
  if(action==='install') console.log('Verified Google Antigravity CLI '+install.version+'.');
  else if(action==='probe'){
    const catalogue=await probeGoogleAcp(instance,googleProfile(install,'catalogue',{discovery:true}),{inspectAgent:init=>{
      verifyGoogleAgent(init);console.log('Verified Antigravity ACP v1, native session restoration, Google OAuth and HTTP MCP.');
    }});
    console.log(JSON.stringify({models:catalogue.models.map(m=>m.id),selected:catalogue.selected}));
  } else {
    const home=googleAccountHome(instance,action==='login');
    if(!home) throw new Error('The Google account has not been connected in this instance.');
    const cli=spawn(install.command,['login',...(action==='status'?['--status']:[])],{cwd:home,env:googleLoginEnvironment(home),
      stdio:action==='login'?'inherit':'ignore'});
    const [code]=await once(cli,'close');
    if(action==='status') console.log(code===0?'Google is signed in.':'Google sign-in is required.');
    process.exitCode=code ?? 1;
  }
} catch(error){console.error(error.code || error.message);process.exitCode=1;}
