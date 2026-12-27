import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { TaskConversations } from '../scripts/lib/task-conversations.mjs';

test('a rollback fence stops new reservations on all connections and an admitted switch can still finish', t => {
  const stateRoot = realpathSync(mkdtempSync(path.join(tmpdir(), 'pritha-switch-admission-')));
  const file = path.join(stateRoot,'conversations','history.sqlite');
  const ledger = new TaskConversations({stateRoot,file});
  let legacy;
  t.after(() => {legacy?.close();ledger.close();rmSync(stateRoot,{recursive:true,force:true});});
  const empty = {enabled:true,pendingSwitches:0,pendingDeliveries:0,pendingSummaries:0};
  assert.deepEqual(ledger.switchAdmissionStatus(),empty);
  assert.equal(existsSync(file),false);

  const chat='chat_rehearsal';
  const source={chatId:chat,clientThreadId:'original-client',connectorId:'codex',modelId:'fixture-codex',nativeId:'source-native',
    transport:'app_server',runtimeId:'fixture',storage:'fixture-codex',account:null,project:'p',workspace:'w'};
  const target={...source,chatId:'chat_local_rehearsal',connectorId:'local',clientThreadId:'local-client',
    nativeId:'local-native',modelId:'fixture-local',transport:'chat_completions',storage:'fixture-local'};
  const summary={chatId:chat,title:'Synthetic rollback',archived:false};
  const admitted={transitionId:'already_admitted',expectedRevision:1,destination:{chatId:target.chatId,connectorId:'local'}};
  ledger.beginImport(chat,source,summary);
  ledger.reserve(chat,admitted,true);
  // A writer from the earlier build already has a prepared SQL statement.
  legacy=new DatabaseSync(file);
  const insert=legacy.prepare("INSERT OR IGNORE INTO conversation_transitions(chat,id,expected,destination,connector,state) VALUES(?,?,1,?,'local','reserved')");
  const paused={...empty,enabled:false,pendingSwitches:1};
  assert.deepEqual(ledger.setSwitchAdmission(false),paused);
  assert.deepEqual(ledger.setSwitchAdmission(false),paused);
  assert.equal(insert.run(chat,admitted.transitionId,target.chatId).changes,0);
  assert.throws(()=>insert.run('chat_other','brand_new_switch',target.chatId),/conversation_switches_paused/);
  assert.throws(()=>ledger.reserve(chat,{...admitted,transitionId:'another_switch'}),{code:'conversation_switches_paused'});
  assert.equal(ledger.active(chat),null);
  ledger.reserve(chat,admitted,true);
  const receipt=ledger.activate(chat,admitted,source,target,summary);
  assert.equal(receipt.revision,2);
  assert.deepEqual(ledger.attempt(chat,admitted),receipt);
  ledger.close();
  assert.deepEqual(ledger.switchAdmissionStatus(),{...empty,enabled:false});
  assert.deepEqual(ledger.setSwitchAdmission(true),empty);
  assert.equal(insert.run('chat_other','brand_new_switch',target.chatId).changes,1);
  assert.equal(ledger.switchAdmissionStatus().pendingSwitches,1);
  legacy.prepare("UPDATE history_meta SET value='2' WHERE key='conversation_schema'").run();
  assert.throws(()=>ledger.switchAdmissionStatus(),{code:'conversation_schema_unsupported'});
});

test('a preview issued before a pause cannot commit a new switch, and a completed confirmation still replays',
  {skip: process.platform !== 'darwin'}, async t => {
  const {matrixChat,runMatrix,simulatedExecutors} = await import('./helpers/task-chat-matrix.mjs');
  const {workspaceHost} = await import('./helpers/task-chat-workspace.mjs');
  const {threadRoutes} = await import('./helpers/task-chat-gateway.mjs');
  const host=await workspaceHost(t,matrixChat);
  const executors=simulatedExecutors(host);
  await runMatrix(host,executors,['codex','local','codex'],{commandResults:true,receiptOnlyOnReturn:true});
  const http=await threadRoutes(host.gateway,matrixChat,host.modules);
  const request={id:'review_before_rollback',revision:3,route:executors.local.route,
    context:{messages:[],commandResults:false,workspaceObservations:false}};
  const preview=await http.transition('preview',request);
  assert.equal(preview.status,200);
  const confirm={id:request.id,version:preview.data.version,confirm:true};
  if(preview.data.fit.status==='review')confirm.acceptLimitations=preview.data.version;
  host.store.setSwitchAdmission(false);
  const rejected=await http.transition('commit',confirm);
  assert.equal(rejected.status,409);
  assert.equal(rejected.error.code,'conversation_switches_paused');
  const review=host.store.handoffs.reviewRecord(matrixChat,'matrix_switch_2');
  const replay=await http.transition('commit',{id:'matrix_switch_2',version:review.version,confirm:true});
  assert.equal(replay.status,200);
  assert.equal(replay.data.revision,3);
  assert.deepEqual(host.store.switchAdmissionStatus(),{enabled:false,pendingSwitches:0,pendingDeliveries:0,pendingSummaries:0});
  host.store.setSwitchAdmission(true);
  assert.equal((await http.transition('commit',confirm)).data.revision,4);
});
