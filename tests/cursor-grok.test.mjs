import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readlinkSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {grokAccountMetadata} from '../scripts/cursor-grok/account.mjs';
import {GROK_VERSION,grokAccountHome} from '../scripts/cursor-grok/installation.mjs';
import {grokCatalogue,grokModelOptions,grokNotice,grokProfile,grokToolId,verifyGrokAgent} from '../scripts/cursor-grok/profile.mjs';
import {CursorProviderService} from '../scripts/cursor-grok/service.mjs';
import {openAcpClient} from '../scripts/lib/acp/client.mjs';
import {providerSettingsRequest} from '../scripts/lib/provider-settings-api.mjs';
import {isTaskChatTransport,PROVIDER_CONNECTOR_IDS} from '../scripts/lib/provider-profile.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const peer=fileURLToPath(new URL('./fixtures/task-chat-handoff/native-account-agent.mjs',import.meta.url));
const exact='grok-fixture-exact';
const models={currentModelId:'auto',availableModels:[{modelId:'auto',name:'Automatic'},{modelId:exact,name:'Fixture'}]};
const account=grokAccountMetadata({userEmail:'User@example.invalid',subscriptionTier:'Team'});

function directories(t){
  const parent=realpathSync(mkdtempSync(path.join(tmpdir(),'pritha-grok-test-')));
  const cwd=path.join(parent,'empty'),stateRoot=path.join(parent,'state');
  mkdirSync(cwd);mkdirSync(stateRoot);
  t.after(()=>rmSync(parent,{recursive:true,force:true}));
  return {root,stateRoot,cwd};
}

test('Cursor device sign-in shows instructions in an operator terminal without opening the native menu',
  {skip:process.platform!=='darwin'},t=>{
  const instance=directories(t);
  const command=path.join(instance.cwd,'grok');
  writeFileSync(command,`#!/bin/sh
[ "$*" = "--no-auto-update login --device-auth" ] || exit 2
if [ -t 0 ] || [ -t 1 ] || [ -t 2 ]; then exit 3; fi
echo "Fixture verification page"
echo "Fixture device instructions" >&2
`,{mode:0o700});
  const check=`
    import {grokAccountCommand} from './scripts/cursor-grok/account-command.mjs';
    const [root,stateRoot,command]=process.argv.slice(1);
    if(!process.stdout.isTTY)throw new Error('Expected an operator terminal');
    await grokAccountCommand({root,stateRoot},{command},{login:true});
    console.log('Device login completed');
  `;
  const output=execFileSync('/usr/bin/expect',['-f','-',process.execPath,'--input-type=module','-e',
    check,root,instance.stateRoot,command],{cwd:root,encoding:'utf8',timeout:20000,
    input:'spawn -noecho {*}$argv\nexpect eof\nexit [lindex [wait] 3]\n'});
  assert.match(output,/Fixture verification page/);
  assert.match(output,/Fixture device instructions/);
  assert.match(output,/Device login completed/);
});

test('Cursor checks the native account and billing source before discovering or handing off a model',async()=>{
  assert.equal(PROVIDER_CONNECTOR_IDS.length,8);
  assert.equal(isTaskChatTransport('cursor','grok-build'),true);
  assert.equal(isTaskChatTransport('cursor','antigravity-cli'),false);
  assert.equal(isTaskChatTransport('google','grok-build'),false);
  let current=account,probes=0;
  const service=new CursorProviderService({},{
    installation:()=>({version:GROK_VERSION}),profile:()=>({}),account:()=>current,
    probe:async()=>{probes++;return grokCatalogue(grokModelOptions({models}));}
  });
  const automatic=await service.pinConfiguration({});
  assert.deepEqual(automatic,{modelId:'auto',transport:'grok-build',credentialIdentity:account.identity});
  assert.equal((await service.pinConfiguration({modelId:exact})).modelId,exact);
  const ready=await service.snapshot({});
  assert.deepEqual(ready.billing,{source:'native-account',tier:'Team'});
  assert.equal(ready.model.label,'Model chosen by client');
  assert.equal(ready.model.selection,'automatic');
  assert.equal(JSON.stringify(ready).includes(account.identity),false);
  assert.equal(JSON.stringify(ready).includes('@'),false);
  assert.equal((await service.snapshot({modelId:'unavailable'})).capabilities.tools,false);
  current=grokAccountMetadata({userEmail:'other@example.invalid',subscriptionTier:'Team'});
  await assert.rejects(service.pinConfiguration(automatic),{code:'runtime_identity_mismatch'});
  current=grokAccountMetadata({userEmail:'user@example.invalid',subscriptionTier:'Personal'});
  await assert.rejects(service.pinConfiguration(automatic),{code:'runtime_identity_mismatch'});
  current=grokAccountMetadata({userEmail:'user@example.invalid',subscriptionTier:'Team',activeTeamId:'another-workspace'});
  await assert.rejects(service.pinConfiguration(automatic),{code:'runtime_identity_mismatch'});
  current=grokAccountMetadata({});
  assert.equal((await service.snapshot({})).status,'pending-auth');
  assert.equal(probes,1);
  const options={snapshot:()=>ready,status:()=>assert.fail(),save:()=>assert.fail()};
  const get=await providerSettingsRequest(new Request('http://localhost/status'),'cursor',options);
  assert.equal((await get.json()).credentials.source,'native-cli');
  const post=await providerSettingsRequest(new Request('http://localhost/status',{method:'POST',body:'{}'}),'cursor',options);
  assert.equal((await post.json()).error,'provider_credentials_not_applicable');
});

