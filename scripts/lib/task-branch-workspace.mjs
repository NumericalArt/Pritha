import {execFile} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {chmodSync,closeSync,constants,existsSync,fstatSync,lstatSync,mkdirSync,openSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {ExecutionConflict} from './execution-coordinator.mjs';
import {redactSensitiveText} from './redaction.mjs';
import {prepareTaskWorkspace,verifyTaskWorkspace} from './task-workspace.mjs';

const execute=promisify(execFile);
const digest=value=>createHash('sha256').update(value).digest('hex');
const changed=()=>new ExecutionConflict('branch_workspace_changed','The files changed. Review the branch again.');
const denied=()=>new ExecutionConflict('branch_files_unavailable','Choose eligible project files from the branch preview.');
const git=async(cwd,args)=>(await execute('git',args,{cwd,encoding:'utf8',timeout:30000,maxBuffer:16*1024*1024})).stdout;
const publicDotFiles=new Set(['.github','.gitignore','.gitattributes','.editorconfig','.env.example']);

function eligibleName(name) {
  return name.length<=1024 && !/[\\\x00-\x1f\x7f]/.test(name) && !path.isAbsolute(name) &&
    name.split('/').every(part=>part && (!part.startsWith('.') || publicDotFiles.has(part)) &&
      !/^(?:node_modules|credentials(?:\..*)?|secrets?(?:\..*)?|id_(?:rsa|ed25519)|.*\.(?:pem|key|p12|pfx))$/i.test(part));
}

function fileAt(root,name) {
  if (!eligibleName(name)) throw denied();
  let dir=root;
  for (const part of name.split('/').slice(0,-1)) {
    dir=path.join(dir,part);
    const stat=lstatSync(dir,{throwIfNoEntry:false});
    if (stat && (!stat.isDirectory() || existsSync(path.join(dir,'.git')))) throw denied();
  }
  const file=path.join(root,name), stat=lstatSync(file,{throwIfNoEntry:false});
  if (!stat) return null;
  if (!stat.isFile() || stat.size>1024*1024 || stat.nlink!==1) throw denied();
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW);
  try {
    const current=fstatSync(fd);
    if (current.ino!==stat.ino || current.dev!==stat.dev || current.size!==stat.size) throw changed();
    const bytes=readFileSync(fd), text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    if (bytes.includes(0) || redactSensitiveText(text)!==text) throw denied();
    return {bytes,hash:digest(bytes),executable:Boolean(current.mode & 0o111)};
  } finally {closeSync(fd);}
}

export async function inspectBranchFiles(workspace,mode,files=[]) {
  const head=(await git(workspace.cwd,['rev-parse','HEAD'])).trim();
  const result={mode,head,files:[],excluded:0};
  if (mode!=='selected') return result;
  const changedPaths=(await git(workspace.cwd,['status','--porcelain=v1','-z','--no-renames','--untracked-files=all'])).split('\0').filter(Boolean);
  const entries=(await git(workspace.cwd,['ls-tree','-rz','HEAD'])).split('\0').filter(Boolean);
  const unsafe=entries.filter(row=>/^(120000|160000) /.test(row)).map(row=>row.slice(row.indexOf('\t')+1));
  const ignored=new Set(),names=changedPaths.map(row=>row.slice(3)).filter(eligibleName);
  if(names.length){
    try{
      const check=execute('git',['check-ignore','--no-index','-z','--stdin'],{cwd:workspace.cwd,encoding:'utf8',timeout:30000,maxBuffer:16*1024*1024});
      check.child.stdin.on('error',()=>{}); // The child exit reports a closed pipe.
      check.child.stdin.end(names.join('\0')+'\0');
      for(const name of (await check).stdout.split('\0'))ignored.add(name);
    }catch(error){if(error.code!==1)throw error;}
  }
  const selected=new Set(files);
  for (const entry of changedPaths) {
    const name=entry.slice(3);
    if (!eligibleName(name) || ignored.has(name) || unsafe.some(p=>name===p || name.startsWith(p+'/'))) {result.excluded++;continue;}
    try {
      const current=fileAt(workspace.cwd,name);
      result.files.push({name,status:entry.slice(0,2).trim(),hash:current?.hash ?? null,executable:current?.executable ?? false});
      selected.delete(name);
    } catch(error){if (error.code!=='branch_files_unavailable' && error.code!=='ERR_ENCODING_INVALID_ENCODED_DATA') throw error;result.excluded++;}
  }
  if(selected.size) throw denied();
  return result;
}

