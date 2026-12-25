import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {promisify} from 'node:util';

const execute=promisify(execFile);
export function grokAccountMetadata(data){
  if(typeof data?.userEmail!=='string' || !/^[^\s@\x00-\x1f]{1,120}@[^\s@\x00-\x1f]{1,180}\.[A-Za-z]{2,}$/.test(data.userEmail))
    return {signedIn:false,identity:null,tier:null};
  const tier=typeof data.subscriptionTier==='string' && /^[a-z0-9][a-z0-9 _+-]{0,47}$/i.test(data.subscriptionTier)?data.subscriptionTier:null;
  const scope=[];
  for(const key of ['userId','teamId','activeTeamId','organizationId']){
    const value=data[key];
    if(value==null)continue;
    if(!(Number.isSafeInteger(value) || typeof value==='string' && /^[A-Za-z0-9_-]{1,160}$/.test(value)))
      return {signedIn:true,identity:null,tier};
    scope.push([key,String(value)]);
  }
  const identity=createHash('sha256').update(JSON.stringify(['grok.com',data.userEmail.toLowerCase(),tier,scope])).digest('hex');
  return {signedIn:true,identity,tier};
}

// Called only by the isolated launcher. Discard all other fields from native "about".
export async function inspectGrokAccount(command){
  const {stdout}=await execute(command,['--no-auto-update','about','--json'],{encoding:'utf8',timeout:12000,maxBuffer:64000});
  return grokAccountMetadata(JSON.parse(stdout));
}