test('the pinned Grok launcher delegates only the supplied Pritha MCP tools',t=>{
  const instance=directories(t),command=path.join(instance.cwd,'grok');
  writeFileSync(command,`#!${process.execPath}
const args=process.argv.slice(2);
console.log(JSON.stringify(args.includes('about')?{userEmail:'User@example.invalid',subscriptionTier:'Team'}:args));
`,{mode:0o700});
  const launch=(...tools)=>spawnSync(process.execPath,[path.join(root,'scripts/cursor-grok/launch.mjs'),command,account.identity,exact,...tools],{encoding:'utf8'});
  const result=launch('mcp__pritha__run_command');
  assert.equal(result.status,0);
  assert.deepEqual(JSON.parse(result.stdout),['--no-auto-update','--no-memory','--no-subagents','--disable-web-search',
    '--tools','AskUserQuestion','--model',exact,'--allow','mcp__pritha__run_command','agent','stdio']);
  for(const name of ['use_tool','mcp__other__run_command','mcp__pritha__*']){
    const invalid=launch(name);
    assert.equal(invalid.status,77);
    assert.equal(invalid.stdout,'');
  }
});

test('Grok Build accepts the pinned peer and requires session-level evidence for an exact model',()=>{
  const init={_meta:{agentVersion:GROK_VERSION},authMethods:[{id:'grok.com'}],agentCapabilities:{loadSession:true,mcpCapabilities:{http:true}}};
  verifyGrokAgent(init);
  for(const change of [{_meta:{agentVersion:'other'}},{authMethods:[{id:'cached_token'}]},{agentCapabilities:{loadSession:true}}])
    assert.throws(()=>verifyGrokAgent({...init,...change}),{code:'cursor_acp_incompatible'});
  assert.throws(()=>grokModelOptions({},undefined,exact),{code:'acp_model_unconfirmed'});
  assert.throws(()=>grokModelOptions({models},undefined,exact),{code:'acp_model_unconfirmed'});
  const options=grokModelOptions({models:{...models,currentModelId:exact}},undefined,exact);
  assert.equal(grokCatalogue(options).selected,exact);
  assert.throws(()=>grokModelOptions({models},options),{code:'acp_model_unconfirmed'});
  assert.throws(()=>grokCatalogue([{...options[0],options:[{value:'auto'},{value:'auto'}]}]),{code:'acp_model_unconfirmed'});
  const tool=grokToolId('call\npart');
  assert.equal(tool,grokToolId('call\npart'));
  assert.ok(!tool.includes('\n'));
  assert.notEqual(tool,grokToolId(tool));
  assert.notEqual(tool,grokToolId('call\nother'));
  assert.equal(grokToolId('call\rpart'),null);
  assert.equal(grokToolId('legacy-call'),'legacy-call');
});

test('segment enrollment links only the enrolled native store and refuses a substituted link',t=>{
  const instance=directories(t),home=grokAccountHome(instance,true),dir=path.join(home,'.grok');
  mkdirSync(dir);
  const file=path.join(dir,'auth.json');
  writeFileSync(file,'fixture marker',{mode:0o600});
  const profile=grokProfile(instance,{command:process.execPath},account.identity,exact);
  for(const suffix of ['a','b']){
    const segment=path.join(instance.stateRoot,suffix);mkdirSync(segment);
    profile.prepareHome(segment);
    const link=path.join(segment,'.grok','auth.json');
    assert.equal(readlinkSync(link),file);
    rmSync(link);symlinkSync(path.join(segment,'other'),link);
    assert.throws(()=>profile.prepareHome(segment),{code:'cursor_account_unconfirmed'});
  }
});

