import {createHash} from 'node:crypto';
import {createServer} from 'node:net';
import {constants,openSync,closeSync,fstatSync,readFileSync,realpathSync,rmSync,ftruncateSync,fsyncSync,writeSync,existsSync} from 'node:fs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import path from 'node:path';
import {DIRECT_AGENT_TRANSPORT,isLightweightTransport,normalizeLocalProviderUrl} from '../lib/provider-profile.mjs';
import {privateStateDirectory,privateStateFile} from '../lib/private-state-path.mjs';
import {createProviderTemporaryDirectory} from '../lib/provider-process-environment.mjs';
import {prepareProviderSandbox} from '../lib/provider-sandbox.mjs';
import {spawnSupervisedCli} from '../neuraldeep/process-supervisor.mjs';
import {processSnapshot,processTreeExited} from '../neuraldeep/process-snapshot.mjs';
import {providerJson} from '../lib/provider-http.mjs';
import {modelId,normalizeLocalModels,ollamaModelMetadata,lmStudioModelMetadata,COMPATIBLE_EFFORTS} from './catalog.mjs';
import {localRuntimeDirectory,findLocalRegistration,saveLocalRegistration,withLocalRegistryLock} from './local-server-registry.mjs';
import {validateOmlxShape,verifyOmlxInstallation,prepareOmlxScratch} from './omlx-local.mjs';

const execute=promisify(execFile);
// A launchd background process can take longer than a foreground CLI to load
// the same CPU model. Keep startup bounded and below the probe's total lease.
export const LOCAL_SERVER_STARTUP_TIMEOUT_MS=30_000;
export const LOCAL_SERVER_PROBE_TIMEOUT_MS=45_000;
const fail=(code='provider_local_configuration_invalid')=>Object.assign(new Error('The selected Local runtime needs a verified private server configuration.'),{code});
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const activePath=options=>path.join(localRuntimeDirectory(options),'active.json');
function boundedFile(file,limit,privateMode=false){
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const stat=fstatSync(fd);if(!stat.isFile() || stat.nlink!==1 || stat.size>limit || privateMode && (stat.uid!==process.getuid() || (stat.mode&0o077)!==0))throw fail();return readFileSync(fd);}
  finally{closeSync(fd);}
}
/** Operator-authored configuration. No model can choose the process or inherit
 * the host environment. The selected URL identifies a configuration, never an
 * existing listener: each attempt owns a fresh server and exact loopback port. */
