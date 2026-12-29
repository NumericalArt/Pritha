import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,readFileSync,chmodSync,symlinkSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {spawnSync} from 'node:child_process';
import {saveLocalServerConfiguration,addLocalServerConfiguration,validateLocalServerConfiguration,readLocalServerConfiguration,readLocalChildServer,startOwnedLocalServer,inspectOwnedLocalServer} from '../scripts/openai-compatible/owned-local-server.mjs';
import {changeLocalAlternative,moveLocalPrimary} from '../scripts/openai-compatible/local-server-registry.mjs';
import {CompatibleProviderService} from '../scripts/openai-compatible/provider-service.mjs';
import {OMLX_MODEL,omlxConfiguration,verifyOmlxInstallation} from '../scripts/openai-compatible/omlx-local.mjs';

test('oMLX signature verification yields to its caller and rejects an unsigned installation',async t=>{
  const {assets,preset}=fixture(t);
  const app=path.join(assets,'oMLX.app'),modelDir=path.join(assets,OMLX_MODEL),manifest=path.join(assets,'manifest.json');
  mkdirSync(app);mkdirSync(modelDir);writeFileSync(manifest,'{}');
  const config=omlxConfiguration({app,modelDir,manifest,endpoint:preset.baseUrl});
  const events=[];
  const verification=verifyOmlxInstallation(config).catch(error=>{events.push('refused');throw error;});
  queueMicrotask(()=>events.push('caller continued'));
  await assert.rejects(verification,{code:'provider_local_installation_changed'});
  assert.deepEqual(events,['caller continued','refused']);
});

function fixture(t){const directory=mkdtempSync(path.join(os.tmpdir(),'pritha-owned-local-')),stateRoot=path.join(directory,'state'),assets=path.join(directory,'assets');mkdirSync(stateRoot);mkdirSync(assets);t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const options={root:process.cwd(),stateRoot},preset={baseUrl:'http://127.0.0.1:1234/v1',modelId:'fixture-local'},value={schema:1,endpoint:preset.baseUrl,command:process.execPath,args:[path.join(assets,'server.mjs'),'{port}'],readRoots:[assets],model:{id:preset.modelId,tools:true,responses:true,contextTokens:32768,outputTokens:4096,efforts:['default']}};
  return {directory,assets,options,preset,value,save:()=>saveLocalServerConfiguration(options,value),read:()=>readLocalServerConfiguration(options,preset)};
}
test('Local configuration pins a private binary/model/endpoint and rejects secrets, aliases and symlinks',t=>{
  const f=fixture(t);f.save();assert.match(f.read().identity,/^[a-f0-9]{64}$/);
  assert.throws(()=>readLocalServerConfiguration(f.options,{...f.preset,modelId:'other'}),{code:'provider_local_configuration_mismatch'});
  for(const bad of [{...f.value,environment:{OPENAI_API_KEY:'canary'}},{...f.value,endpoint:'https://example.org/v1'},{...f.value,readRoots:['/']},{...f.value,model:{...f.value.model,id:'model:cloud'}},{...f.value,commandSha256:'0'.repeat(64)}])assert.throws(()=>saveLocalServerConfiguration(f.options,bad));
  const file=path.join(f.options.stateRoot,'local-runtime','server.json');chmodSync(file,0o644);assert.throws(f.read);rmSync(file);symlinkSync(path.join(f.assets,'missing'),file);assert.throws(f.read);
});