test('Grok Build streams text, acknowledges cancellation and fences a later model change',{skip:process.platform!=='darwin'},async t=>{
  const instance=directories(t);
  const profile={id:'cursor-grok',accountId:account.identity,revision:GROK_VERSION,isolation:'cursor-grok',
    command:process.execPath,args:[peer,'cursor',exact],readOnlyRoots:[peer],providerNotice:grokNotice,sessionModelOptions:(r,c)=>grokModelOptions(r,c,exact)};
  const options={...instance,profile,modelId:exact,chatId:'cursor-test',segmentId:'grok-build',inspectAgent:verifyGrokAgent};
  const chunks=[];
  let client=await openAcpClient({...options,onUpdate:event=>{chunks.push(event.text);client.cancel();}});
  t.after(()=>client.close());
  const turn={turnId:'wait',phase:'task-chat',text:'Wait for cancellation'};
  const stopped=await client.prompt(turn);
  assert.deepEqual(chunks,['Waiting']);assert.equal(stopped.stopReason,'cancelled');
  const sessionId=client.sessionId;
  await client.close();
  client=await openAcpClient({...options,expectedSessionId:sessionId});
  assert.equal(client.restoration,'resume');
  assert.equal((await client.prompt(turn)).replayed,true);
  await assert.rejects(client.prompt({turnId:'drift',phase:'task-chat',text:'Report a changed session model'}),
    {code:'acp_reconciliation_required',reason:'acp_model_changed'});
});

test('a session bound to automatic selection runs and reopens with its routing choice intact',{skip:process.platform!=='darwin'},async t=>{
  const instance=directories(t);
  const profile={id:'cursor-grok',accountId:account.identity,revision:GROK_VERSION,isolation:'cursor-grok',command:process.execPath,
    args:[peer,'cursor','auto'],readOnlyRoots:[peer],providerNotice:grokNotice,sessionModelOptions:(r,c)=>grokModelOptions(r,c,'auto')};
  const options={...instance,profile,modelId:'auto',chatId:'automatic',segmentId:'grok-build',inspectAgent:verifyGrokAgent};
  let client=await openAcpClient(options);
  t.after(()=>client.close());
  const turn={turnId:'auto-request',phase:'task-chat',text:'Use automatic selection'};
  assert.equal((await client.prompt(turn)).text,'Automatic selection active.');
  const expectedSessionId=client.sessionId;
  await client.close();
  client=await openAcpClient({...options,expectedSessionId});
  assert.equal((await client.prompt(turn)).replayed,true);
});

test('Cursor streams progress and replays just its completed response after a tool call',{skip:process.platform!=='darwin'},async t=>{
  const instance=directories(t),chunks=[];
  const profile={id:'cursor-grok',accountId:account.identity,revision:GROK_VERSION,isolation:'cursor-grok',
    command:process.execPath,args:[peer,'cursor',exact],readOnlyRoots:[peer],providerNotice:grokNotice,normalizeToolId:grokToolId,
    sessionModelOptions:(r,c)=>grokModelOptions(r,c,exact)};
  const client=await openAcpClient({...instance,profile,modelId:exact,chatId:'final-response',segmentId:'grok-build',onUpdate:e=>chunks.push(e.text)});
  try{
    const turn={turnId:'one',phase:'task',text:'Return the final tool response'};
    const receipt=await client.prompt(turn);
    assert.deepEqual(JSON.parse(receipt.text),{message:'done'});
    assert.deepEqual(await client.prompt(turn),{...receipt,replayed:true});
    assert.deepEqual(chunks,['Checking the fixture.','{"message":','"done"}']);
  }finally{await client.close();}
});

test('Cursor connection notifications preserve the exact model and session binding',{skip:process.platform!=='darwin'},async t=>{
  const instance=directories(t);
  const profile={id:'cursor-grok',accountId:account.identity,revision:GROK_VERSION,isolation:'cursor-grok',
    command:process.execPath,args:[peer,'cursor',exact],readOnlyRoots:[peer],providerNotice:grokNotice,
    sessionModelOptions:(r,c)=>grokModelOptions(r,c,exact)};
  for(const [text,reason] of [
    ['Report a connection-level model change','acp_model_changed'],
    ['Report a queue update for a different session','acp_session_changed']
  ]){
    const client=await openAcpClient({...instance,profile,modelId:exact,chatId:reason,segmentId:'grok-build'});
    try {
      await assert.rejects(client.prompt({turnId:'one',phase:'task',text}),{code:'acp_reconciliation_required',reason});
    } finally {await client.close();}
  }
});