export function validateLocalServerConfiguration(value){
  if(!value || value.schema!==1 || Object.keys(value).some(key=>!['schema','endpoint','command','args','readRoots','model','environment','commandSha256','omlxSnapshot'].includes(key)))throw fail();
  const endpoint=normalizeLocalProviderUrl(value.endpoint);
  if(typeof value.command!=='string' || !path.isAbsolute(value.command) || !Array.isArray(value.args) || value.args.length>40 || value.args.some(arg=>typeof arg!=='string' || arg.includes('\0') || arg.length>4096)
    || !Array.isArray(value.readRoots) || !value.readRoots.length || value.readRoots.length>8)throw fail();
  const command=realpathSync(value.command),commandSha256=sha(boundedFile(command,256*1024*1024));
  if(value.commandSha256 && commandSha256!==value.commandSha256)throw fail('provider_local_binary_changed');
  const readRoots=value.readRoots.map(directory=>{if(typeof directory!=='string' || !path.isAbsolute(directory))throw fail();const actual=realpathSync(directory);if(actual.split(path.sep).filter(Boolean).length<3)throw fail();return actual;});
  const model=value.model;
  if(!model || !modelId(model.id) || /(?:^|[:/-])cloud(?:$|[:/-])/i.test(model.id) || typeof model.tools!=='boolean' || typeof model.responses!=='boolean'
    || !Number.isSafeInteger(model.contextTokens) || model.contextTokens<256 || model.contextTokens>2000000 || !Number.isSafeInteger(model.outputTokens) || model.outputTokens<1 || model.outputTokens>32768
    || !Array.isArray(model.efforts) || !model.efforts.length || model.efforts.some(effort=>!['default',...COMPATIBLE_EFFORTS].includes(effort)))throw fail();
  const environment=value.environment || {};
  if(Object.keys(environment).some(key=>!['OLLAMA_MODELS','OLLAMA_CONTEXT_LENGTH','MLX_METAL_MEMORY_LIMIT','HF_HOME'].includes(key)) || Object.values(environment).some(item=>typeof item!=='string' || item.includes('\0') || item.length>4096))throw fail();
  const canonicalArg=arg=>path.isAbsolute(arg) && existsSync(arg)?realpathSync(arg):arg;
  const config={schema:1,endpoint,command,commandSha256,args:value.args.map(canonicalArg),readRoots,environment:Object.fromEntries(Object.entries(environment).map(([key,item])=>[key,canonicalArg(item)])),model:{id:model.id,tools:model.tools,responses:model.responses,contextTokens:model.contextTokens,outputTokens:model.outputTokens,efforts:[...new Set(model.efforts)]}};
  if(Object.hasOwn(value,'omlxSnapshot'))config.omlxSnapshot=validateOmlxShape({...config,omlxSnapshot:value.omlxSnapshot});
  return config;
}
export function localCliCapabilityError(model){
  if(!model.tools)return 'provider_tools_unverified';
  if(!model.responses)return 'provider_protocol_unverified';
  return model.contextTokens>=8192 && model.outputTokens>=1024?null:'provider_local_cli_limits';
}
export function readLocalServerConfiguration(options,preset){
  const selected=findLocalRegistration(options,preset.modelId);
  const config=validateLocalServerConfiguration(selected.config);
  if(config.endpoint!==normalizeLocalProviderUrl(preset.baseUrl) || config.model.id!==preset.modelId)throw fail('provider_local_configuration_mismatch');
  return {...config,identity:sha(JSON.stringify(config)),...(!selected.primary?{alternative:true}:{})};
}
export function readLocalChildServer(options, modelId) {
  const {config:saved}=findLocalRegistration(options,modelId);
  return readLocalServerConfiguration(options,{baseUrl:saved.endpoint,modelId:modelId ?? saved.model?.id});
}
export function saveLocalServerConfiguration(options,value){
  const config=validateLocalServerConfiguration(value);
  if(config.omlxSnapshot)throw fail('provider_local_configuration_invalid');
  return saveLocalRegistration(options,config);
}
export async function addLocalServerConfiguration(options,value){
  const config=validateLocalServerConfiguration(value);
  if(config.omlxSnapshot)await verifyOmlxInstallation(config,{...options,full:true});
  return saveLocalRegistration(options,config,{alternative:true});
}
async function freePort(){const server=createServer();await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port;}
async function listenerOwned(port,evidence){
  const {stdout}=await execute('/usr/sbin/lsof',['-nP','-a','-iTCP:'+port,'-sTCP:LISTEN','-Fp'],{timeout:2000,maxBuffer:16000});
  const ids=stdout.split('\n').filter(line=>/^p\d+$/.test(line)).map(line=>Number(line.slice(1))),rows=processSnapshot();
  if(!ids.length || !evidence || !rows.some(row=>row.pid===evidence.session && row.started===evidence.leaderStarted))throw fail('provider_local_process_unverified');
  if(ids.some(pid=>!rows.some(row=>row.pid===pid && row.session===evidence.session)))throw fail('provider_local_process_unverified');
}
function leaseOwnerState(receipt){
  if(!receipt || typeof receipt!=='object' || Array.isArray(receipt))throw fail('provider_local_process_unverified');
  const rows=processSnapshot();
  const identified=Number.isSafeInteger(receipt.ownerPid) && receipt.ownerPid>0 && typeof receipt.ownerStarted==='string' && receipt.ownerStarted.length>0;
  const live=identified && rows.some(row=>row.pid===receipt.ownerPid && row.started===receipt.ownerStarted);
  return {live,reclaimable:identified && !live && Boolean(receipt.evidence) && processTreeExited(receipt.evidence,rows)};
}
export async function inspectOwnedLocalServer(options,config){
  let receipt;try{receipt=JSON.parse(boundedFile(activePath(options),64000,true));}catch(error){if(error.code==='ENOENT')return null;throw fail('provider_local_process_unverified');}
  const owner=leaseOwnerState(receipt);
  // A restart can interrupt a metadata probe before it records the model.
  // Only the next starter may replace its proven-retired lease under the registry lock.
  if(owner.reclaimable)return null;
  if(receipt.identity!==config.identity){
    if(receipt.model && receipt.evidence){
      await listenerOwned(receipt.port,receipt.evidence);
      throw fail('provider_local_busy');
    }
    if(owner.live)throw fail('provider_local_busy');
    throw fail('provider_local_process_unverified');
  }
  // The lease is written before the model loads and gains its model once ready.
  if(!receipt.model)throw fail(owner.live?'provider_local_starting':'provider_local_process_unverified');
  try{await listenerOwned(receipt.port,receipt.evidence);}catch(error){
    if(!existsSync(activePath(options)))return null;
    throw error;
  }
  return receipt.model;
}
async function acquireServerLock(lock,config,options){
  const flags=constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW;
  const started=Date.now(),deadline=started+Math.min(options.timeoutMs || 30000,LOCAL_SERVER_PROBE_TIMEOUT_MS);
  for(;;){
    if(options.signal?.aborted)throw fail('operator_cancel');
    let fd;
    try {
      fd=withLocalRegistryLock(options,()=>{
        const current=findLocalRegistration(options,config.model.id);
        if(Boolean(config.alternative)!==(current.primary!==true) ||
            sha(JSON.stringify(current.config))!==config.identity && sha(JSON.stringify(validateLocalServerConfiguration(current.config)))!==config.identity)throw fail('runtime_identity_mismatch');
        try{return openSync(lock,flags,0o600);}catch(error){if(error.code!=='EEXIST')throw error;}
        let prior;
        try{prior=JSON.parse(boundedFile(lock,64000,true));}
        catch(error){
          if(error.code==='ENOENT' || error instanceof SyntaxError && Date.now()-started<250)return null;
          throw fail('provider_local_process_unverified');
        }
        const owner=leaseOwnerState(prior);
        if(owner.live && prior.purpose==='metadata-probe' && Date.now()<deadline)return null;
        if(!owner.reclaimable)throw fail('provider_local_process_unverified');
        // Only one starter can prove and replace this orphan. Model retirement
        // and disable use the same short lock before changing the registration.
        rmSync(lock);return openSync(lock,flags,0o600);
      });
    }catch(error){
      if(error.code!=='provider_local_busy' || Date.now()>=deadline)throw error;
    }
    if(fd!=null)return fd;
    await new Promise(resolve=>setTimeout(resolve,50));
  }
}
export async function startOwnedLocalServer(options,config,dependencies={}){
  const lock=privateStateFile(options.stateRoot,activePath(options));
  const owner=processSnapshot().find(row=>row.pid===process.pid),record={identity:config.identity,ownerPid:process.pid,ownerStarted:owner?.started,
    ...(options.metadataProbe?{purpose:'metadata-probe'}:{})};
  let lockFd=await acquireServerLock(lock,config,options);
  const journal=()=>{if(lockFd===undefined)return;const bytes=Buffer.from(JSON.stringify(record));ftruncateSync(lockFd,0);let offset=0;while(offset<bytes.length)offset+=writeSync(lockFd,bytes,offset,bytes.length-offset,offset);fsyncSync(lockFd);};
  journal();
  let temporary,port,baseUrl,owned,evidence,plan,closed=false,exitResult,outputBytes=0,timer,processFinished=false,unconfirmedStart=false;
  const stop=()=>owned?.stop('SIGTERM'),abort=()=>stop();
  const close=async()=>{if(closed)return exitResult;closed=true;clearTimeout(timer);options.signal?.removeEventListener('abort',abort);stop();exitResult=owned?await owned.completion:{processTreeExited:!unconfirmedStart};
    if(lockFd!==undefined){closeSync(lockFd);lockFd=undefined;}
    if(exitResult.processTreeExited){rmSync(lock);if(temporary)rmSync(temporary,{recursive:true,force:true});if(plan?.planPath)rmSync(plan.planPath,{force:true});}return exitResult;};
  try{
    if(options.signal?.aborted)throw fail('operator_cancel');
    temporary=createProviderTemporaryDirectory({provider:'local',stateRoot:options.stateRoot});port=await freePort();baseUrl=`http://127.0.0.1:${port}/v1`;
    const privateRoot=privateStateDirectory(options.stateRoot,path.join(localRuntimeDirectory(options),'attempts'));
    let adapterEnvironment={};
    if(config.omlxSnapshot){
      await verifyOmlxInstallation(config,options);
      if(options.signal?.aborted)throw fail('operator_cancel');
      adapterEnvironment=prepareOmlxScratch(config,temporary);
    }
    const args=config.args.map(arg=>arg.replaceAll('{port}',String(port)));
    plan=(dependencies.prepareSandbox || prepareProviderSandbox)({root:options.root,stateRoot:options.stateRoot,privateRoot,command:config.command,args,cwd:temporary,temporary,
      readRoots:config.readRoots,readOnlyRoots:config.readRoots,loopbackPorts:[port],...(config.omlxSnapshot?{runtime:'omlx-metal'}:{})});
    const env={PATH:'/usr/bin:/bin:/usr/sbin:/sbin',HOME:temporary,TMPDIR:temporary,LANG:'en_US.UTF-8',LC_ALL:'en_US.UTF-8',
      ...config.environment,...adapterEnvironment,OLLAMA_HOST:`127.0.0.1:${port}`,OLLAMA_NO_CLOUD:'1',OLLAMA_KEEP_ALIVE:'0',HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',HF_DATASETS_OFFLINE:'1',DO_NOT_TRACK:'1'};
    owned=await (dependencies.spawnSupervised || spawnSupervisedCli)(plan.command,plan.args,{cwd:temporary,env,
      beforeStart:async proof=>{evidence=proof;Object.assign(record,{port,evidence});journal();await options.beforeStart?.(proof);},onEvidence:proof=>{evidence=proof;record.evidence=proof;journal();options.onEvidence?.(proof);}});
    owned.completion.then(()=>{processFinished=true;});
    for(const stream of [owned.child.stdout,owned.child.stderr])stream.on('data',chunk=>{outputBytes+=chunk.length;if(outputBytes>4*1024*1024)stop();else options.onDiagnosticChunk?.(chunk);});
    owned.child.stdin.end();options.signal?.addEventListener('abort',abort,{once:true});if(options.signal?.aborted)abort();
    timer=setTimeout(stop,options.timeoutMs || 30000);
    const verify=async()=>{if(options.signal?.aborted)throw fail('operator_cancel');await (dependencies.listenerOwned || listenerOwned)(port,evidence);};
    const deadline=Date.now()+Math.min(LOCAL_SERVER_STARTUP_TIMEOUT_MS,options.timeoutMs || 30000);let models;
    while(Date.now()<deadline && !processFinished){
      if(options.signal?.aborted)throw fail('operator_cancel');
      try{await verify();models=normalizeLocalModels(await providerJson(baseUrl+'/models',{timeoutMs:1000}));break;}
      catch{await new Promise(resolve=>setTimeout(resolve,100));}
    }
    if(!models && Date.now()>=deadline)throw fail('provider_local_startup_timeout');
    const selected=models?.find(model=>model.id===config.model.id);
    if(!selected || selected.cloud)throw fail('provider_model_unavailable');
    // A declared adapter capability is verified by the first bounded Responses
    // request. Native metadata can veto cloud models and unsupported tools.
    let model={...selected,...config.model,source:'owned-local',cloud:false};
    try{model=ollamaModelMetadata(model,await providerJson(baseUrl.replace('/v1','')+'/api/show',{method:'POST',jsonBody:{model:model.id},timeoutMs:1000}));}catch{}
    try{model=lmStudioModelMetadata([model],await providerJson(baseUrl.replace('/v1','')+'/api/v1/models',{timeoutMs:1000}))[0];}catch{}
    if(model.cloud)throw fail('provider_local_cloud_model');
    model.tools=model.tools && config.model.tools;
    model.responses=model.responses && config.model.responses;
    model.contextTokens=Math.min(model.contextTokens || config.model.contextTokens,config.model.contextTokens);
    if(options.transport===DIRECT_AGENT_TRANSPORT && !model.tools)throw fail('provider_tools_unverified');
    if(!isLightweightTransport(options.transport)){
      const code=localCliCapabilityError(model);
      if(code)throw fail(code);
    }
    record.model=model;journal();
    return {baseUrl,port,model,identity:config.identity,verify,stop,close};
  }catch(error){unconfirmedStart=error.processTreeExited===false;const result=await close();error.processTreeExited=result.processTreeExited===true;throw error;}
}
