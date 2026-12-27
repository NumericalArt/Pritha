import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdirSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { CodexChatGateway, load, threadRoutes } from './helpers/task-chat-gateway.mjs';
import { fixtureModules } from './helpers/native-chat-gateway.mjs';
import { createHandoffFixture } from './helpers/task-chat-handoff.mjs';
import * as conversations from '../scripts/lib/task-conversations.mjs';
import { ProviderThreadRouting } from '../scripts/lib/provider-thread-routing.mjs';
import * as provider from '../scripts/lib/provider-task-runtime.mjs';
import * as channel from '../scripts/lib/execution-channel.mjs';
import * as factory from '../scripts/lib/provider-factory-control.mjs';
import * as voice from '../scripts/lib/provider-voice-task-backend.mjs';

const {HistoryReader} = load('history-reader',{'./normalize':load('normalize')});
const {ExternalChatGateway} = load('external-gateway',{
  '../../../../../scripts/lib/task-conversations.mjs':conversations,
  '../../../../../scripts/lib/provider-task-runtime.mjs':provider,
  '../../../../../scripts/lib/execution-channel.mjs':channel,
  '../../../../../scripts/lib/provider-factory-control.mjs':factory,
  '../../../../../scripts/lib/provider-voice-task-backend.mjs':voice,
});
const origin = 'chat_123abc', stamp = '2026-01-01T10:00:00.000Z';
const unavailable = () => { throw Object.assign(new Error('Offline'),{code:'runtime_unavailable'}); };
const input = (id,text) => ({clientMessageId:id,input:[{type:'text',text}]});
const longText = 'Длинный ответ.\n'.repeat(71000) + 'Окончание.';
const fileId = '578f71bb-e74e-41f0-9140-ba7ef1361059';
const attachment = {id:fileId,kind:'file',name:'notes.txt',mediaType:'text/plain',size:5,href:'/api/codex-chat/v1/attachments/'+fileId};

