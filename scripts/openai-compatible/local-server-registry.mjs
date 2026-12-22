import {closeSync,constants,existsSync,fstatSync,openSync,readFileSync,renameSync,rmSync} from 'node:fs';
import path from 'node:path';
import {atomicWriteFile,withFileLock} from '../lib/atomic-file.mjs';
import {privateStateFile} from '../lib/private-state-path.mjs';
import {modelId} from './catalog.mjs';

const fail = code => Object.assign(new Error('Review the private Local model registration.'),{code});
export function localRuntimeDirectory({root,stateRoot}) {
  const base = path.resolve(stateRoot)===path.resolve(root) ? path.join(root,'.private') : stateRoot;
  return path.join(base,'local-runtime');
}
function file(options,name,create=false) {
  return privateStateFile(options.stateRoot,path.join(localRuntimeDirectory(options),name),{createDirectory:create});
}
function read(options,name,limit) {
  const filename=file(options,name);
  if (!filename) return null;
  let fd;
  try {
    fd=openSync(filename,constants.O_RDONLY|constants.O_NOFOLLOW);
    const stat=fstatSync(fd);
    if (!stat.isFile() || stat.nlink!==1 || stat.uid!==process.getuid() || (stat.mode&0o077)!==0 || stat.size>limit) throw Error();
    return JSON.parse(readFileSync(fd,'utf8'));
  } catch(error) {
    if (error.code==='ENOENT') return null;
    throw fail('provider_local_configuration_invalid');
  } finally {if(fd!==undefined)closeSync(fd);}
}
function alternatives(options) {
  const registry=read(options,'alternatives.json',512*1024);
  if (!registry) return [];
  if (registry.schema!==1 || !Array.isArray(registry.entries) || registry.entries.length>32 ||
      registry.entries.some(r=>typeof r?.enabled!=='boolean' || !modelId(r?.config?.model?.id)) ||
      new Set(registry.entries.map(r=>r.config.model.id)).size!==registry.entries.length) throw fail('provider_local_configuration_invalid');
  return registry.entries;
}
export function localRegistrations(options) {
  const primary=read(options,'server.json',64000);
  return [...(primary?[{primary:true,enabled:true,config:primary}]:[]),...alternatives(options)];
}
export function findLocalRegistration(options,id) {
  const primary=read(options,'server.json',64000);
  if (primary && (id===undefined || primary.model?.id===id)) return {config:primary,primary:true};
  const entries=alternatives(options);
  const entry=id===undefined && entries.filter(r=>r.enabled).length===1
    ? entries.find(r=>r.enabled) : entries.find(r=>r.config.model.id===id);
  if (!entry) throw fail(primary || entries.length?'provider_local_configuration_mismatch':'provider_offline_unverified');
  if (!entry.enabled) throw fail('provider_local_model_disabled');
  return entry;
}
export function withLocalRegistryLock(options,callback) {
  try {return withFileLock(file(options,'registry',true),callback);}
  catch(error) {
    if (error.message.startsWith('File is locked by another operation:')) throw fail('provider_local_busy');
    throw error;
  }
}
function requireIdle(options) {
  if (existsSync(path.join(localRuntimeDirectory(options),'active.json'))) throw fail('provider_local_busy');
}
export function moveLocalPrimary(options,id,action,validate) {
  if (!modelId(id) || !['retire-primary','restore-primary'].includes(action)) throw fail('provider_local_configuration_invalid');
  return withLocalRegistryLock(options,()=>{
    requireIdle(options);
    const restore=action==='restore-primary', source=restore?'retired-primary.json':'server.json', destination=restore?'server.json':'retired-primary.json';
    const config=read(options,source,64000);
    if (config?.model?.id!==id) throw fail('provider_local_configuration_mismatch');
    if (read(options,destination,64000) || alternatives(options).some(r=>r.config.model.id===id)) throw fail('provider_local_registration_conflict');
    if (restore) validate(config);
    renameSync(file(options,source),file(options,destination));
    return {modelId:id,status:restore?'restored':'retired'};
  });
}
export function saveLocalRegistration(options,config,{alternative=false}={}) {
  return withLocalRegistryLock(options,()=>{
    const entries=alternatives(options), id=config.model.id;
    if (!alternative) {
      if (entries.some(r=>r.config.model.id===id)) throw fail('provider_local_registration_conflict');
      atomicWriteFile(file(options,'server.json',true),JSON.stringify(config,null,2)+'\n');
    } else {
      if (read(options,'server.json',64000)?.model?.id===id) throw fail('provider_local_registration_conflict');
      const current=entries.find(r=>r.config.model.id===id);
      if (current) {
        if (JSON.stringify(current.config)!==JSON.stringify(config)) throw fail('provider_local_registration_conflict');
        return {endpoint:config.endpoint,modelId:id,enabled:current.enabled};
      }
      if (entries.length>=32) throw fail('provider_local_configuration_invalid');
      entries.push({enabled:true,config});
      atomicWriteFile(file(options,'alternatives.json',true),JSON.stringify({schema:1,entries},null,2)+'\n');
    }
    return {endpoint:config.endpoint,modelId:id,...(alternative?{enabled:true}:{})};
  });
}
export function changeLocalAlternative(options,id,action) {
  if (!modelId(id) || !['enable','disable','forget'].includes(action)) throw fail('provider_local_configuration_invalid');
  return withLocalRegistryLock(options,()=>{
    const entries=alternatives(options), entry=entries.find(r=>r.config.model.id===id);
    if (!entry) throw fail('provider_local_configuration_mismatch');
    requireIdle(options);
    const destination=file(options,'alternatives.json');
    if (action==='forget') {
      if (entry.enabled) throw fail('provider_local_disable_first');
      if (entry.config.omlxSnapshot) rmSync(file(options,'omlx-integrity.json'),{force:true});
      entries.splice(entries.indexOf(entry),1);
    } else entry.enabled=action==='enable';
    if (entries.length) atomicWriteFile(destination,JSON.stringify({schema:1,entries},null,2)+'\n');
    else rmSync(destination);
    return {modelId:id,status:action==='forget'?'forgotten':entry.enabled?'enabled':'disabled'};
  });
}
