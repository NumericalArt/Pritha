import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {request} from 'node:http';
import {connect,createServer} from 'node:net';
import {listenGoogleAccountTunnel,listenNativeProviderTunnel} from '../scripts/claude/native-tunnel.mjs';
import {accountIdentity} from '../scripts/google-antigravity/account.mjs';
import {googleModels,googleProfile,verifyGoogleAgent} from '../scripts/google-antigravity/profile.mjs';
import {GoogleProviderService} from '../scripts/google-antigravity/service.mjs';
import {linuxProfile} from '../scripts/google-antigravity/linux-profile.mjs';
import {guestCommand} from '../scripts/google-antigravity/linux-transport.mjs';
import {providerSettingsRequest} from '../scripts/lib/provider-settings-api.mjs';

const identity='a'.repeat(64);
const catalog={models:[{id:'gemini-fixture',label:'Fixture',efforts:['default']}],selected:'gemini-fixture'};

test('only the Google account tunnel admits the exact userinfo host on port 443',async t=>{
  const upstream=createServer(socket=>socket.resume());
  const tunnels=[];
  t.after(async()=>{
    await Promise.all(tunnels.map(tunnel=>tunnel.close()));
    await new Promise(resolve=>upstream.close(resolve));
  });
  upstream.listen(0,'127.0.0.1');
  await once(upstream,'listening');
  const resolved=[];
  const options={
    lookupImpl:async host=>{resolved.push(host);return [{family:4,address:'93.184.216.34'}];},
    connectImpl:()=>connect({host:'127.0.0.1',port:upstream.address().port}),
  };
  const account=await listenGoogleAccountTunnel(options);
  tunnels.push(account);
  const runtime=await listenNativeProviderTunnel('google',options);
  tunnels.push(runtime);
  const claude=await listenNativeProviderTunnel('claude',options);
  tunnels.push(claude);
  async function connectStatus(tunnel,authority){
    const req=request({host:'127.0.0.1',port:tunnel.port,method:'CONNECT',path:authority,agent:false});
    const connected=once(req,'connect');
    req.end();
    const [response,socket]=await connected;
    socket.destroy();
    return response.statusCode;
  }
  assert.equal(await connectStatus(account,'www.googleapis.com:443'),200);
  assert.equal(await connectStatus(account,'oauth2.googleapis.com:443'),200);
  for(const scope of [runtime,claude])assert.equal(await connectStatus(scope,'www.googleapis.com:443'),403);
  for(const authority of ['drive.googleapis.com:443','www.googleapis.com.example.invalid:443','www.googleapis.com:80']){
    assert.equal(await connectStatus(account,authority),403);
  }
  assert.deepEqual(resolved,['www.googleapis.com','oauth2.googleapis.com']);
});

function service(){
  const connection={signedIn:true,identity};
  const subject=new GoogleProviderService({},{account:()=>connection,installation:()=>({version:'1.6.2'})});
  let probes=0;
  subject.catalogue=async()=>{probes++;return catalog;};
  return {subject,connection,probes:()=>probes};
}
test('Google settings keep an unavailable saved model editable and never publish an account identity',async()=>{
  const {subject}=service();
  const view=await subject.snapshot({modelId:'retired'});
  assert.equal(view.status,'configured');assert.equal(view.error.code,'provider_model_unavailable');
  assert.deepEqual(view.models,catalog.models);assert.equal(view.capabilities.tools,false);
  assert.equal(JSON.stringify(view).includes(identity),false);
  await assert.rejects(subject.require({modelId:'retired'}),{code:'provider_model_unavailable'});
  const selected=await subject.pinConfiguration({reasoningEffort:'default'});
  assert.deepEqual(selected,{reasoningEffort:'default',modelId:'gemini-fixture',transport:'antigravity-cli',credentialIdentity:identity});
});
test('unsigned, unknown and changed Google accounts cannot discover a model for a bound thread',async()=>{
  const {subject,connection,probes}=service();
  connection.signedIn=false;
  assert.equal((await subject.snapshot({})).status,'pending-auth');
  connection.signedIn=true;connection.identity=null;
  await assert.rejects(subject.pinConfiguration({}),{code:'google_account_unconfirmed'});
  connection.identity='b'.repeat(64);
  await assert.rejects(subject.pinConfiguration({credentialIdentity:identity}),{code:'runtime_identity_mismatch'});
  assert.equal(probes(),0);
  assert.equal(accountIdentity('signed in'),null);
  assert.equal(accountIdentity('For help see support@example.invalid'),null);
  assert.equal(accountIdentity('Signed in as A@example.invalid'),accountIdentity('Account: a@EXAMPLE.invalid'));
  assert.equal(accountIdentity('Account: a@example.invalid\nAccount: b@example.invalid'),null);
});
test('Google checks exact model IDs and the signed peer before offering a tool route',()=>{
  const model={category:'model',type:'select',id:'models',currentValue:'auto',options:[{value:'auto',name:'Automatic'},{options:[{value:'gemini-fixture',name:'Fixture'}]}]};
  assert.deepEqual(googleModels([model]),{models:catalog.models,selected:null});
  assert.throws(()=>googleModels([{...model,options:[{value:'x'},{value:'x'}]}]),{code:'acp_model_unconfirmed'});
  assert.throws(()=>verifyGoogleAgent({agentInfo:{name:'Unknown'}}),{code:'google_acp_incompatible'});
  const profile=googleProfile({command:'/fixture/agy'},identity);
  assert.equal(profile.classifyError('session/new',{code:-32603,message:'language server failed to start: listen tcp 127.0.0.1:0: bind: operation not permitted'}),'google_acp_ipc_unavailable');
  assert.equal(profile.classifyError('session/prompt',{code:-32603,message:'listen tcp'}),undefined);
});
test('Linux ACP accepts only the host-provided loopback ports and pinned personal account',()=>{
  const linux={executor:'linux',paths:{}};
  assert.throws(()=>linuxProfile(linux,'diagnostic'),{code:'google_account_unconfirmed'});
  const args=guestCommand({mode:'acp',segment:identity,expected:identity,proxy:3001,mcp:3002});
  assert.equal(args.filter(x=>x==='-R').length,2);
  assert.match(args.find(x=>x.includes('-proxy:')),/^\/tmp\/pritha-google-[a-f0-9]{32}-proxy:127\.0\.0\.1:3001$/);
  for(const key of [{proxy:65536},{mcp:3001},{expected:'diagnostic'},{segment:'../other'}])
    assert.throws(()=>guestCommand({mode:'acp',segment:identity,expected:identity,proxy:3001,...key}),{code:'google_linux_control_invalid'});
});
test('the public Google settings route reports native sign-in and rejects an API key',async()=>{
  const options={snapshot:()=>({connectorId:'google'}),status:()=>assert.fail('native credentials must remain private'),save:()=>assert.fail('no key for this transport')};
  const get=await providerSettingsRequest(new Request('http://localhost/status'),'google',options);
  assert.equal((await get.json()).credentials.source,'native-cli');
  const post=await providerSettingsRequest(new Request('http://localhost/status',{method:'POST',body:'{}'}),'google',options);
  assert.equal((await post.json()).error,'provider_credentials_not_applicable');
});
