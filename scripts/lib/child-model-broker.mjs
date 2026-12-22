import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { readChildModelPolicy } from './child-model-policy.mjs';
import {atomicWriteFile,withFileLock} from './atomic-file.mjs';
import {privateStateFile} from './private-state-path.mjs';
import {readBoundedRegularFile} from './safe-file-read.mjs';
import {childProviderConfiguration} from './managed-child-configuration.mjs';
import { requestManagedChildModel, withLocalChildModel } from './managed-child-request.mjs';
import {resolvePrithaStatePathFrom} from './paths.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const fail=code=>Object.assign(new Error('The child model connection is unavailable.'),{code});
const read=file=>JSON.parse(readBoundedRegularFile(file,{allowedRoots:[path.dirname(file)],maxBytes:512000}).text);
const fileFor=(root,stateRoot,agentId)=>{
  if(!/^agent-[a-f0-9]{24}$/.test(agentId))throw fail('pritha_connection_identity');
  return privateStateFile(stateRoot,resolvePrithaStatePathFrom({root,stateRoot},'private','child-model',agentId+'.json'));
};
function withRequestHistory(root,stateRoot, callback) {
  const file = privateStateFile(stateRoot, resolvePrithaStatePathFrom({root,stateRoot}, 'private', 'child-model', 'request-history.sqlite'));
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA busy_timeout=2000; CREATE TABLE IF NOT EXISTS dispatched(agent TEXT, generation TEXT, request TEXT, PRIMARY KEY(agent,generation,request)) WITHOUT ROWID");
    return callback(db);
  } finally { db.close(); }
}

function expired(row, now) {
  return row.state === 'started' && now >= (row.expiresAt ?? row.at + 210000);
}
function settleAbandoned(grant, now) {
  for (const row of Object.values(grant.requests)) {
    if (!expired(row, now)) continue;
    row.state = 'interrupted';
    // Old grants lacked a dispatch marker, so their provider usage is unknown.
    if (row.dispatchedAt || !Object.hasOwn(row, 'dispatchedAt')) {
      grant.usage.requests++;
      grant.usage.unknown++;
    }
  }
}

export function readChildModelConfiguration(root){
  const value=read(path.join(root,'runtime','provider.json'));
  const expected=childProviderConfiguration({childModelProvider:value.connectorId,childModelId:value.modelId,childModelConnection:value.connection,childMaxOutputTokens:value.maxOutputTokens});
  if(!expected || !isDeepStrictEqual(value,expected))throw fail('pritha_connection_configuration');
  return expected;
}
export function issueChildModelConnection({root,stateRoot,agentId,projectPath,configuration,contractHash,port}){
  if(configuration.connection!=='pritha' || !/^[a-f0-9]{64}$/.test(contractHash) || !Number.isInteger(port) || port<1 || port>65535)throw fail('pritha_connection_configuration');
  const actual=readChildModelConfiguration(projectPath);
  if(JSON.stringify(actual)!==JSON.stringify(configuration))throw fail('pritha_connection_configuration');
  const token=randomBytes(32).toString('hex'),file=fileFor(root,stateRoot,agentId);
  withFileLock(file,()=>{
    atomicWriteFile(file,JSON.stringify({version:1,agentId,projectPath:fs.realpathSync(projectPath),configuration,contractHash,tokenHash:hash(token),createdAt:new Date().toISOString(),requests:{},usage:{requests:0,tokens:0,unknown:0}}));
    withRequestHistory(root,stateRoot, db => db.prepare("DELETE FROM dispatched WHERE agent=? AND generation<>?").run(agentId, hash(token)));
  });
  return {PRITHA_CHILD_MODEL_URL:'http://127.0.0.1:'+port+'/api/child-model',PRITHA_CHILD_MODEL_TOKEN:token};
}
/** Read-only: the usage totals of an agent's current Pritha model connection,
 * or null when it has none. `createdAt` changes when the connection is reissued. */
export function readChildModelUsage({root,stateRoot,agentId}){
  let file;
  try{file=fileFor(root,stateRoot,agentId);}catch{return null;}
  if(!fs.existsSync(file))return null;
  try{
    const value=read(file),usage=value.usage || {};
    if(value.revokedAt || typeof value.createdAt!=='string' || ![usage.requests,usage.tokens,usage.unknown].every(n=>Number.isSafeInteger(n) && n>=0))return null;
    return {createdAt:value.createdAt,requests:usage.requests,tokens:usage.tokens,unknown:usage.unknown,active:Object.values(value.requests || {}).some(r=>r?.state==='started' && !expired(r,Date.now()))};
  }catch{return null;}
}
export function readChildModelLastRequest({root,stateRoot,agentId}){
  try {
    if(!/^agent-[a-f0-9]{24}$/.test(agentId))return null;
    const file=privateStateFile(stateRoot,resolvePrithaStatePathFrom({root,stateRoot},'private','child-model',agentId+'.json'),{createDirectory:false});
    if(!file || !fs.existsSync(file))return null;
    const grant=read(file), last=grant.lastRequest;
    return last && ['completed','failed','not-dispatched','truncated'].includes(last.state) && Number.isFinite(Date.parse(last.at))
      ? {state:last.state,at:last.at} : null;
  }catch{return null;}
}