function stamp(file){return {hash:file?.hash ?? null,executable:file?.executable ?? false};}
function sameFile(file,expected){const actual=stamp(file);return actual.hash===expected.hash && actual.executable===expected.executable;}
function copySelected(parent,child,row,base){
  const current=fileAt(child,row.name);
  if(sameFile(current,row))return;
  const data=fileAt(parent,row.name),dest=path.join(child,row.name);
  if(!sameFile(current,base) || !sameFile(data,row))throw changed();
  if(!data){unlinkSync(dest);return;}
  mkdirSync(path.dirname(dest),{recursive:true,mode:0o700});
  const temp=path.join(path.dirname(dest),'.pritha-branch-'+randomUUID());
  try{
    writeFileSync(temp,data.bytes,{flag:'wx',mode:0o600});
    chmodSync(temp,data.executable?0o755:0o644);
    renameSync(temp,dest);
  }finally{if(existsSync(temp))unlinkSync(temp);}
}

async function checkBranchTree(workspace,review,selected) {
  if((await git(workspace.cwd,['rev-parse','HEAD'])).trim()!==review.head)throw changed();
  const dirty=(await git(workspace.cwd,['status','--porcelain=v1','-z','--no-renames','--untracked-files=all','--ignored'])).split('\0').filter(Boolean);
  if(dirty.some(entry=>!selected.includes(entry.slice(3)) || ![' ','?'].includes(entry[0])))throw changed();
  return dirty;
}

export async function verifyBranchCopy(workspace,review,selected) {
  if(review.mode==='shared')return;
  await checkBranchTree(workspace,review,selected);
  for(const row of review.files){
    if(selected.includes(row.name) && !sameFile(fileAt(workspace.cwd,row.name),row))throw changed();
  }
}

export async function prepareBranchWorkspace(coordinator,directory,parent,id,review,selected) {
  if(review.mode==='shared')return parent;
  const workspace=await prepareTaskWorkspace({coordinator,directory,source:parent.source,id,baseRevision:review.head});
  if(workspace.mode!=='worktree' || workspace.cwd===parent.cwd || workspace.baseRevision!==review.head)throw changed();
  await verifyTaskWorkspace(workspace);
  const lease=coordinator.claim(['workspace:'+workspace.cwd],randomUUID(),{kind:'branch-files'});
  if(!lease)throw new ExecutionConflict('workspace_busy');
  try {
    const dirty=await checkBranchTree(workspace,review,selected);
    const chosen=review.files.filter(row=>selected.includes(row.name));
    const key='branch-files:'+id;
    let {intent}=coordinator.reserveIntent(key,digest(JSON.stringify([review.mode,review.head,chosen])),{kind:'branch-files'});
    if(intent.state==='reserved'){
      if(dirty.length)throw changed();
      const base=chosen.map(row=>stamp(fileAt(workspace.cwd,row.name)));
      intent=coordinator.updateIntent(key,{state:'copying',base},intent.revision);
    }
    // On retry, completed files are left alone. Remaining files must still
    // match their original base before the reviewed final contents are applied.
    if(intent.state==='copying' && intent.base?.length===chosen.length)
      chosen.forEach((row,index)=>copySelected(parent.cwd,workspace.cwd,row,intent.base[index]));
    await verifyBranchCopy(workspace,review,selected);
    const saved=coordinator.getIntent(key);
    if(saved.state!=='ready')coordinator.updateIntent(key,{state:'ready'},saved.revision);
    return workspace;
  } finally {lease.release();}
}
