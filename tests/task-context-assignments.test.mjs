import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {RuntimeSettingsStore,providerSettingsSnapshot} from '../scripts/lib/runtime-settings-store.mjs';
import {ContextSummaryTransport} from '../scripts/lib/context-summary-transport.mjs';
import * as assignments from '../scripts/lib/task-assignments.mjs';
import * as textRoutes from '../scripts/lib/assistant-text-routes.mjs';
import * as assistant from '../scripts/lib/pritha-assistant.mjs';
import * as profile from '../scripts/lib/provider-profile.mjs';
import * as input from '../scripts/lib/provider-settings-api.mjs';
import * as conversations from '../scripts/lib/task-conversations.mjs';
import {load} from './helpers/task-chat-gateway.mjs';

const route={connectorId:'neuraldeep',transport:'chat-completions',modelId:'text-fixture',maxInputBytes:2048,maxOutputTokens:128};
const one={project:'a'.repeat(64),actor:'b'.repeat(64),chat:'chat_a'};
const two={...one,chat:'chat_b'}, other={...one,project:'c'.repeat(64)};
const dialogue='Keep the one-field JSON response.';

function fixture(t) {
  const root=mkdtempSync(path.join(tmpdir(),'pritha-consent-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const store=new RuntimeSettingsStore(path.join(root,'private','runtime.json'),{allowedRoot:root});
  const terms={mode:'subscription',tier:'test',price:null}, key={value:'TEST_CREDENTIAL_ONLY'},calls=[];
  const options={root,stateRoot:root,privateRoot:path.join(root,'private'),readCredential:()=>key.value,
    catalog:async()=>({status:'ready',billing:terms,models:[{id:route.modelId,available:true,contextTokens:32768,outputTokens:8192}]}),
    fetchImpl:async(url,request)=>{
      const body=JSON.parse(request.body);
      assert.equal(url,'https://api.neuraldeep.ru/v1/chat/completions');
      assert.deepEqual(Object.keys(body).sort(),['max_tokens','messages','model','stream']);
      assert.equal(body.messages.length,2);
      assert.deepEqual(body.messages.map(m=>m.role),['system','user']);
      calls.push(body);
      return Response.json({model:route.modelId,choices:[{message:{role:'assistant',content:'One JSON field.'},finish_reason:'stop'}],
        usage:{prompt_tokens:20,completion_tokens:5,total_tokens:25}});
    }};
  const svc=new ContextSummaryTransport(options);
  const rev=()=>store.read().providerSettingsRevision??0;
  const evidence=()=>svc.evidence(route);
  const setSummary=async(r=route)=>assignments.saveAssignment(store,one,{expectedRevision:rev(),function:'context.summary',route:r},await svc.evidence(r));
  const rule=async(scope,level,mode)=>assignments.saveConsent(store,scope,{expectedRevision:rev(),level,mode},mode==='automatic'?await evidence():undefined);
  const view=scope=>assignments.assignmentView(store.read(),scope);
  return {root,store,svc,rev,rule,view,setSummary,evidence,calls,key,options,terms};
}

test('project remembers approval for the exact isolated model and another thread can require its own confirmation',async t=>{
  const h=fixture(t);await h.setSummary();await h.rule(one,'project','remember');
  const review=await h.svc.review(h.store,one,dialogue);
  assert.equal(review.requiresConfirmation,true);
  await assert.rejects(h.svc.send(h.store,one,dialogue,review),{code:'context_confirmation_required'});
  assert.equal(h.calls.length,0);
  const result=await h.svc.send(h.store,one,dialogue,{...review,confirm:true});
  assert.equal(result.content[0].text,'One JSON field.');
  assert.equal(h.calls[0].messages.at(-1).content,dialogue);
  assert.equal(h.view(two).effective.source,'project');
  assert.equal((await h.svc.review(h.store,two,dialogue)).requiresConfirmation,false);
  assert.equal((await h.svc.review(h.store,other,dialogue)).requiresConfirmation,true);
  assert.equal((await h.svc.review(h.store,{...two,actor:'e'.repeat(64)},dialogue)).requiresConfirmation,true);
  await h.rule(one,'thread','ask');
  assert.equal((await h.svc.review(h.store,one,dialogue)).requiresConfirmation,true);
  const sibling=await h.svc.review(h.store,two,dialogue);
  assert.equal(sibling.requiresConfirmation,false);
  await h.svc.send(h.store,two,dialogue,sibling);
  await h.rule(one,'thread','inherit');
  const reopened=new RuntimeSettingsStore(h.store.file,{allowedRoot:h.root});
  assert.equal((await h.svc.review(reopened,one,dialogue)).requiresConfirmation,false);
  assert.equal(h.view(one).effective.source,'project');
  assert.equal(h.calls.length,2);
});

test('second-window revocation between review and dispatch wins and stale drafts cannot overwrite it',async t=>{
  const h=fixture(t);await h.setSummary();await h.rule(one,'project','automatic');
  const before=await h.svc.review(h.store,one,dialogue);
  assert.equal(before.requiresConfirmation,false);
  const latest=h.options.catalog;
  h.options.catalog=async id=>{await h.rule(one,'project','deny');return latest(id);};
  await assert.rejects(h.svc.send(h.store,one,dialogue,before),{code:'context_review_conflict'});
  h.options.catalog=latest;
  assert.throws(()=>assignments.saveConsent(h.store,one,{expectedRevision:before.revision,level:'thread',mode:'ask'}),{code:'provider_settings_revision_conflict'});
  await h.rule(one,'thread','ask');
  assert.equal(h.view(one).effective.source,'project');
  await assert.rejects(h.svc.review(h.store,one,dialogue),{code:'context_transfer_denied'});
  assert.equal(h.calls.length,0);
});

test('changing account, model terms, input or limits invalidates a reviewed transfer',async t=>{
  const h=fixture(t);await h.setSummary();await h.rule(one,'thread','automatic');
  const review=await h.svc.review(h.store,one,dialogue);
  await assert.rejects(h.svc.send(h.store,one,dialogue+' changed',review),{code:'context_review_conflict'});
  await assert.rejects(h.svc.send(h.store,two,dialogue,{...review,confirm:true}),{code:'context_review_conflict'});
  h.key.value='OTHER_TEST_KEY';
  await assert.rejects(h.svc.send(h.store,one,dialogue,review),{code:'context_review_conflict'});
  h.key.value='TEST_CREDENTIAL_ONLY';h.terms.tier='changed';
  await assert.rejects(h.svc.review(h.store,one,dialogue),{code:'context_review_conflict'});
  h.terms.tier='test';
  await h.setSummary({...route,maxOutputTokens:256});
  assert.equal((await h.svc.review(h.store,one,dialogue)).requiresConfirmation,true);
  assert.equal(h.view(one).destinationApproved,false);
  await assert.rejects(h.svc.send(h.store,one,dialogue,{...review,confirm:true}),{code:'context_review_conflict'});
  assert.equal(h.calls.length,0);
});

test('unassigned or unknown project, oversized dialogue and unverified transports stop before inference',async t=>{
  const h=fixture(t);
  await assert.rejects(h.svc.review(h.store,one,dialogue),{code:'summary_assignment_missing'});
  await h.setSummary();
  for(const scope of [{...one,project:null},{...one,chat:null}])
    await assert.rejects(h.svc.review(h.store,scope,dialogue),{code:'context_project_unknown'});
  assert.throws(()=>assignments.saveConsent(h.store,one,{expectedRevision:h.rev(),level:'thread',mode:'ask',projectId:other.project}),{code:'context_consent_invalid'});
  await assert.rejects(h.svc.review(h.store,one,'я'.repeat(1025)),{code:'summary_input_limit'});
  for(const change of [{connectorId:'codex'},{transport:'codex-cli'},{baseUrl:'https://fixture.invalid'},{maxOutputTokens:0}])
    assert.throws(()=>assignments.summaryAssignment({...route,...change}),{code:'summary_assignment_invalid'});
  const redacted=dialogue+' Authorization: Bearer syntheticFakeCredentialExample';
  const review=await h.svc.review(h.store,one,redacted);
  await h.svc.send(h.store,one,redacted,{...review,confirm:true});
  await assert.rejects(h.svc.send(h.store,one,redacted,{...review,confirm:true}),{code:'context_review_conflict'});
  assert.equal((await h.svc.review(h.store,one,redacted)).requiresConfirmation,true);
  assert.equal(h.calls.length,1);
  assert.match(h.calls[0].messages.at(-1).content,/REDACTED/);
  assert.doesNotMatch(JSON.stringify(h.calls),/syntheticFakeCredentialExample|TEST_CREDENTIAL_ONLY/);
});

test('settings and thread HTTP routes use host project bindings, revision checks and independent task routes',async t=>{
  const h=fixture(t);
  const gateway={runtimeStatus:async(_id,selection)=>({availability:'ready',connectorId:selection.connectorId,selected:{modelId:'task-exact'},models:[{id:'task-exact'}]}),
    contextConsentProject:async chat=>chat==='chat_unknown'?null:chat==='chat_other'?other.project:conversations.conversationWorkspace(h.root,h.root).project};
  const server=load('../settings/task-assignments-server',{
    '../realtime/pritha-runtime':{nativeVoiceTaskTransportAvailable:async transport=>transport==='codex-cli'},
    '../../../../../scripts/lib/assistant-text-routes.mjs':textRoutes,'../../../../../scripts/lib/pritha-assistant.mjs':assistant,
    './assistant-connection-server':{assistantConnectionOptions:()=>({stateRoot:h.root,settingsKey:()=>'fixture-key',
      listModels:async()=>[{id:'help-first'},{id:'help-selected'}]})},
    '../../../../../scripts/lib/task-assignments.mjs':assignments,'../../../../../scripts/lib/task-conversations.mjs':conversations,
    '../../../../../scripts/lib/context-summary-transport.mjs':{ContextSummaryTransport:class {constructor(){return h.svc;}}},
    '../../../../../scripts/lib/provider-settings-api.mjs':input,'../codex-chat/gateway':{getCodexChatGateway:()=>gateway},
    '../pritha-paths':{resolvePrithaRoot:()=>h.root,resolvePrithaStateRoot:()=>h.root,resolvePrithaStatePath:()=>h.root},'./provider-profile':profile,
    './provider-settings-server':{providerSettingsStore:()=>h.store,getProviderSettingsDocument:()=>({document:h.store.read(),settings:providerSettingsSnapshot(h.store.read())}),
      providerSettingsErrorResponse:e=>Response.json({error:e.code},{status:/conflict/.test(e.code)?409:400})}});
  const dep={'@/lib/settings/task-assignments-server':server};
  const global=load('../../app/api/task-runtime/assignments/route',dep), thread=load('../../app/api/codex-chat/v1/threads/[chatId]/context-consent/route',dep);
  const call=async(chat,patch,query='')=>{
    const req=new Request('http://fixture.invalid/request'+query,{method:patch?'POST':'GET',...(patch?{headers:{'Content-Type':'application/json'},body:JSON.stringify(patch)}:{})});
    const response=await (chat?thread:global)[req.method](req,{params:Promise.resolve({chatId:chat})});
    return {status:response.status,...await response.json()};
  };
  const initial=await call();assert.equal(initial.data.profileDefault.connectorId,'codex');assert.equal(initial.data.summary,null);
  const task={connectorId:'claude',transport:'claude-code',modelId:'task-exact'};
  assert.equal((await call(null,{expectedRevision:0,function:'task.chat',route:task})).status,200);
  assert.equal((await call(null,{expectedRevision:1,function:'context.summary',route})).status,200);
  assert.deepEqual((await call()).data.taskChat,task);assert.equal(providerSettingsSnapshot(h.store.read()).activeConnectorId,'codex');
  assert.equal((await call(null,{expectedRevision:h.rev(),function:'task.chat',route:{...task,modelId:'unavailable'}})).status,400);
  const remembered=await call(null,{expectedRevision:h.rev(),level:'project',mode:'remember'});
  assert.equal(remembered.data.effective.source,'project');
  assert.equal((await call('chat_a')).data.effective.mode,'remember');
  assert.equal((await call('chat_b')).data.effective.mode,'remember');
  const changed=await call('chat_a',{expectedRevision:h.rev(),level:'thread',mode:'ask'});
  assert.equal(changed.data.effective.source,'thread');
  assert.equal((await call('chat_b')).data.effective.source,'project');
  assert.equal((await call('chat_other')).data.effective.source,'global');
  assert.equal((await call('chat_unknown')).data.projectVerified,false);
  assert.equal((await call('chat_a',{expectedRevision:remembered.data.revision,level:'thread',mode:'inherit'})).status,409);
  assert.equal((await call('chat_a',{expectedRevision:h.rev(),level:'thread',mode:'inherit'})).data.effective.mode,'remember');
  assert.equal((await call('chat_a',{expectedRevision:h.rev(),level:'thread',mode:'ask',projectId:other.project})).status,400);
  assert.equal((await call('chat_a',{expectedRevision:h.rev(),level:'global',mode:'automatic'})).status,400);
  assert.equal((await call('chat_a',{expectedRevision:h.rev(),function:'context.summary',route:null})).status,400);
  const help={connectorId:'neuraldeep',transport:'chat-completions',modelId:'help-selected'};
  assert.deepEqual((await call(null,null,'?models=help.page&provider=neuraldeep&transport=chat-completions')).data,{models:[{id:'help-first'},{id:'help-selected'}]});
  assert.equal((await call(null,null,'?models=help.page&provider=neuraldeep&transport=codex-cli')).status,400);
  const saveHelp={function:'help.page',route:help,expectedRevision:h.rev()};
  assert.equal((await call('chat_a',saveHelp)).status,400);
  const updated=await call(null,saveHelp);
  assert.deepEqual(updated.data.helpPage,help);
  assert.deepEqual(updated.data.taskChat,task);
  assert.deepEqual(updated.data.summary,route);
  assert.equal((await call(null,saveHelp)).status,409);
  assert.equal((await call(null,{...saveHelp,expectedRevision:h.rev(),route:{...help,modelId:'gone'}})).status,400);
  assert.deepEqual((await call()).data.helpPage,help);
  const direct={connectorId:'openai',transport:'responses',modelId:'help-first'};
  assert.equal((await call(null,null,'?models=text.direct&provider=openai&transport=responses')).status,200);
  const saveDirect={function:'text.direct',route:direct,expectedRevision:h.rev()};
  assert.equal((await call('chat_a',saveDirect)).status,400);
  assert.equal((await call(null,{...saveDirect,route:{...direct,transport:'codex-cli'}})).status,400);
  assert.equal((await call(null,{...saveDirect,route:{...direct,modelId:'missing'}})).status,400);
  assert.equal((await call(null,saveDirect)).status,200);
  assert.equal((await call(null,saveDirect)).status,409);
  const after=(await call()).data;
  assert.deepEqual(after.textDirect,direct);
  assert.deepEqual(after.helpPage,help);
  assert.deepEqual(after.summary,route);
  assert.deepEqual(after.taskChat,task);
  assert.equal(after.voiceDelegate,null);
  const voice={function:'voice.delegate',expectedRevision:h.rev(),route:{connectorId:'codex',transport:'codex-cli',modelId:'task-exact'}};
  assert.equal((await call(null,null,'?models=voice.delegate&provider=codex&transport=codex-app')).status,400);
  assert.equal((await call(null,{...voice,route:{...voice.route,modelId:'absent'}})).status,400);
  assert.equal((await call(null,{...voice,route:{...voice.route,connectorId:'cursor',transport:'grok-build'}})).status,400);
  assert.deepEqual((await call(null,voice)).data.voiceDelegate,voice.route);
  assert.equal((await call(null,voice)).status,409);
  const questions={...voice.route,questionSandbox:'read-only'};
  for (const invalid of [{...questions,questionSandbox:'danger-full-access'}, {...questions,transport:'codex-app'},
    {...questions,connectorId:'neuraldeep'}]) {
    assert.equal((await call(null,{...voice,expectedRevision:h.rev(),route:invalid})).status,400);
  }
  assert.equal((await call(null,{function:'task.chat',expectedRevision:h.rev(),route:{...task,questionSandbox:'read-only'}})).status,400);
  assert.deepEqual((await call(null,{...voice,expectedRevision:h.rev(),route:questions})).data.voiceDelegate,questions);
  const reopened=(await call()).data;
  assert.deepEqual(reopened.voiceDelegate,questions);
  assert.deepEqual(reopened.taskChat,task);
  const reset=await call(null,{...voice,expectedRevision:h.rev(),route:null});
  assert.equal(reset.data.voiceDelegate,null);
  for (const key of ['taskChat','textDirect','helpPage','summary']) assert.deepEqual(reset.data[key],after[key]);
  assert.equal(h.calls.length,0);
});
