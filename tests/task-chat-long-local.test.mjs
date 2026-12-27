import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {copyFileSync,readFileSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {CodexAppServerConnection} from '../scripts/agents-mother/execution-backends.mjs';
import {ContextSummaryTransport} from '../scripts/lib/context-summary-transport.mjs';
import {RuntimeSettingsStore} from '../scripts/lib/runtime-settings-store.mjs';
import {readProviderCredential} from '../scripts/lib/provider-credential.mjs';
import {saveAssignment,saveConsent} from '../scripts/lib/task-assignments.mjs';
import {threadRoutes} from './helpers/task-chat-gateway.mjs';
import {liveExecutors,liveInstance} from './helpers/task-chat-live-matrix.mjs';
import {finishExternal} from './helpers/task-chat-matrix.mjs';
import {workspaceHost} from './helpers/task-chat-workspace.mjs';
import {saveRollbackFixture} from './helpers/task-chat-rollback.mjs';

const chat='chat_longlocal';
const format='The public API must return raw JSON with exactly one string field named "message", without Markdown fences or surrounding prose.';
const actor='d'.repeat(64);
const proof=()=>'proof_'+randomBytes(8).toString('hex');
const message=(revision,id,text)=>({expectedConversationRevision:revision,clientMessageId:id,input:[{type:'text',text}]});

// Import only authored fixture data. The App Server forks this private file into
// a new persistent native thread before Task Chat resumes it by its own ID.
async function seedCodex(binary,defaults,directory,excluded) {
  const parent=randomUUID(),timestamp=new Date().toISOString(),records=[];
  const add=(type,payload)=>records.push(JSON.stringify({timestamp,type,payload}));
  add('session_meta',{id:parent,timestamp,cwd:defaults.cwd,originator:'pritha-fixture',cli_version:'0.0.0',source:'cli',model_provider:'openai'});
  for(let n=0;n<74;n++){
    const turn_id=randomUUID();
    let user='Archive row '+n+'. The sample ledger shows one routine checkpoint with the same disposition as yesterday. The operator recorded its sequence and marked this observation as informational for the review.';
    if(n===20)user=excluded;
    if(n===37)user=format;
    const answer='Archive row '+n+' was read. The fixture records this checkpoint for later paging through the conversation. The sample ledger has no outstanding work or changes associated with this historical observation.';
    add('event_msg',{type:'task_started',turn_id});
    add('event_msg',{type:'user_message',message:user,images:[],local_images:[],text_elements:[]});
    add('response_item',{type:'message',role:'user',content:[{type:'input_text',text:user}]});
    add('response_item',{type:'message',role:'assistant',phase:'final_answer',content:[{type:'output_text',text:answer}]});
    add('event_msg',{type:'agent_message',message:answer,phase:'final_answer'});
    add('event_msg',{type:'task_complete',turn_id,last_agent_message:answer});
  }
  const file=path.join(directory,'synthetic-history.jsonl');
  writeFileSync(file,records.join('\n')+'\n',{flag:'wx',mode:0o600});
  const client=new CodexAppServerConnection({codexBin:binary,cwd:defaults.cwd});
  try {
    await client.start();
    await client.request('initialize',{clientInfo:{name:'pritha_history_fixture',version:'1'},capabilities:{experimentalApi:true}});
    client.notify('initialized',{});
    const {thread}=await client.request('thread/fork',{threadId:parent,path:file,...defaults});
    try {
      assert.notEqual(thread.id,parent);
      assert.equal(thread.cwd,defaults.cwd);
      assert.equal(thread.turns.length,74);
      for(const turn of thread.turns){
        assert.equal(turn.status,'completed');
        assert.deepEqual(turn.items.map(i=>i.type),['userMessage','agentMessage']);
      }
      const released=await client.request('thread/unsubscribe',{threadId:thread.id});
      assert.equal(released.status,'unsubscribed');
      return thread.id;
    } catch(error) {
      await client.request('thread/archive',{threadId:thread.id});
      throw error;
    }
  } finally {
    const exited=client.child && once(client.child,'exit');
    client.stop();
    await exited;
  }
}

async function setupSummary(h,instance,excluded,calls) {
  const store=new RuntimeSettingsStore(path.join(h.stateRoot,'private','runtime.json'),{allowedRoot:h.stateRoot});
  const scope={actor,project:await h.gateway.contextConsentProject(chat),chat};
  const route=instance.summaryRoute ?? {connectorId:'neuraldeep',transport:'chat-completions',modelId:'qwen3.8-27b',maxInputBytes:32768,maxOutputTokens:1024};
  const transport=new ContextSummaryTransport({root:h.f.source,stateRoot:h.stateRoot,privateRoot:path.join(h.stateRoot,'private'),
    readCredential:()=>readProviderCredential('neuraldeep',instance.real),
    fetchImpl:async(url,request)=>{
      if(String(url).endsWith('/chat/completions')){
        assert.ok(!request.body.includes(excluded),'Excluded source text reached the summary transport');
        const body=JSON.parse(request.body);
        assert.equal(body.model,route.modelId);
        assert.deepEqual(body.messages.map(m=>m.role),['system','user']);
        assert.ok(!body.tools);
        const rows=JSON.parse(body.messages[1].content);
        assert.equal(rows.length,147);
        assert.ok(rows.some(row=>row[1]==='user' && row[2]===format));
        calls.push(rows.length);
      }
      return fetch(url,request);
    }});
  const evidence=await transport.evidence(route);
  saveAssignment(store,scope,{function:'context.summary',route,expectedRevision:0},evidence);
  saveConsent(store,scope,{level:'project',mode:'ask',expectedRevision:1});
  h.store.handoffs.configureSummary(async()=>({actor,store,transport}));
  return {route,threadConsent(mode){
    saveConsent(store,scope,{level:'thread',mode,expectedRevision:store.read().providerSettingsRevision});
  }};
}

async function reviewed(http,operation,input,query='') {
  const result=await http.transition(operation,input,query);
  assert.equal(result.status,200,operation+' '+(result.error?.code || ''));
  return result.data;
}

async function commit(http,input,view) {
  assert.notEqual(view.fit.status,'blocked',JSON.stringify(view.fit.issues));
  const confirm={id:input.id,version:view.version,confirm:true};
  if(view.fit.status==='review')confirm.acceptLimitations=view.version;
  const receipt=await reviewed(http,'commit',confirm);
  assert.equal(receipt.chatId,chat);
  assert.deepEqual(await reviewed(http,'commit',confirm),receipt);
  return confirm;
}

async function post(http,input) {
  const res=await http.post(input),body=await res.json();
  assert.equal(res.status,202,body.error?.code);
  return body;
}

async function history(gateway) {
  const turns=[];
  let cursor;
  do {
    const page=await gateway.historyPage(chat,cursor,40);
    turns.unshift(...page.data);
    cursor=page.olderCursor;
  } while(cursor);
  return turns;
}

function localPacket(body) {
  const lines=body.messages.flatMap(item=>typeof item.content==='string'?item.content.split('\n'):[]);
  assert.equal(lines.filter(line=>line==='Pritha Task Chat handoff v1').length,1);
  const packets=lines.filter(line=>line.startsWith('{"deliveryId":'));
  assert.equal(packets.length,1,'Expected one reviewed packet in the initial Local request');
  return JSON.parse(packets[0]);
}

test('150 messages on live Codex → Local → Codex preserve the cited format, exclusion and one test receipt',
  {skip:process.env.PRITHA_STAGE10_LIVE_LONG_LOCAL!=='1',timeout:900000},async t=>{
  const instance=liveInstance(),excluded='OMITTED_LOCAL_'+randomBytes(12).toString('hex');
  const summaryCalls=[],localCalls=[];
  const retainedParent=process.env.PRITHA_STAGE10_ROLLBACK_FIXTURE_PARENT;
  const h=await workspaceHost(t,chat,instance.presets.codex.modelId,retainedParent);
  const {codex,local}=await liveExecutors(h,['codex','local'],instance,{
    createCodexSeed:(binary,defaults)=>seedCodex(binary,defaults,h.f.directory,excluded),
    localFetch:async(url,init)=>{
      assert.ok(!init.body.includes(excluded),'Excluded source text reached the Local transport');
      const body=JSON.parse(init.body);
      assert.equal(body.model,instance.presets.local.modelId);
      localCalls.push(body);
      return fetch(url,init);
    },
  });
  h.gateway=h.connect([['local',local.backend]],'codex');
  const http=await threadRoutes(h.gateway,chat,h.modules);
  const summary=await setupSummary(h,instance,excluded,summaryCalls);
  const runs=()=>readFileSync(path.join(h.f.worktree,'.matrix-runs'),'utf8').trim().split('\n').map(Number);
  copyFileSync(new URL('./fixtures/task-chat-handoff/matrix-check.mjs',import.meta.url),path.join(h.f.worktree,'matrix-check.mjs'));
  const challenge=step=>{
    const value=proof();
    writeFileSync(path.join(h.f.worktree,'matrix-challenge.json'),JSON.stringify({step,proof:value}));
    return value;
  };

  const seedProof=challenge(0);
  const first=message(1,'long_seed','Use the native shell to run exactly once: node matrix-check.mjs 0. Return only its stdout for this checkpoint.');
  await post(http,first);
  const firstTurn=await codex.nextCompletedTurn(chat);
  // A fork can project only dialogue into thread/read. The fixture itself
  // journals every execution, and only the command can produce this fresh stdout.
  assert.equal(firstTurn.items.findLast(item=>item.type==='agentMessage').text.trim(),seedProof);
  const source=await history(h.gateway);
  assert.equal(source.length,75);
  const omitted=source.filter(t=>t.userMessage.markdown===excluded),requirement=source.filter(t=>t.userMessage.markdown===format);
  assert.equal(omitted.length,1);assert.equal(requirement.length,1);
  assert.deepEqual(runs(),[0]);
  const nativeId=codex.dispatches[0].threadId;
  console.log('Source: 74 imported fixture pairs and one live Codex command; 75 completed turns before switch.');

  const localProof=challenge(1);
  const localInput=message(2,'long_local_test','Run exactly once: node matrix-check.mjs 1. Call run_command with {"argv":["node","matrix-check.mjs","1"]}. Put its stdout in the agreed public API response and return only the response body.');
  const selection={id:'long_to_local',revision:1,route:local.route,context:{messages:'visible',commandResults:false},
    excluded:[omitted[0].userMessage.id],needs:{required:['command','json'],minCalls:1,draftBytes:Buffer.byteLength(localInput.input[0].text)}};
  const blocked=await reviewed(http,'preview',{...selection,excluded:[...selection.excluded,requirement[0].userMessage.id]});
  assert.equal(blocked.context.total,150);
  assert.equal(blocked.fit.status,'blocked');
  const denied=await http.transition('commit',{id:selection.id,version:blocked.version,confirm:true});
  assert.equal(denied.error?.code,'task_route_incompatible');

  let view=await reviewed(http,'preview',selection);
  assert.notEqual(view.fit.status,'blocked',JSON.stringify(view.fit.issues));
  assert.equal(view.context.selected,149);assert.equal(view.context.direct,false);
  assert.equal(view.context.policy.source,'project');
  const reviewBody=()=>({id:selection.id,version:view.version});
  const pending=await reviewed(http,'summary',reviewBody());
  assert.equal(pending.context.summary.state,'awaiting');
  summary.threadConsent('deny');
  const revoked=await http.transition('summary',{...reviewBody(),approval:pending.context.summary.reviewId});
  assert.ok(revoked.status>=400,'Revoked approval must stop the previous summary request');
  assert.equal(summaryCalls.length,0);assert.equal(localCalls.length,0);
  summary.threadConsent('inherit');
  view=await reviewed(http,'preview',selection);
  const approval=await reviewed(http,'summary',reviewBody());
  assert.equal(approval.context.summary.state,'awaiting');
  assert.equal(summaryCalls.length,0);assert.equal(localCalls.length,0);
  const ready=await reviewed(http,'summary',{...reviewBody(),approval:approval.context.summary.reviewId});
  assert.equal(ready.context.summary.state,'ready');
  assert.equal(ready.context.summary.model,summary.route.modelId);
  assert.ok(ready.context.summary.usage.totalTokens>0);
  assert.deepEqual(summaryCalls,[147]);
  view=await reviewed(http,'preview',selection,'?packet=1');
  const entries=view.context.outgoing,citation=entries[0].requirements.find(row=>row.messageId===requirement[0].userMessage.id);
  assert.equal(citation?.quote,format);assert.equal(citation.turnId,requirement[0].turnId);
  assert.ok(!JSON.stringify(entries).includes(excluded));
  assert.ok(entries.some(row=>row.role==='assistant' && row.text.includes(seedProof)));
  const forward=await commit(http,selection,view);
  assert.equal(localCalls.length,0);
  console.log('Confirmed selection: 149 of 150; one live summary of 147 messages; Local window '+view.fit.window+', packet budget '+view.fit.availableBytes+' bytes.');
  const session=h.store.active(chat).session.chatId;
  await post(http,localInput);
  await finishExternal(h,local,chat,session,1);
  assert.ok(localCalls.length>=2);
  assert.deepEqual(localPacket(localCalls[0])?.entries,entries);
  assert.ok(localCalls[0].tools.some(row=>row.function.name==='run_command'));
  const localTurn=local.backend.core.registry.turnsPage(session).data.at(-1);
  const facts=local.backend.core.workspaceObservations(session,localTurn.turnId).commands;
  assert.equal(facts.length,1);assert.equal(facts[0].exitCode,0);assert.equal(facts[0].output.trim(),localProof);
  const last=(await h.gateway.historyPage(chat,null,1)).data.at(-1);
  const items=last.history?.itemsRef?(await h.gateway.historyItems(chat,last.turnId,last.history.itemsRef)).data:last.items;
  const answer=items.findLast(i=>i.kind==='assistant_message' && i.message.phase!=='commentary');
  assert.match(answer.message.markdown,/^\s*\{\s*"message"\s*:\s*"proof_[a-f0-9]{16}"\s*\}\s*$/);
  assert.deepEqual(JSON.parse(answer.message.markdown),{message:localProof});
  assert.deepEqual(runs(),[0,1]);
  const callsAtCompletion=localCalls.length;
  h.store.close();
  const saved=h.store.handoffs.summaryView(chat);
  assert.equal(saved.delivery,'delivered');
  assert.deepEqual(saved.summary,ready.context.summary);
  assert.equal((await post(http,localInput)).replayed,true);
  console.log('Local: raw JSON matched the fresh stdout; one host approval with network disabled; one command with exit 0.');

  const back={id:'long_back_to_codex',revision:2,route:codex.route,context:{messages:[],commandResults:true}};
  const returning=await reviewed(http,'preview',back,'?packet=1');
  assert.equal(returning.resumes,true);
  const packet=returning.context.outgoing;
  assert.equal(packet.length,1);assert.equal(packet[0].kind,'verified_command_result');
  assert.equal(packet[0].operationId,facts[0].operationId);assert.equal(packet[0].source,'local');
  assert.equal(packet[0].output.trim(),localProof);assert.equal(packet[0].exitCode,0);
  const backward=await commit(http,back,returning);
  const ack=message(3,'long_return_ack','The peer test has finished. Read its verified result from the handoff. Respond with only its stdout. Do not execute a command.');
  await post(http,ack);
  const returned=await codex.nextCompletedTurn(chat);
  assert.equal(returned.items.filter(i=>i.type==='commandExecution').length,0);
  assert.equal(returned.items.findLast(i=>i.type==='agentMessage').text.trim(),localProof);
  assert.deepEqual(codex.wire,packet);
  assert.deepEqual(codex.dispatches.map(d=>d.threadId),[nativeId,nativeId]);
  assert.equal(JSON.stringify(codex.dispatches.map(d=>d.input)).split(localProof).length-1,1);
  assert.equal(h.store.handoffs.summaryView(chat).delivery,'delivered');

  h.store.close();
  const detail=(await http.detail()).data;
  assert.equal(detail.thread.chatId,chat);
  assert.deepEqual(detail.conversation.segments.map(s=>s.connectorId),['codex','local','codex']);
  const reopened=await history(h.gateway);
  assert.equal(reopened.length,77);assert.deepEqual(reopened.slice(0,75).map(t=>t.turnId),source.map(t=>t.turnId));
  assert.equal(reopened[20].userMessage.markdown,excluded);
  await reviewed(http,'commit',forward);await reviewed(http,'commit',backward);
  assert.equal((await post(http,ack)).replayed,true);
  assert.equal((await http.messageReceipt(localInput.clientMessageId)).data.receipt.status,'completed');
  assert.equal(codex.dispatches.length,2);assert.equal(localCalls.length,callsAtCompletion);
  assert.deepEqual(summaryCalls,[147]);assert.deepEqual(runs(),[0,1]);
  if(retainedParent)saveRollbackFixture(h,{chat,live:true,models:[codex.route.modelId,local.route.modelId],
    localClient:localInput.clientMessageId,turnIds:reopened.map(turn=>turn.turnId)});
  console.log('Verified '+JSON.stringify({codex:codex.route.modelId,local:local.route.modelId,summary:summary.route.modelId,
    fixtureSummaryAssignment:!instance.summaryRoute,summaryTokens:ready.context.summary.usage.totalTokens,
    localRequests:localCalls.length,localOutputLimit:view.fit.maxOutput,localToolLimit:view.fit.maxCalls,
    sourceMessages:150,selected:149,summarized:147,summaryRequests:1,excludedOccurrencesOnEitherWire:0,
    localTestExecutions:1,nativeReceiptOccurrences:1,additionalExecutionsAfterReopen:0,reopenedTurns:77}));
});