function codex(f) {
  const turns = [], events = [], listeners = new Set(), calls = [];
  const reader = new HistoryReader();
  const binding = {chatId:origin,nativeThreadId:f.sessions.codex,providerId:'desktop_bundled',stateIdentityHash:'storage-v2:fixture',createdAt:stamp,
    messageReceipts:{},attachmentMessages:{message_000000:{attachments:[attachment],manifest:'internal-original-path'}}};
  const source = {root:f.worktree,version:'fixture',binding,pagination:false,
    read:async()=>({thread:{id:binding.nativeThreadId,cwd:f.worktree,turns}})};
  const runtime = {connectorId:'codex',providerId:binding.providerId,modelId:'codex-model',protocol:'app_server',version:null,stateIdentityHash:binding.stateIdentityHash,compatibility:'bound'};
  const summary = {chatId:origin,title:'Original task',preview:'Original question',createdAt:stamp,updatedAt:stamp,origin:'chat',group:'my_chats',
    status:'idle',activeFlags:[],archived:false,pinned:false,taskLinks:[],historyKind:'native',continuationState:'continuation_enabled',runtime};
  function append(text,answer,client) {
    const n = turns.length, id = 'native-'+n, startedAt = 1700000000+n;
    turns.push({id,status:'completed',startedAt,completedAt:startedAt+1,items:[
      {type:'userMessage',id:'u'+n,clientId:client,content:[{type:'text',text}]},
      {type:'agentMessage',id:'a'+n,phase:'final_answer',text:answer},
    ]});
    reader.invalidateChat(origin);
  }
  for (let n=0;n<22;n++) append('Question '+n,n===0 ? longText : 'Answer '+n,'message_'+String(n).padStart(6,'0'));
  turns[0].items.push(
    {type:'mcpToolCall',id:'tool-output',tool:'fixtureTool',status:'completed',arguments:{private:'INTERNAL_TOOL_ARGUMENT_FIXTURE'},result:{content:[{type:'text',text:'Approved tool result'}]}},
    ...Array.from({length:5},(_,i)=>({type:'agentMessage',id:'part-'+i,phase:'final_answer',text:'Assistant part '+i})),
    {type:'reasoning',id:'reasoning',summary:['PRIVATE_REASONING_FIXTURE']},
    {type:'hookPrompt',id:'hook',text:'PRIVATE_HOOK_FIXTURE'},
    {type:'commandExecution',id:'command',status:'completed',command:'internal-command',aggregatedOutput:'verified result',exitCode:0},
    {type:'userMessage',id:'steer',content:[{type:'text',text:'Clarification that must survive'}]},
  );
  const backend = {
    online:true,attachments:{}, taskSession:async chat => {
      if (!backend.online) unavailable();
      assert.equal(chat,origin);
      return {connectorId:'codex',chatId:origin,clientThreadId:'original_client',modelId:'codex-model',runtimeId:binding.providerId,transport:'app_server',storage:binding.stateIdentityHash,
        nativeId:binding.nativeThreadId,account:null,...conversations.conversationWorkspace(f.source,f.worktree)};
    },
    holdTaskSession:()=>()=>{},
    threadDetail:async chat=>{ if (!backend.online) unavailable(); assert.equal(chat,origin); return {thread:summary,history:{state:'available'},continuationState:'continuation_enabled',queued:[],pendingRequests:[],activeTurnId:null,streamUrl:'original-stream'}; },
    historyPage:async (chat,cursor,limit)=>{ if (!backend.online) unavailable(); assert.equal(chat,origin); return reader.page(source,cursor,limit); },
    historyItems:(_chat,turn,ref)=>reader.items(source,turn,ref),
    historyContent:(_chat,id,ref)=>reader.content(source,id,ref),
    listThreads:async()=>{if (!backend.online) unavailable();return {data:[summary],nextCursor:null};},
    startTurn:async (chat,message)=>{
      assert.equal(chat,origin); calls.push(binding.nativeThreadId);
      append(message.input[0].text,'Codex after return',message.clientMessageId);
      const turn=(await reader.page(source,undefined,1)).data[0];
      backend.emit('turn.completed',{turn},{turnId:turn.turnId});
      return {accepted:{turn,streamUrl:'original-stream'},replayed:false};
    },
    emit(event,payload={},refs={}) {
      const row={event,data:{eventId:'codex-'+events.length,chatId:origin,apiVersion:'1',occurredAt:stamp,requestId:null,turnId:null,itemId:null,payload,...refs}};
      events.push(row); for (const listener of listeners) listener(row); return row;
    },
    subscribe:(_chat,send)=>{listeners.add(send);return ()=>listeners.delete(send);},
    eventsAfter:()=>({events:[],reset:false}),heartbeat:()=>backend.emit('heartbeat'),dispose:async()=>{},
  };
  return {connectorId:'codex',backend,listThreads:backend.listThreads,turns,calls};
}