/** Evidence for the exact current binding. Missing receipts do not prove an agent never ran. */
export function readChildModelUseEvidence({root,stateRoot,agentId,projectPath,configuration,contractHash}){
  try {
    if(!/^agent-[a-f0-9]{24}$/.test(agentId))return 'unavailable';
    const file=privateStateFile(stateRoot,resolvePrithaStatePathFrom({root,stateRoot},'private','child-model',agentId+'.json'),{createDirectory:false});
    if(!file || !fs.existsSync(file))return 'unobserved';
    const grant=read(file);
    if(grant.revokedAt || grant.contractHash!==contractHash || grant.projectPath!==projectPath
      || grant.agentId!==agentId || !isDeepStrictEqual(grant.configuration,configuration))return 'unobserved';
    // Settled token totals also cover completed requests rotated out of the recent rows.
    return grant.usage?.tokens>0 || Object.values(grant.requests || {}).some(row=>row.state==='completed') ? 'observed' : 'unobserved';
  } catch { return 'unavailable'; }
}
export function revokeChildModelConnection({root,stateRoot,agentId,expectedToken}){
  const file=fileFor(root,stateRoot,agentId);if(!fs.existsSync(file))return;
  withFileLock(file,()=>{const value=read(file);if(expectedToken!==undefined && value.tokenHash!==hash(expectedToken))return;value.revokedAt=new Date().toISOString();atomicWriteFile(file,JSON.stringify(value));});
}
export async function serveChildModel({root,stateRoot,token,request,readCredential,validateGrant,fetchImpl,signal}){
  if(typeof token!=='string' || !/^[a-f0-9]{64}$/.test(token) || !request || Object.keys(request).some(k=>!['requestId','input'].includes(k)) || !/^[a-zA-Z0-9-]{16,64}$/.test(request.requestId || ''))throw fail('pritha_connection_invalid');
  const directory=path.dirname(fileFor(root,stateRoot,'agent-'+'0'.repeat(24))),tokenHash=hash(token);
  let file;
  for(const name of fs.readdirSync(directory).filter(n=>/^agent-[a-f0-9]{24}\.json$/.test(n)).slice(0,1000)){
    const candidate=path.join(directory,name),value=read(candidate);
    if(value.tokenHash===tokenHash && !value.revokedAt){file=candidate;break;}
  }
  if(!file)throw fail('pritha_connection_revoked');
  const requestHash=hash(JSON.stringify(request.input));
  let grant, policy;
  withFileLock(file,()=>{
    grant=read(file);if(grant.revokedAt || grant.tokenHash!==tokenHash)throw fail('pritha_connection_revoked');
    if(JSON.stringify(readChildModelConfiguration(grant.projectPath))!==JSON.stringify(grant.configuration) || validateGrant(grant)!==true)throw fail('pritha_connection_changed');
    const now = Date.now();
    policy = readChildModelPolicy({root,stateRoot, agentId:grant.agentId});
    settleAbandoned(grant, now);
    const rows = Object.entries(grant.requests);
    if(Object.hasOwn(grant.requests,request.requestId))throw fail('pritha_request_already_dispatched');
    if(rows.filter(([,r])=>r.state==='started').length>=policy.maxConcurrent || rows.filter(([,r])=>now-r.at<60000).length>=30)throw fail('provider_rate_limited');
    withRequestHistory(root,stateRoot, db => {
      if(db.prepare("SELECT 1 FROM dispatched WHERE agent=? AND generation=? AND request=?").get(grant.agentId,tokenHash,request.requestId))throw fail('pritha_request_already_dispatched');
      if(rows.length>=950){
        const archive=db.prepare("INSERT OR IGNORE INTO dispatched VALUES(?,?,?)");
        db.exec("BEGIN IMMEDIATE");
        try {
          for(const [id,row] of rows){
            if(row.state==='started' || now-row.at<60000)continue;
            archive.run(grant.agentId,tokenHash,id);
            delete grant.requests[id];
          }
          db.exec("COMMIT");
        }catch(error){db.exec("ROLLBACK");throw error;}
      }
    });
    grant.requests[request.requestId]={hash:requestHash,state:'started',at:now,dispatchedAt:null,expiresAt:now+grant.configuration.timeoutMs+30000};
    atomicWriteFile(file,JSON.stringify(grant));
  });
  let result,dispatchedAt;
  try{
    const selected=grant.configuration,apiKey=selected.connectorId==='local'?undefined:await readCredential(selected.connectorId);
    result=await withLocalChildModel(selected,{root,stateRoot,signal,timeoutMs:policy.totalMs}, localBaseUrl=>requestManagedChildModel(selected,request.input,{apiKey,localBaseUrl,policy,fetchImpl,signal,onDispatch:()=>withFileLock(file,()=>{
      const current=read(file), row=current.requests[request.requestId];
      if(current.revokedAt || current.tokenHash!==tokenHash || row?.state!=='started' || expired(row,Date.now()))throw fail('pritha_connection_revoked');
      dispatchedAt=Date.now();row.dispatchedAt=dispatchedAt;atomicWriteFile(file,JSON.stringify(current));
    })}));
    return result;
  }finally{
    withFileLock(file,()=>{
      const current=read(file);if(current.tokenHash!==tokenHash || current.requests[request.requestId]?.state!=='started')return;
      current.requests[request.requestId].state=result?'completed':dispatchedAt?'failed':'not-dispatched';
      current.lastRequest={state:result?.truncated?'truncated':current.requests[request.requestId].state,at:new Date().toISOString()};
      current.usage.requests+=Number(Boolean(dispatchedAt));current.usage.tokens+=result?.usage?.totalTokens || 0;current.usage.unknown+=Number(Boolean(dispatchedAt) && !result?.usageKnown);
      current.usage.activeMs=(current.usage.activeMs || 0)+(dispatchedAt?Date.now()-dispatchedAt:0);
      atomicWriteFile(file,JSON.stringify(current));
    });
  }
}
