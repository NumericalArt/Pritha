import {spawn,execFile} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {createReadStream,existsSync,readFileSync} from 'node:fs';
import {once} from 'node:events';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {pipeline} from 'node:stream/promises';
import {guestEnvironment,guestFailure,guestName,guestTemplate,verifyLimaBinary} from './linux-installation.mjs';
import {spawnSupervisedCli} from '../neuraldeep/process-supervisor.mjs';

const execute=promisify(execFile);
const cwd='/';
const asGuest=(p,args,options={})=>execute(p.cli,args,{cwd,env:guestEnvironment(p),timeout:20000,maxBuffer:64000,...options});
const hostAlias='lima-'+guestName;
export function sshArgs(p,args) {
  return ['-F',path.join(p.home,guestName,'ssh.config'),'-o','BatchMode=yes','-o','ForwardAgent=no',
    '-o','HostKeyAlias=pritha-google-worker','-o','StrictHostKeyChecking=accept-new','-o','UpdateHostKeys=no',
    '-o','UserKnownHostsFile='+path.join(p.root,'known_hosts'),'-o','GlobalKnownHostsFile=/dev/null',
    '-o','ControlMaster=no','-o','ControlPath=none','-o','ExitOnForwardFailure=yes','-o','ConnectTimeout=3',...args];
}
export function guestSsh(p,args,{stdio='pipe',signal}={}) {
  return spawn('/usr/bin/ssh',sshArgs(p,args),{env:guestEnvironment(p),cwd,stdio,signal});
}
async function inspect(p) {
  const {stdout}=await asGuest(p,['list','--json',guestName]);
  return stdout.trim()?JSON.parse(stdout):null;
}
export function assertGuestConfig(row,p) {
  const c=row?.config,expected=JSON.parse(guestTemplate(p));
  if(row?.name!==guestName || c?.vmType!=='vz' || c.os!=='Linux' || c.arch!=='aarch64' || c.plain!==true ||
     c.mounts?.length || c.copyToHost?.length || c.provision?.length || c.additionalDisks?.length || c.blockDevices?.length ||
     c.rosetta?.enabled || c.nestedVirtualization || c.ssh?.forwardAgent!==false || c.ssh?.loadDotSSHPubKeys!==false ||
     c.containerd?.system!==false || c.containerd?.user!==false || c.images?.length!==1 ||
     c.images[0].digest!==expected.images[0].digest || c.images[0].location!==p.image)
    throw guestFailure('google_linux_config_changed');
}
export async function provisionGuest(p) {
  const created=path.join(p.home,guestName,'lima.yaml');
  if(!existsSync(created))await asGuest(p,['create','--tty=false','--name='+guestName,p.profile],{timeout:240000});
}
// The SQLite writer lock is held for the complete boot, command and shutdown.
// A later owner can recover a leftover VM from this instance's private Lima home.
export async function withGuest(p,operation,{create=false,signal}={}) {
  verifyLimaBinary(p.cli);
  const db=new DatabaseSync(path.join(p.root,'executor.sqlite'));
  let started=false,boot,bootExit,claimed=false;
  try {
    try{db.exec('BEGIN IMMEDIATE');claimed=true;}catch{throw guestFailure('google_linux_busy');}
    if(create)await provisionGuest(p);
    if(!existsSync(path.join(p.home,guestName,'lima.yaml')))throw guestFailure('google_linux_unavailable');
    const meta=await inspect(p),status=meta?.status;
    if(status==='Running')await asGuest(p,['stop',guestName],{timeout:60000});
    else if(status!=='Stopped')throw guestFailure('google_linux_recovery_required');
    if(readFileSync(path.join(p.home,guestName,'lima.yaml'),'utf8')!==guestTemplate(p))throw guestFailure('google_linux_config_changed');
    assertGuestConfig(meta,p);
    if(signal?.aborted)throw guestFailure('operator_cancel');
    boot=await spawnSupervisedCli(p.cli,['start','--foreground','--tty=false','--timeout=2m',guestName],{env:guestEnvironment(p),cwd});
    started=true;
    boot.child.stderr.resume();boot.child.stdout.resume();
    let ready=false,ended=false;
    bootExit=boot.completion.then(()=>{ended=true;return true;});
    const end=Date.now()+140000;
    while(!signal?.aborted && Date.now()<end && !ended){
      if(existsSync(path.join(p.home,guestName,'ssh.config'))){
        try {
          const check=guestSsh(p,['-T',hostAlias,'true'],{stdio:'ignore'});
          if((await once(check,'close'))[0]===0){ready=true;break;}
        }catch{/* SSH host initialization may take a few seconds. */}
      }
      await delay(500);
    }
    if(!ready)throw guestFailure(signal?.aborted?'operator_cancel':'google_linux_boot_failed');
    return await operation();
  }finally{
    try{
      if(started){
        try{await asGuest(p,['stop',guestName],{timeout:60000});}catch{boot.stop();}
        if(!await Promise.race([bootExit,delay(8000,false,{ref:false})]))boot.stop();
        await bootExit;
        if((await inspect(p))?.status!=='Stopped')throw guestFailure('google_linux_shutdown_unconfirmed');
      }
    }finally{if(claimed)db.exec('ROLLBACK');db.close();}
  }
}
export async function acquireGuest(p,signal) {
  let admit,release;
  const ready=new Promise(resolve=>{admit=resolve;});
  const hold=new Promise(resolve=>{release=resolve;});
  const lifetime=withGuest(p,async()=>{await installGuestHelpers(p);admit();await hold;},{signal});
  await Promise.race([ready,lifetime]);
  return {paths:p,close(){release();return lifetime;}};
}
export async function uploadGuest(p,target,stream) {
  // Destinations are fixed, root-owned guest installation files.
  const allowed=['/usr/local/lib/pritha-google/worker.py','/usr/local/lib/pritha-google/bridge.py','/usr/local/lib/pritha-google/release.tgz'];
  if(!allowed.includes(target))throw guestFailure('google_linux_asset_invalid');
  const child=guestSsh(p,['-T',hostAlias,'sudo -n install -d -m 755 /usr/local/lib/pritha-google && sudo -n tee '+target+'.new >/dev/null && sudo -n mv -f '+target+'.new '+target],
    {stdio:['pipe','ignore','ignore']});
  const result=once(child,'close');
  await pipeline(stream,child.stdin);
  if((await result)[0]!==0)throw guestFailure('google_linux_provision_failed');
}
export async function installGuestHelpers(p) {
  await uploadGuest(p,'/usr/local/lib/pritha-google/worker.py',createReadStream(new URL('./linux/worker.py',import.meta.url)));
  await uploadGuest(p,'/usr/local/lib/pritha-google/bridge.py',createReadStream(new URL('./linux/bridge.py',import.meta.url)));
}
export async function installGuestPrograms(p) {
  await installGuestHelpers(p);
  await uploadGuest(p,'/usr/local/lib/pritha-google/release.tgz',createReadStream(p.google));
  const child=guestSsh(p,['-T',hostAlias,'sudo -n /usr/bin/python3 -I /usr/local/lib/pritha-google/worker.py provision'],{stdio:'ignore'});
  if((await once(child,'close'))[0]!==0)throw guestFailure('google_linux_provision_failed');
}
export {hostAlias};
