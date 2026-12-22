import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {createWriteStream, existsSync, lstatSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import {Transform} from 'node:stream';
import path from 'node:path';
import {privateStateDirectory} from '../lib/private-state-path.mjs';
import {resolvePrithaStatePathFrom} from '../lib/paths.mjs';

// Release digests published by Lima, Canonical and Google. No remote install scripts.
const limaVersion='2.3.1';
const limaBinary='c0ab2565f52ec47429e1137a80eaae2f7e2746b3a331f2433a4b1be71e955bd9';
const verifiedBinaries=new Map();
const ubuntu='https://cloud-images.ubuntu.com/minimal/releases/noble/release-20261211';
const assets=Object.freeze({
  lima:{name:'lima.tgz',url:'https://github.com/lima-vm/lima/releases/download/v2.3.1/lima-2.3.1-Darwin-arm64.tar.gz',digest:'79d2b6c357cfd1c4a93ead440d7f545c5b5e159d1c2090c4a2b418cfa4198bc1',limit:60_000_000},
  image:{name:'ubuntu.img',url:ubuntu+'/ubuntu-24.04-minimal-cloudimg-arm64.img',digest:'7796da5675bf13d2a9b7308b51b655433c4d405b5740994c75bab60ecb72b200',limit:250_000_000},
  google:{name:'google-linux.tgz',url:'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.2-5702762789470208/linux-arm/cli_linux_arm64.tar.gz',digest:'5c5bdf9015fb5df32726e4e79d87ff19739288135281958f8c79291e2b14421283a454c3933600cc11dc0e4bc905bc62103d09df5b53046604afea968a35d05d',limit:210_000_000},
});
export const guestName='agy';
const guestAdmin='pritha';
export const guestFailure=code=>Object.assign(new Error('The isolated Google executor could not be verified.'),{code});
export function linuxPaths(instance,create=false) {
  const parent=resolvePrithaStatePathFrom(instance,'private','google-linux');
  const root=privateStateDirectory(instance.stateRoot,parent,{create});
  if(!root)throw guestFailure('google_linux_unavailable');
  const install=path.join(root,'lima-'+limaVersion);
  return {root,install,cli:path.join(install,'bin','limactl'),image:path.join(install,assets.image.name),
    google:path.join(install,assets.google.name),home:path.join(root,'vm'),profile:path.join(root,'agy.yaml')};
}
function guestEnvironment(p) {
  return {HOME:p.root,LIMA_HOME:p.home,XDG_CACHE_HOME:path.join(p.root,'cache'),PATH:path.join(p.install,'bin')+':/usr/bin:/bin:/usr/sbin:/sbin',
    LANG:'en_US.UTF-8',LC_ALL:'en_US.UTF-8'};
}
export {guestEnvironment};

export function guestTemplate(p) {
  return JSON.stringify({vmType:'vz',arch:'aarch64',plain:true,cpus:2,memory:'4GiB',disk:'12GiB',mounts:[],
    images:[{location:p.image,arch:'aarch64',digest:'sha256:'+assets.image.digest}],user:{name:guestAdmin,comment:'Pritha guest administrator',home:path.posix.join('/home',guestAdmin),uid:1000},
    ssh:{loadDotSSHPubKeys:false,forwardAgent:false},containerd:{system:false,user:false},hostResolver:{enabled:false},
    portForwards:[{guestPortRange:[1,65535],ignore:true}],provision:[]},null,2)+'\n';
}
export function verifyLimaBinary(file) {
  const stat=lstatSync(file,{bigint:true});
  if(!stat.isFile() || stat.nlink!==1n || stat.uid!==BigInt(process.getuid()) || (stat.mode&0o022n)!==0n)
    throw guestFailure('google_linux_asset_invalid');
  const stamp=[stat.dev,stat.ino,stat.size,stat.ctimeNs].join(':');
  if(verifiedBinaries.get(file)===stamp)return;
  if(createHash('sha256').update(readFileSync(file)).digest('hex')!==limaBinary)throw guestFailure('google_linux_asset_invalid');
  execFileSync('/usr/bin/codesign',['--verify','--strict',file],{stdio:'ignore',timeout:12000});
  if(verifiedBinaries.size>=8)verifiedBinaries.clear();
  verifiedBinaries.set(file,stamp);
}
async function download(asset,directory) {
  const filename=path.join(directory,asset.name);
  const response=await fetch(asset.url,{signal:AbortSignal.timeout(900000)});
  if(!response.ok || !response.body)throw guestFailure('google_linux_download_failed');
  let size=0;
  const digest=createHash(asset.digest.length===128?'sha512':'sha256');
  await pipeline(response.body,new Transform({transform(chunk,_,next){
    size+=chunk.length;
    if(size>asset.limit)return next(guestFailure('google_linux_asset_invalid'));
    digest.update(chunk);next(null,chunk);
  }}),createWriteStream(filename,{flags:'wx',mode:0o400}));
  if(digest.digest('hex')!==asset.digest)throw guestFailure('google_linux_asset_invalid');
}
export async function installLinuxAssets(instance) {
  if(process.platform!=='darwin' || process.arch!=='arm64')throw guestFailure('google_linux_unavailable');
  const p=linuxPaths(instance,true);
  if(!existsSync(p.install)){
    const stage=mkdtempSync(path.join(p.root,'.install-'));
    try{
      const settled=await Promise.allSettled(Object.values(assets).map(asset=>download(asset,stage)));
      for(const row of settled)if(row.status==='rejected')throw row.reason;
      const archive=path.join(stage,assets.lima.name);
      const names=execFileSync('/usr/bin/tar',['-tzf',archive],{encoding:'utf8'}).trim().split('\n');
      if(!names.every(name=>!path.isAbsolute(name) && !name.split('/').includes('..')))throw guestFailure('google_linux_asset_invalid');
      execFileSync('/usr/bin/tar',['-xzf',archive,'-C',stage],{stdio:'ignore'});
      rmSync(archive);
      const binary=path.join(stage,'bin','limactl');
      verifyLimaBinary(binary);
      try{renameSync(stage,p.install);}catch(error){if(!['EEXIST','ENOTEMPTY'].includes(error.code))throw error;}
    }finally{rmSync(stage,{recursive:true,force:true});}
  }
  privateStateDirectory(instance.stateRoot,p.home);
  verifyLimaBinary(p.cli);
  const config=guestTemplate(p);
  if(!existsSync(p.profile))writeFileSync(p.profile,config,{flag:'wx',mode:0o600});
  if(readFileSync(p.profile,'utf8')!==config)throw guestFailure('google_linux_config_changed');
  const version=execFileSync(p.cli,['--version'],{env:guestEnvironment(p),encoding:'utf8',timeout:8000});
  if(!version.includes(limaVersion))throw guestFailure('google_linux_asset_invalid');
  return p;
}
