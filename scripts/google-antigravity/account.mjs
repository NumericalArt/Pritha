import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec=promisify(execFile);

// The CLI owns its OAuth credentials. Only the identity reported by the signed
// client may enter a binding. A successful boolean status alone cannot pin it.
export function accountIdentity(text) {
  const reported=/^\s*(?:signed in as|logged in as|account:)\s+([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\s*$/gim;
  const identities=new Set(Array.from(text.matchAll(reported),match=>match[1].toLowerCase()));
  if(identities.size!==1)return null;
  return createHash('sha256').update('google-antigravity\0'+[...identities][0]).digest('hex');
}
export async function inspectGoogleAccount(command,home,env) {
  try {
    const {stdout,stderr}=await exec(command,['login','--status'],{cwd:home,env,timeout:6000,maxBuffer:16384});
    const id=accountIdentity(stdout+'\n'+stderr);
    return {signedIn:true,identity:id};
  } catch(error) {
    if(error.code===1 && /not signed in/i.test(String(error.stderr)+String(error.stdout)))return {signedIn:false,identity:null};
    throw Object.assign(new Error('Google sign-in status could not be verified.'),{code:'google_account_unconfirmed'});
  }
}
