import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, constants, createWriteStream, existsSync, lstatSync, mkdtempSync, openSync, closeSync, readSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import path from 'node:path';
import { privateStateDirectory, privateStateFile } from '../lib/private-state-path.mjs';
import { resolvePrithaStatePathFrom } from '../lib/paths.mjs';

// Google CLI release manifest for darwin_arm64, 2026-12-22.
export const AGY_VERSION = '1.6.2';
const url = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.2-5702762789470208/darwin-arm/cli_mac_arm64.tar.gz';
const archiveHash = '3acd4381990493ae9380b7870e76602c85d28abe00c6335b3b09be1aaf12dcbeb784ceddea4d2ad3c98f2a4b3c7eefccf0e880c9235a5aeec7b89ab643630ec0';
const binaryHash = '9c31842f91de3cdf2ea6569debb2d22784ba75cefe0d7fc010c1153be94e2acd';
const verified = new Map();
const fail = () => Object.assign(new Error('Install the verified Antigravity CLI for this Pritha instance.'),{code:'google_cli_unavailable'});
const directory = instance => resolvePrithaStatePathFrom(instance,'private','provider-runtimes','google-antigravity',AGY_VERSION);

function verify(file) {
  const stat = lstatSync(file,{bigint:true});
  if (!stat.isFile() || stat.nlink!==1n || Number(stat.uid)!==process.getuid() || (Number(stat.mode)&0o022)!==0) throw fail();
  const stamp = [stat.dev,stat.ino,stat.size,stat.ctimeNs].join(':');
  if (verified.get(file)===stamp) return;
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW),digest=createHash('sha256'),buf=Buffer.alloc(1024*1024);
  try { let n; while ((n=readSync(fd,buf,0,buf.length,null))>0) digest.update(buf.subarray(0,n)); }
  finally { closeSync(fd); }
  if (digest.digest('hex')!==binaryHash) throw fail();
  execFileSync('/usr/bin/codesign',['--verify','--strict','-R=anchor apple generic and certificate leaf[subject.OU] = "EQHXZ8M8AV"',file],{stdio:'ignore',timeout:15000});
  if (verified.size>=8) verified.clear();
  verified.set(file,stamp);
}

export function googleInstallation(instance) {
  try {
    const dir=privateStateDirectory(instance.stateRoot,directory(instance),{create:false});
    if (!dir) throw fail();
    const file=privateStateFile(instance.stateRoot,path.join(dir,'agy'),{createDirectory:false});
    verify(file);return {command:realpathSync(file),version:AGY_VERSION};
  } catch { throw fail(); }
}

export async function installGoogleCli(instance) {
  if (process.platform!=='darwin' || process.arch!=='arm64') throw fail();
  const dest=directory(instance);
  if (existsSync(dest)) return googleInstallation(instance);
  const parent=privateStateDirectory(instance.stateRoot,path.dirname(dest));
  const stage=mkdtempSync(path.join(parent,'.install-'));
  try {
    const archive=path.join(stage,'release.tgz'),bin=path.join(stage,'agy');
    const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(150000)});
    if (!response.ok || !response.body) throw fail();
    const digest=createHash('sha512');let size=0;
    await pipeline(response.body,new Transform({transform(chunk,_,next){
      if ((size+=chunk.length)>200*1024*1024) return next(fail());
      digest.update(chunk);next(null,chunk);
    }}),createWriteStream(archive,{flags:'wx',mode:0o600}));
    if (digest.digest('hex')!==archiveHash) throw fail();
    const fd=openSync(bin,'wx',0o700);
    try { execFileSync('/usr/bin/tar',['-xzOf',archive,'antigravity'],{stdio:['ignore',fd,'ignore'],timeout:60000}); }
    finally { closeSync(fd); }
    chmodSync(bin,0o500);verify(bin);rmSync(archive);
    try { renameSync(stage,dest); } catch(error) { if(!['ENOTEMPTY','EEXIST'].includes(error.code)) throw error; }
    return googleInstallation(instance);
  } finally { rmSync(stage,{recursive:true,force:true}); }
}

export function googleAccountHome(instance,prepare=false) {
  return privateStateDirectory(instance.stateRoot,resolvePrithaStatePathFrom(instance,'private','google-antigravity','account-home'),{create:prepare});
}

export function googleLoginEnvironment(home) {
  return {HOME:home,PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LANG:'en_US.UTF-8',NO_COLOR:'1'};
}