function harness(t) {
  const cleanup = [], openGateways = new Set();
  const f=createHandoffFixture({after:fn=>cleanup.push(fn)});
  t.after(async()=>{ for (const gateway of openGateways) await gateway.dispose(); for (const fn of cleanup) fn(); });
  const stateRoot=path.join(f.directory,'conversation-state');mkdirSync(stateRoot);
  const file=path.join(stateRoot,'conversations','history.sqlite');
  const native=codex(f),sent=[];
  const config={modelId:'nd-model',reasoningEffort:'low',timeoutMs:30000,sandbox:'read-only'};
  let complete;
  const createExternal=()=>new ExternalChatGateway({},{
    connectorId:'neuraldeep',root:f.source,stateRoot,privateRoot:path.join(stateRoot,'private'),executionDirectory:path.join(stateRoot,'execution'),
    configuration:()=>config,preflight:async()=>({}),launch:async options=>{
      sent.push(options);
      await options.beforeStart({identity:'b'.repeat(64),evidence:{fixture:true}});
      await options.onEvent({type:'thread.started',thread_id:f.sessions.neuraldeep});
      return {completion:new Promise(resolve=>{complete=resolve;}),stop:()=>false};
    },
    normalizeEvent:(_active,event)=>({item:{id:'external-answer',kind:'assistant_message',status:'completed',startedAt:stamp,completedAt:stamp,
      message:{id:'external-answer',role:'assistant',markdown:event.item.text,status:'completed',createdAt:stamp}}}),
  },async()=>({status:'ready',capabilities:{attachments:{}},checkedAt:stamp}));
  const external=createExternal();
  const target=external.core.registry.create({clientThreadId:'external_client',request:{},title:'Session for original task',modelId:'nd-model',timeoutMs:30000,
    workspace:{id:'test',source:f.source,cwd:f.worktree,mode:'read-only'},workspacePath:f.worktree,executionConfig:config,capabilitySnapshot:{}}).binding.chatId;
  function open(backend=createExternal()) {
    const drivers=[native,{connectorId:'neuraldeep',backend,listThreads:backend.listThreads}];
    const store=new conversations.TaskConversations({stateRoot,file});
    const routes=new ProviderThreadRouting({stateRoot,directory:path.join(stateRoot,'routing')});
    const gateway=new CodexChatGateway(drivers,()=> 'neuraldeep',routes,store);
    openGateways.add(gateway);
    return {store,routes,gateway,async close(){await gateway.dispose();openGateways.delete(gateway);}};
  }
  const main=open(external);
  return {...main,open,external,target,native,file,f,sent,
    complete:()=>complete({ok:true,processTreeExited:true,sessionId:f.sessions.neuraldeep,usage:{inputTokens:3,outputTokens:4,totalTokens:7}}),
    there:{transitionId:'transition_to_nd',expectedRevision:1,destination:{chatId:target,connectorId:'neuraldeep'}},
    back:{transitionId:'transition_to_codex',expectedRevision:2,destination:{chatId:origin,connectorId:'codex'}}};
}
async function textOf(gateway,turn) {
  const item=turn.items.findLast(item=>item.kind==='assistant_message');
  let cursor=item.message.contentRef, text='';
  while (cursor) { const page=await gateway.historyContent(origin,item.id,cursor);text+=page.text;cursor=page.nextCursor; }
  return text;
}