test('Local configure CLI writes only the instance state selected in checkout configuration',t=>{
  const f=fixture(t),source=path.join(f.directory,'source');mkdirSync(source);
  writeFileSync(path.join(source,'.env.local'),`PRITHA_STATE_ROOT=${f.options.stateRoot}\n`);
  const manifest=path.join(f.directory,'manifest.json');writeFileSync(manifest,JSON.stringify(f.value));
  const result=spawnSync(process.execPath,[path.resolve('scripts/local-provider.mjs'),'configure','--file',manifest],{cwd:source,env:{PATH:process.env.PATH,HOME:os.tmpdir(),PRITHA_ROOT:source},encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);assert.equal(JSON.parse(result.stdout).configured,true);
  assert.equal(readLocalServerConfiguration({...f.options,root:source},f.preset).model.id,'fixture-local');
  assert.throws(()=>readFileSync(path.join(source,'local-runtime/server.json')),{code:'ENOENT'});
});

test('model selection, rollback and retirement preserve the primary identity and fence disabled or stale pins',async t=>{
  const f=fixture(t);f.save();
  const primary=f.read(), primaryFile=path.join(f.options.stateRoot,'local-runtime','server.json'),original=readFileSync(primaryFile);
  const alt={...f.value,model:{...f.value.model,id:'second-local',responses:false}};
  const change=action=>changeLocalAlternative(f.options,alt.model.id,action);
  const move=action=>moveLocalPrimary(f.options,primary.model.id,action,validateLocalServerConfiguration);
  await addLocalServerConfiguration(f.options,alt);
  assert.deepEqual(readFileSync(primaryFile),original);assert.equal(readLocalChildServer(f.options).identity,primary.identity);
  assert.throws(()=>change('forget'),{code:'provider_local_disable_first'});
  const first={...f.preset,transport:'chat-completions-tools'},second={...first,modelId:alt.model.id};
  const pinned=readLocalServerConfiguration(f.options,second);
  assert.throws(()=>readLocalServerConfiguration(f.options,{...second,baseUrl:'http://127.0.0.1:1235/v1'}),{code:'provider_local_configuration_mismatch'});
  const service=new CompatibleProviderService({...f.options,connectorId:'local',probeSandbox:()=>true,inspectLocalServer:async()=>null,
    startLocalServer:async(_options,config)=>({model:{...config.model,inputModalities:['text']},close:async()=>({processTreeExited:true})})});
  const choices=async()=>{const result=await service.require(first);return result.models.map(row=>row.id);};
  assert.deepEqual(await choices(),[primary.model.id,alt.model.id]);
  change('disable');assert.deepEqual(await choices(),[primary.model.id]);
  assert.equal((await service.snapshot({...second,directConnection:pinned.identity})).error.code,'provider_local_model_disabled');
  await assert.rejects(startOwnedLocalServer(f.options,pinned),{code:'provider_local_model_disabled'});
  change('enable');assert.equal(readLocalServerConfiguration(f.options,second).identity,pinned.identity);
  const lease=path.join(f.options.stateRoot,'local-runtime','active.json');writeFileSync(lease,'{}',{mode:0o600});
  assert.throws(()=>change('disable'),{code:'provider_local_busy'});assert.throws(()=>move('retire-primary'),{code:'provider_local_busy'});rmSync(lease);
  move('retire-primary');assert.equal(readLocalChildServer(f.options).model.id,alt.model.id);
  await assert.rejects(startOwnedLocalServer(f.options,primary),{code:'provider_local_configuration_mismatch'});
  move('restore-primary');assert.deepEqual(readFileSync(primaryFile),original);
  assert.equal(f.read().identity,primary.identity);
  change('disable');change('forget');assert.deepEqual(await choices(),[primary.model.id]);
  assert.throws(()=>readLocalServerConfiguration(f.options,second),{code:'provider_local_configuration_mismatch'});
});
test('owned model server has one exact port, no remote/foreign-loopback access or parent credentials and dies with its lease',{skip:process.platform!=='darwin'},async t=>{
  const f=fixture(t);let forbiddenHits=0;const forbidden=createServer((_req,res)=>{forbiddenHits++;res.end('ESCAPED');});forbidden.listen(0,'127.0.0.1');await once(forbidden,'listening');t.after(()=>new Promise(resolve=>forbidden.close(resolve)));
  const secret=path.join(f.directory,'private-canary');writeFileSync(secret,'PRIVATE_CANARY');
  writeFileSync(f.value.args[0],`import {createServer} from 'node:http';import fs from 'node:fs';
const status={};for(const [name,url] of Object.entries({foreign:'http://127.0.0.1:${forbidden.address().port}',remote:'http://192.0.2.1:80'})){try{await fetch(url,{signal:AbortSignal.timeout(700)});status[name]='ESCAPED';}catch{status[name]='denied';}}
try{fs.readFileSync(${JSON.stringify(secret)});status.file='ESCAPED';}catch{status.file='denied';}
status.credentials=Object.keys(process.env).filter(key=>/API_KEY|TOKEN|AUTH|NODE_OPTIONS/i.test(key));status.offline=process.env.HF_HUB_OFFLINE;
const server=createServer((req,res)=>{res.setHeader('content-type','application/json');if(req.url==='/v1/models')res.end(JSON.stringify({data:[{id:'fixture-local'}]}));else if(req.url==='/proof')res.end(JSON.stringify(status));else{res.statusCode=404;res.end('{}');}});server.listen(Number(process.argv[2]),'127.0.0.1');`);
  f.save();let diagnostic='';const config=f.read(),server=await startOwnedLocalServer({...f.options,timeoutMs:20000,onDiagnosticChunk:chunk=>diagnostic+=chunk},config).catch(error=>{assert.fail(error.code+': '+diagnostic.slice(-1800));});t.after(()=>server.close());
  const proof=await(await fetch(server.baseUrl.replace('/v1','')+'/proof')).json();assert.deepEqual(proof,{foreign:'denied',remote:'denied',file:'denied',credentials:[],offline:'1'});assert.equal(forbiddenHits,0);
  assert.equal((await inspectOwnedLocalServer(f.options,config)).id,'fixture-local');
  const service=new CompatibleProviderService({...f.options,connectorId:'local',privateRoot:path.join(f.options.stateRoot,'task-chat'),probeCli:async()=>({available:true,version:'0.153.0'}),probeSandbox:()=>true,readCredential:()=>{assert.fail('Local must not inspect credentials');}});
  const ready=await service.snapshot({...f.preset,reasoningEffort:'default'});assert.equal(ready.status,'ready');assert.equal(ready.capabilities.offline,true);assert.equal(ready.models[0].id,'fixture-local');
  const secondId='second-local';
  await addLocalServerConfiguration(f.options,{...f.value,model:{...f.value.model,id:secondId}});
  const secondPreset={...f.preset,modelId:secondId,transport:'chat-completions-tools'};
  await assert.rejects(inspectOwnedLocalServer(f.options,readLocalServerConfiguration(f.options,secondPreset)),{code:'provider_local_busy'});
  await assert.rejects(service.require(secondPreset),{code:'provider_slots_full'});
  await assert.rejects(startOwnedLocalServer(f.options,config),{code:'provider_local_process_unverified'});
  const receipt=JSON.parse(readFileSync(path.join(f.options.stateRoot,'local-runtime','active.json'),'utf8'));assert.equal(receipt.model.id,'fixture-local');assert(receipt.evidence.session>0);
  const exited=await server.close();assert.equal(exited.processTreeExited,true);assert.equal(await inspectOwnedLocalServer(f.options,config),null);
  await assert.rejects(fetch(server.baseUrl+'/models'));assert.equal(forbiddenHits,0);
  writeFileSync(path.join(f.options.stateRoot,'local-runtime','active.json'),JSON.stringify({identity:config.identity,ownerPid:999999,evidence:{coverage:'unknown'}}),{mode:0o600});
  await assert.rejects(startOwnedLocalServer(f.options,config),{code:'provider_local_process_unverified'});
});
test('an unconfirmed supervisor start retains its receipt and never reports a confirmed exit',async t=>{
  const f=fixture(t);writeFileSync(f.value.args[0],'// fixture');f.save();const config=f.read();
  await assert.rejects(startOwnedLocalServer(f.options,config,{prepareSandbox:()=>({command:process.execPath,args:[]}),spawnSupervised:async(_command,_args,options)=>{
    await options.beforeStart({version:1,session:999999,coverage:'unknown',escaped:[]});throw Object.assign(new Error('fixture'),{processTreeExited:false});
  }}),error=>error.processTreeExited===false);
  const receipt=JSON.parse(readFileSync(path.join(f.options.stateRoot,'local-runtime','active.json'),'utf8'));assert.equal(receipt.evidence.coverage,'unknown');
  await assert.rejects(startOwnedLocalServer(f.options,config),{code:'provider_local_process_unverified'});
});

function delayedModel(f,delay){
  writeFileSync(f.value.args[0],`import {createServer} from 'node:http';
const readyAt=Date.now()+${delay};
createServer((req,res)=>{res.setHeader('content-type','application/json');
if(req.url!=='/v1/models'){res.statusCode=404;res.end('{}');return;}
if(Date.now()<readyAt){res.statusCode=503;res.end('{"error":"Loading model"}');return;}
res.end(JSON.stringify({data:[{id:'fixture-local'}]}));}).listen(Number(process.argv[2]),'127.0.0.1');`);
  f.save();return f.read();
}

test('readiness after an interrupted metadata probe can reclaim only a confirmed exit',{skip:process.platform!=='darwin'},async t=>{
  const f=fixture(t),config=delayedModel(f,0);
  const options={...f.options,metadataProbe:true,transport:'chat-completions'};
  const server=await startOwnedLocalServer(options,config);
  t.after(()=>server.close());
  const file=path.join(f.options.stateRoot,'local-runtime','active.json');
  const saved=JSON.parse(readFileSync(file,'utf8'));
  assert.equal((await server.close()).processTreeExited,true);
  // Model a previous UI process using the identity of the now-exited test process.
  const interrupted={...saved,ownerPid:saved.evidence.session,ownerStarted:saved.evidence.leaderStarted};
  delete interrupted.model;
  const saveLease=receipt=>writeFileSync(file,JSON.stringify(receipt),{mode:0o600});
  saveLease({...interrupted,evidence:{...saved.evidence,coverage:'unknown'}});
  await assert.rejects(inspectOwnedLocalServer(options,config),{code:'provider_local_process_unverified'});
  await assert.rejects(startOwnedLocalServer(options,config),{code:'provider_local_process_unverified'});
  saveLease(interrupted);
  assert.equal(await inspectOwnedLocalServer(options,config),null);
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')),interrupted);
  const service=new CompatibleProviderService({...f.options,connectorId:'local',probeSandbox:()=>true});
  const ready=await service.require({...f.preset,transport:options.transport});
  assert.equal(ready.models[0].id,config.model.id);
  assert.equal(await inspectOwnedLocalServer(options,config),null);
});

test('a slow owned model can finish loading after ten seconds without losing its isolation lease',{skip:process.platform!=='darwin',timeout:45000},async t=>{
  const f=fixture(t),config=delayedModel(f,11000);
  const starting=startOwnedLocalServer({...f.options,timeoutMs:30000},config);
  // While the model loads, its lease says "starting", never "unverified" (2026-11-15).
  await new Promise(resolve=>setTimeout(resolve,2000));
  await assert.rejects(inspectOwnedLocalServer(f.options,config),{code:'provider_local_starting'});
  const server=await starting;t.after(()=>server.close());
  assert.equal(server.model.id,'fixture-local');
  assert.equal((await inspectOwnedLocalServer(f.options,config)).id,'fixture-local');
  assert.equal((await server.close()).processTreeExited,true);
  assert.equal(await inspectOwnedLocalServer(f.options,config),null);
});

test('a shorter attempt deadline still stops a loading model and removes only its confirmed lease',{skip:process.platform!=='darwin',timeout:15000},async t=>{
  const f=fixture(t),config=delayedModel(f,11000);
  await assert.rejects(startOwnedLocalServer({...f.options,timeoutMs:1000},config),error=>error.code==='provider_local_startup_timeout' && error.processTreeExited===true);
  assert.equal(await inspectOwnedLocalServer(f.options,config),null);
});

test('a chat-only model can wait for a live metadata probe to release its verified server',{skip:process.platform!=='darwin',timeout:45000},async t=>{
  const f=fixture(t);
  Object.assign(f.value.model,{contextTokens:2048,outputTokens:256,tools:false,responses:false});
  const config=delayedModel(f,0);
  const probe=await startOwnedLocalServer({...f.options,transport:'chat-completions',metadataProbe:true},config);
  t.after(()=>probe.close());
  const closing=new Promise(resolve=>setTimeout(resolve,300)).then(()=>probe.close());
  const task=await startOwnedLocalServer({...f.options,transport:'chat-completions'},config);
  t.after(()=>task.close());
  assert.equal((await closing).processTreeExited,true);
  assert.equal(task.model.tools,false);assert.equal(task.model.contextTokens,2048);
  assert.equal((await task.close()).processTreeExited,true);
  await assert.rejects(startOwnedLocalServer({...f.options,transport:'chat-completions-tools'},config),{code:'provider_tools_unverified'});
  assert.equal(await inspectOwnedLocalServer(f.options,config),null);
});
