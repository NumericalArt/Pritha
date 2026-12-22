import {existsSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {privateStateFile} from '../lib/private-state-path.mjs';
import {linuxPaths,guestFailure} from './linux-installation.mjs';

export function saveMetadata(p,name,data) {
  const target=privateStateFile(p.root,path.join(p.root,name));
  const tmp=privateStateFile(p.root,target+'.'+randomUUID());
  writeFileSync(tmp,JSON.stringify(data),{flag:'wx',mode:0o600});renameSync(tmp,target);
}
export function linuxInstallation(instance) {
  let p;
  try {p=linuxPaths(instance);}catch(error){if(error.code==='google_linux_unavailable')return null;throw error;}
  const receipt=privateStateFile(p.root,path.join(p.root,'installed.json'));
  if(!existsSync(receipt))return null;
  const data=JSON.parse(readFileSync(receipt,'utf8'));
  if(data.version!=='1.6.2' || data.privateLoopback!==true || data.externalRoute!==false || data.nonRoot!==true)throw guestFailure('google_linux_unavailable');
  return {version:'1.6.2',executor:'linux',command:p.cli,paths:p};
}
export function linuxAccount(install){
  const filename=privateStateFile(install.paths.root,path.join(install.paths.root,'account.json'));
  if(!existsSync(filename))return {signedIn:false,identity:null};
  const data=JSON.parse(readFileSync(filename,'utf8'));
  if(typeof data.signedIn!=='boolean' || data.identity!==null && !/^[a-f0-9]{64}$/.test(data.identity))throw guestFailure('google_account_unconfirmed');
  return {signedIn:data.signedIn,identity:data.identity};
}