test('the original Task Chat URL survives C1 → N1 → C1, replay, pagination and an offline restart',async t=>{
  const h=harness(t),g=h.gateway,stream=[],oldLink='/api/codex-chat/v1/threads/'+origin+'/events';
  g.subscribe(origin,record=>stream.push(record));
  assert.equal((await g.switchSession(origin,h.there)).revision,2);
  assert.equal(stream.at(-1).event,'stream.reset');
  h.native.backend.emit('turn.failed');assert.equal(stream.length,1);
  assert.deepEqual(await g.switchSession(origin,h.there),{chatId:origin,revision:2,connectorId:'neuraldeep',transitionId:h.there.transitionId});
  assert.equal((await g.threadDetail(origin)).streamUrl,oldLink);
  assert.throws(()=>g.createThreadWithFirstTurn({clientThreadId:'original_client',source:'chat',connectorId:'codex',initialTurn:input('old_create_retry','do not resend')}),{code:'conversation_message_already_routed'});
  assert.deepEqual((await g.listThreads({limit:1})).data.map(row=>[row.chatId,row.title]),[[origin,'Original task']]);
  assert.throws(()=>g.startTurn(h.target,input('hidden_session','must not send')),{code:'conversation_session_internal'});
  await assert.rejects(async()=>g.startTurn(origin,input('message_000000','old retry')),{code:'conversation_message_already_routed'});
  await assert.rejects(async()=>g.startTurn(origin,{...input('old_revision','stale'),expectedConversationRevision:1}),{code:'conversation_revision_conflict'});
  assert.throws(()=>g.startTurn('chat_unknown_provider_123',input('unknown_id','bad route')),{code:'thread_not_found'});
  assert.equal(h.sent.length,0);
  const result=await g.startTurn(origin,input('n1_message','Please continue'));
  assert.equal(result.accepted.streamUrl,oldLink);
  await assert.rejects(g.switchSession(origin,h.back),{code:'conversation_session_busy'});
  await h.sent[0].onEvent({type:'item.completed',item:{text:'NeuralDeep verified the result'}});
  h.complete();
  await h.external.core.active.get(h.target)?.completion;
  assert.equal((await g.switchSession(origin,h.back)).revision,3);
  assert.equal((await g.eventsAfter(origin,'2:event_neuraldeep_1')).reset,true);
  await g.startTurn(origin,input('return_message','Review the result'));
  assert.deepEqual(h.native.calls,[h.f.sessions.codex]);
  assert.equal(h.sent.length,1);
  assert.deepEqual(h.store.segments(origin).map(r=>[r.revision,r.session]),[[1,origin],[2,h.target],[3,origin]]);
  assert.equal((await g.historyPage(origin)).data.at(-1).userMessage.markdown,'Review the result');
  await h.close();
  const reopened=h.open();
  h.native.backend.online=false;
  const restored=await reopened.gateway.threadDetail(origin);
  assert.equal(restored.thread.chatId,origin);assert.equal(restored.streamUrl,oldLink);
  const list=await reopened.gateway.listThreads({});
  assert.equal(list.sync.state,'degraded');assert.deepEqual(list.data.map(t=>t.chatId),[origin]);
  assert.equal(restored.conversation.revision,3);assert.equal(restored.history.code,'conversation_session_offline');
  const turns=[];
  let cursor;
  do {
    const page=await reopened.gateway.historyPage(origin,cursor,3);
    if (!cursor) assert.equal(page.recovery.state,'saved');
    turns.unshift(...page.data);cursor=page.olderCursor;
  } while (cursor);
  assert.equal(turns.length,24);
  assert.deepEqual(turns.map(t=>t.userMessage.markdown),[...Array.from({length:22},(_,i)=>'Question '+i),'Please continue','Review the result']);
  assert.equal(new Set(turns.map(t=>t.turnId)).size,24);
  const earlier=await reopened.gateway.historyItems(origin,turns[0].turnId,turns[0].conversation.earlierMessages);
  const original=earlier.data.find(item=>item.kind==='assistant_message');
  assert.equal(await textOf(reopened.gateway,{items:[original]}),longText);
  await assert.rejects(async()=>reopened.gateway.historyItems(origin,turns[1].turnId,turns[0].conversation.earlierMessages),{code:'history_cursor_expired'});
  assert.equal(await textOf(reopened.gateway,turns.at(-2)),'NeuralDeep verified the result');
  assert.equal(await textOf(reopened.gateway,turns.at(-1)),'Codex after return');
  assert.deepEqual(turns[0].userMessage.attachments,[attachment]);
  assert.deepEqual(turns.map(turn=>turn.conversation.revision),[...Array(22).fill(1),2,3]);
  const details=await reopened.gateway.historyItems(origin,turns[0].turnId,turns[0].history.itemsRef);
  assert.equal(details.data.find(i=>i.kind==='user_message').message.markdown,'Clarification that must survive');
  const command=details.data.find(i=>i.kind==='command');
  assert.match((await reopened.gateway.historyContent(origin,command.id,command.contentRef)).text,/verified result/);
  const tool=details.data.find(i=>i.kind==='tool');
  assert.match((await reopened.gateway.historyContent(origin,tool.id,tool.contentRef)).text,/Approved tool result/);
  const db=new DatabaseSync(h.file,{readOnly:true});
  try {
    assert.doesNotMatch(JSON.stringify(db.prepare('SELECT text FROM text_parts').all()),/PRIVATE_REASONING_FIXTURE|PRIVATE_HOOK_FIXTURE|INTERNAL_TOOL_ARGUMENT_FIXTURE|internal-command/);
    const usage=db.prepare("SELECT ref FROM conversation_events WHERE chat=? AND revision=2 AND kind='usage'").get(origin);
    assert.deepEqual(JSON.parse(usage.ref),{inputTokens:3,outputTokens:4,totalTokens:7});
  }
  finally {db.close();}
  assert.equal(statSync(h.file).mode & 0o777,0o600);
});

