import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {chmodSync,closeSync,constants,createWriteStream,existsSync,fstatSync,lstatSync,mkdtempSync,openSync,readSync,realpathSync,renameSync,rmSync} from 'node:fs';
import path from 'node:path';
import {Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {resolvePrithaStatePathFrom} from '../lib/paths.mjs';
import {privateStateDirectory,privateStateFile} from '../lib/private-state-path.mjs';

// Published sha256 in the official unified macOS ARM64 feed, checked 2026-12-22.
export const GROK_VERSION='2.0.25';
const artifact='https://storage.googleapis.com/grok-build-public-artifacts/cli/unified/agent-host-2.0.25-macos-aarch64';
const sha256='56a61d1d2a0636ef581fa187f9e1eaf13d707576035c8bfb06453c6737428ad6';
const size=328801296;
const verified=new Map();
const installPath=instance=>resolvePrithaStatePathFrom(instance,'private','provider-runtimes','cursor-grok',GROK_VERSION);
export const grokError=code=>Object.assign(new Error('Grok Build could not verify the Task Chat connection.'),{code});

function verify(file){
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
    const stat=fstatSync(fd,{bigint:true});
    if(!stat.isFile() || stat.nlink!==1n || Number(stat.uid)!==process.getuid() || Number(stat.size)!==size || (stat.mode&0o022n)!==0n)
      throw grokError('cursor_cli_unavailable');
    const stamp=[stat.dev,stat.ino,stat.ctimeNs].join(':');
    if(verified.get(file)===stamp)return;
    const hash=createHash('sha256'),buffer=Buffer.alloc(1024*1024);
    let bytes;
    while((bytes=readSync(fd,buffer))>0)hash.update(buffer.subarray(0,bytes));
    if(hash.digest('hex')!==sha256)throw grokError('cursor_cli_unavailable');
    execFileSync('/usr/bin/codesign',['--verify','--strict','-R=anchor apple generic and certificate leaf[subject.OU] = "5Y6N3AJ54S"',file],{stdio:'ignore',timeout:20000});
    if(lstatSync(file,{bigint:true}).ino!==stat.ino)throw grokError('cursor_cli_unavailable');
    if(verified.size>=8)verified.clear();
    verified.set(file,stamp);
  }finally{closeSync(fd);}
}

export function grokInstallation(instance){
  try{
    const file=privateStateFile(instance.stateRoot,path.join(installPath(instance),'grok'),{createDirectory:false});
    verify(file);
    return {command:realpathSync(file),version:GROK_VERSION};
  }catch{throw grokError('cursor_cli_unavailable');}
}

export async function installGrok(instance){
  if(process.platform!=='darwin' || process.arch!=='arm64')throw grokError('cursor_platform_unavailable');
  const dest=installPath(instance);
  if(existsSync(dest))return grokInstallation(instance);
  const parent=privateStateDirectory(instance.stateRoot,path.dirname(dest));
  const stage=mkdtempSync(path.join(parent,'.install-')),file=path.join(stage,'grok');
  try{
    const response=await fetch(artifact,{redirect:'error',signal:AbortSignal.timeout(240000)});
    if(!response.ok || !response.body)throw grokError('cursor_install_failed');
    let bytes=0;
    await pipeline(response.body,new Transform({transform(chunk,_,next){
      bytes+=chunk.length;
      if(bytes>size)return next(grokError('cursor_install_failed'));
      next(null,chunk);
    }}),createWriteStream(file,{flags:'wx',mode:0o500}));
    chmodSync(file,0o500);
    verify(file);
    try{renameSync(stage,dest);}catch(error){if(!['EEXIST','ENOTEMPTY'].includes(error.code))throw error;}
    return grokInstallation(instance);
  }finally{rmSync(stage,{recursive:true,force:true});}
}

export function grokAccountHome(instance,create=false){
  return privateStateDirectory(instance.stateRoot,resolvePrithaStatePathFrom(instance,'private','cursor-grok','account-home'),{create});
}
