import fs from 'node:fs';
import path from 'node:path';
import {privateStateFile} from './private-state-path.mjs';
import {readBoundedRegularFile} from './safe-file-read.mjs';
import {resolvePrithaStatePathFrom} from './paths.mjs';

const read=file=>JSON.parse(readBoundedRegularFile(file,{allowedRoots:[path.dirname(file)],maxBytes:512000}).text);
const fileFor=(root,stateRoot,agentId)=>{
  if(!/^agent-[a-f0-9]{24}$/.test(agentId))throw new Error('Invalid agent identity');
  return privateStateFile(stateRoot,resolvePrithaStatePathFrom({root,stateRoot},'private','child-model',agentId+'.json'),{createDirectory:false});
};

/** Read-only: the usage totals of an agent's current Pritha model connection,
 * or null when it has none. `createdAt` changes when the connection is reissued. */
export function readChildModelUsage({root,stateRoot,agentId}){
  let file;
  try{file=fileFor(root,stateRoot,agentId);}catch{return null;}
  if(!fs.existsSync(file))return null;
  try{
    const value=read(file),usage=value.usage || {};
    if(value.revokedAt || typeof value.createdAt!=='string' || ![usage.requests,usage.tokens,usage.unknown].every(n=>Number.isSafeInteger(n) && n>=0))return null;
    return {createdAt:value.createdAt,requests:usage.requests,tokens:usage.tokens,unknown:usage.unknown,active:Object.values(value.requests || {}).some(r=>r?.state==='started')};
  }catch{return null;}
}