test('a late delivery check reads the original turn beyond the first history page after switching and reopening',async t=>{
  const h=harness(t);
  const client='message_000000';
  await h.gateway.switchSession(origin,h.there);
  assert.ok(!(await h.gateway.historyPage(origin,undefined,20)).data.some(turn=>turn.clientMessageId===client));
  const firstPage=h.store.historyPage(origin,undefined,20);
  const older=h.store.historyPage(origin,firstPage.olderCursor,20).data;
  const original=older.find(turn=>turn.clientMessageId===client);
  assert.ok(original);
  h.store.pinMessage(origin,2,'reserved_only');
  const queuedId=conversations.conversationId('turn',origin,h.target,'queued-source');
  h.store.saveTurn(origin,2,h.target,'queued-source',{
    turnId:queuedId,clientMessageId:'queued_only',status:'queued',startedAt:stamp,completedAt:null,
    userMessage:{id:'queued-user',role:'user',markdown:'Wait for capacity',status:'queued',createdAt:stamp},
    items:[],pendingRequestIds:[],error:null
  },new Map());
  await h.close();
  const {gateway}=h.open();
  h.native.backend.online=false;
  const modules=await fixtureModules();
  t.after(modules.cleanup);
  const api=await threadRoutes(gateway,origin,modules);
  const response=await api.messageReceipt(client);
  assert.equal(response.status,200);
  assert.deepEqual(response.data.receipt,{turnId:original.turnId,revision:1,connectorId:'codex',status:'completed'});
  assert.deepEqual((await api.messageReceipt(client)).data,response.data);
  assert.deepEqual((await api.messageReceipt('reserved_only')).data,{receipt:null});
  assert.deepEqual((await api.messageReceipt('queued_only')).data,{receipt:null});
  assert.equal(gateway.messageReceipt('chat_unrelated',client),null);
  assert.throws(()=>gateway.messageReceipt(h.target,client),{code:'conversation_session_internal'});
  assert.equal((await api.messageReceipt('?')).status,400);
  await assert.rejects(async()=>gateway.startTurn(origin,{...input(client,'Question 0'),expectedConversationRevision:1}),{code:'conversation_revision_conflict'});
  await assert.rejects(async()=>gateway.startTurn(origin,input(client,'Question 0')),{code:'conversation_message_already_routed'});
  assert.equal(h.sent.length,0);
  assert.equal(h.native.calls.length,0);
});

test('failed imports keep the old route and two gateway workers cannot activate competing transitions',async t=>{
  const h=harness(t),g=h.gateway;
  const read=h.native.backend.historyContent;
  h.native.backend.historyContent=async()=>({text:'preview',complete:false,nextCursor:null});
  await assert.rejects(g.switchSession(origin,h.there),{code:'conversation_history_gap'});
  assert.equal(h.store.active(origin),null);
  assert.equal((await g.threadDetail(origin)).thread.chatId,origin);
  h.native.backend.historyContent=read;
  const peer=h.open(),staleEvents=[];
  peer.gateway.subscribe(origin,event=>staleEvents.push(event));
  const original=h.native.backend.taskSession;
  let entered,release;
  const waiting=new Promise(resolve=>{entered=resolve;}),gate=new Promise(resolve=>{release=resolve;});
  h.native.backend.taskSession=async chat=>{entered();await gate;return original(chat);};
  const switching=g.switchSession(origin,h.there);await waiting;
  await assert.rejects(peer.gateway.switchSession(origin,{...h.there,transitionId:'competing_attempt'}),{code:'conversation_route_busy'});
  assert.throws(()=>peer.gateway.startTurn(origin,input('racing_message','wait')),{code:'conversation_route_busy'});
  release();await switching;
  peer.gateway.heartbeat(origin);
  assert.equal(staleEvents.at(-1).event,'stream.reset');
  await assert.rejects(peer.gateway.switchSession(origin,{...h.there,destination:{chatId:origin,connectorId:'codex'}}),{code:'idempotency_conflict'});
  await assert.rejects(peer.gateway.switchSession(origin,{...h.back,expectedRevision:1}),{code:'conversation_revision_conflict'});
  assert.equal(peer.store.active(origin).session.chatId,h.target);assert.equal(h.sent.length,0);
});

test('a different workspace, unrelated destination turn or incomplete returning session cannot replace the original route',async t=>{
  const h=harness(t);
  const identity=h.external.taskSession.bind(h.external);
  h.external.taskSession=async chat=>({...await identity(chat),workspace:'another-directory'});
  await assert.rejects(h.gateway.switchSession(origin,h.there),{code:'conversation_session_mismatch'});
  assert.equal(h.store.active(origin),null);
  h.external.taskSession=identity;
  const parkedHistory=h.external.historyPage;
  h.external.historyPage=async()=>({hasOlder:false,olderCursor:null,data:[{turnId:'not_owned_here',status:'completed'}]});
  await assert.rejects(h.gateway.switchSession(origin,h.there),{code:'conversation_destination_history'});
  assert.equal(h.store.active(origin),null);
  h.external.historyPage=parkedHistory;
  await h.gateway.switchSession(origin,h.there);
  h.external.taskSession=async chat=>({...await identity(chat),modelId:'different-model'});
  await assert.rejects(h.gateway.startTurn(origin,input('changed_session','do not dispatch')),{code:'conversation_session_mismatch'});
  h.external.taskSession=identity;
  h.native.backend.online=false;
  await assert.rejects(h.gateway.switchSession(origin,h.back),{code:'runtime_unavailable'});
  h.native.backend.online=true;
  h.native.backend.historyPage=async()=>({data:[],hasOlder:false,olderCursor:null});
  await assert.rejects(h.gateway.switchSession(origin,h.back),{code:'conversation_history_gap'});
  assert.equal(h.store.active(origin).session.chatId,h.target);assert.equal(h.sent.length,0);
});

test('acknowledged input and terminal output persist without an open history reader',async t=>{
  const h=harness(t);
  await h.gateway.switchSession(origin,h.there);
  const started=await h.gateway.startTurn(origin,input('unattended_turn','Read this later'));
  const turn=started.accepted.turn;
  const watchers=h.external.core.subscribers.size;
  const [queued]=await h.gateway.enqueueMessage(origin,input('cancelled_queued','Cancel before sending'));
  assert.equal(h.external.core.subscribers.size,watchers+1);
  await h.gateway.cancelQueued(origin,queued.id,queued.revision);
  const cancelledDeadline=Date.now()+5000;
  while(h.external.core.subscribers.size!==watchers && Date.now()<cancelledDeadline) await new Promise(resolve=>setTimeout(resolve,25));
  assert.equal(h.external.core.subscribers.size,watchers);
  assert.equal(turn.userMessage.markdown,'Read this later');
  assert.equal(h.store.turn(origin,turn.turnId).userMessage.markdown,'Read this later');
  await h.sent[0].onEvent({type:'item.completed',item:{text:'Final answer while the browser is closed'}});
  h.complete();
  const deadline=Date.now()+5000;
  while (h.store.turn(origin,turn.turnId)?.status!=='completed' && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,25));
  await h.close();
  const reopened=h.open();
  const saved=reopened.store.turn(origin,turn.turnId);
  assert.equal(saved.status,'completed');
  assert.equal(await textOf(reopened.gateway,saved),'Final answer while the browser is closed');
});
