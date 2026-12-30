import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import {RuntimeSettingsStore} from '../scripts/lib/runtime-settings-store.mjs';
import {ContextSummaryTransport} from '../scripts/lib/context-summary-transport.mjs';
import {readProviderCredential} from '../scripts/lib/provider-credential.mjs';
import {loadPrithaRuntimeEnv} from '../scripts/lib/env.mjs';
import {assignmentView,saveConsent,saveAssignment} from '../scripts/lib/task-assignments.mjs';
import { connectLoopbackCodex } from './helpers/loopback-codex-session.mjs';
import { claudeHandoffSimulator } from './helpers/claude-handoff-simulator.mjs';
import test from 'node:test';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import {prepareTaskWorkspace,verifyHandoffWorkspace} from '../scripts/lib/task-workspace.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { load, threadRoutes } from './helpers/task-chat-gateway.mjs';
import {workspaceHost,workspaceBackend} from './helpers/task-chat-workspace.mjs';
import { apiRequirement } from './helpers/task-chat-handoff.mjs';
import { CompatibleProviderService } from '../scripts/openai-compatible/provider-service.mjs';
import { startCompatibleRun } from '../scripts/openai-compatible-codex.mjs';
import { startDeepSeekHarnessRun } from '../scripts/deepseek-harness/runner.mjs';
import { GoogleProviderService } from '../scripts/google-antigravity/service.mjs';
import { CursorProviderService } from '../scripts/cursor-grok/service.mjs';
import { startCursorRun } from '../scripts/cursor-grok/runner.mjs';
import { grokModelOptions, grokNotice } from '../scripts/cursor-grok/profile.mjs';
import { startGoogleRun } from '../scripts/google-antigravity/runner.mjs';
import { deepSeekHarnessInstallation } from '../scripts/deepseek-harness/profile.mjs';
import { deepSeekHarnessPeers } from './helpers/deepseek-harness-peers.mjs';
import { startNeuralDeepRun } from '../scripts/neuraldeep-codex.mjs';
import * as conversations from '../scripts/lib/task-conversations.mjs';
import * as provider from '../scripts/lib/provider-task-runtime.mjs';

const appRoot = fileURLToPath(new URL('../',import.meta.url));
const chat = 'chat_fixture3';
const there = {expectedRevision:1,transitionId:'workspace-outward',destination:{connectorId:'neuraldeep'}};
const back = {expectedRevision:2,transitionId:'workspace-return',destination:{connectorId:'codex',chatId:chat}};
const value = folder => JSON.parse(readFileSync(path.join(folder,'response.json'),'utf8')).message;
const installedCli = process.env.PRITHA_CODEX_CHAT_CLI_BIN || process.env.CODEX_BIN || 'codex';
const hasMacCli = process.platform === 'darwin' && spawnSync(installedCli,['--version'],{timeout:5000}).status === 0;

async function setup(t,launch = () => assert.fail('Switching must not dispatch a turn'), connectorId='neuraldeep',directOptions={}) {
  const host=await workspaceHost(t,chat),{stateRoot}=host;
  const config = {modelId:connectorId==='claude'?'claude-sonnet-5-5':connectorId==='deepseek'?'deepseek-flash':'qwen3.8-27b',reasoningEffort:connectorId==='claude'?'medium':'none',timeoutMs:45000,sandbox:'workspace-write'};
  if(connectorId==='google')Object.assign(config,{modelId:'gemini-fixture-exact',transport:'antigravity-cli',reasoningEffort:'default'});
  if(connectorId==='cursor')Object.assign(config,{modelId:'grok-fixture-exact',transport:'grok-build',reasoningEffort:'default'});
  const caps = {tools:true,approvals:true,sandbox:'host-enforced'};
  const direct=connectorId==='deepseek' ? new CompatibleProviderService({
    connectorId,root:appRoot,stateRoot,codexBin:installedCli,
    readCredential:id=>{assert.equal(id,connectorId);return 'LOCAL_FIXTURE_ONLY';},
    fetchImpl:async(url,request)=>{
      assert.equal(request.headers.authorization,'Bearer LOCAL_FIXTURE_ONLY');
      assert.equal(request.method,'GET');
      if(url==='https://api.deepseek.com/models')return Response.json({object:'list',data:[{object:'model',owned_by:'deepseek',id:'deepseek-flash'}]});
      assert.equal(url,'https://api.deepseek.com/user/balance');
      return Response.json({is_available:true,balance_infos:[{currency:'USD',total_balance:'1.00'}]});
    },...directOptions,
  }) : ['google','cursor'].includes(connectorId)?directOptions.service({root:appRoot,stateRoot}):null;
  const openExternal=()=>workspaceBackend(host,connectorId,{
    configuration:()=>({...config}),preflight:async binding=>direct?(await direct.require(binding.executionConfig)).capabilities:{...caps},launch,
    ...(direct?{resolveConfiguration:preset=>direct.pinConfiguration(preset),beforeRequest:binding=>['google','cursor'].includes(connectorId)?direct.assertAccount(binding.executionConfig.credentialIdentity):direct.require(binding.executionConfig)}:{}),
  },(_modelId,preset)=>direct?direct.snapshot(preset || config):Promise.resolve({status:'ready',capabilities:caps}));
  const external=openExternal();
  const gateway=host.connect([[connectorId,external]],connectorId);
  return {...host,gateway,external,config,caps,openExternal};
}

// Only the upstream Responses service is simulated. The installed CLI issues the
// declared MCP calls, and Pritha owns their receipts, sandbox and approval broker.
function syntheticModel(commandDecision, editError, connectorId='neuraldeep', queuedText) {
  const probe = {requests:0,results:[],error:null};
  let edit;
  const command = {operation_id:'check-response-01',argv:['node','check-response.mjs'],timeout_ms:10000};
  const fetchImpl = async (url,request) => {
    try {
      assert.equal(String(url),connectorId==='deepseek'?'https://api.deepseek.com/responses':'https://api.neuraldeep.ru/v1/responses');
      assert.equal(request.headers.get('authorization'),'Bearer LOCAL_FIXTURE_ONLY');
      const body = JSON.parse(request.body), step = ++probe.requests;
      const last = body.input.findLast(item=>item.type === 'function_call_output');
      const result = JSON.stringify(last?.output ?? '');
      if (last) probe.results.push(result);
      if (connectorId==='deepseek'){assert.equal(body.model,'deepseek-flash');assert.equal(body.previous_response_id,undefined);assert.equal(body.store,false);assert.equal(request.headers.has('HTTP-Referer'),false);}
      let name,args;
      switch (step) {
        case 1:
          probe.input=body.input.flatMap(item=>Array.isArray(item.content)?item.content.map(block=>block.text || ''):[]).join('\n');
          name='read_file'; args={path:'response.json'}; break;
        case 2: {
          assert.match(result,/codex-wip/);
          const digest = result.match(/[a-f0-9]{64}/)?.[0];
          assert.ok(digest,'read_file must return the actual file revision to the model');
          edit={operation_id:'review-response-01',path:'response.json',expected_sha256:digest,old_text:'codex-wip',new_text:'codex-wip / reviewed'};
          name='edit_file'; args=edit; break;
        }
        case 3:
          if (editError) { assert.ok(result.includes(editError),result); break; }
          assert.match(result,/completed/); name='edit_file'; args=edit; break;
        case 4: assert.match(result,/completed/); name='run_command'; args=command; break;
        case 5: assert.match(result,commandDecision==='accept'?/API response verified/:/declined/); name='run_command'; args=command; break;
        case 6: assert.match(result,commandDecision==='accept'?/API response verified/:/declined/); break;
        case 7:
          assert.ok(probe.resumed);
          if(queuedText){
            assert.equal(probe.searchUserText,queuedText);
            assert.ok(JSON.stringify(body.input).includes(queuedText));
            break;
          }
          assert.equal(connectorId,'deepseek');
          assert.match(JSON.stringify(body.input),/Review finished/);
          assert.equal(body.input.filter(item=>JSON.stringify(item).includes('Pritha Task Chat handoff v1')).length,1);
          break;
        default: assert.fail('Unexpected provider request');
      }
      if (name) assert.ok(body.tools.some(tool=>tool.name==='mcp__pritha__'+name));
      const item = name ? {type:'function_call',name:'mcp__pritha__'+name,id:'fc_'+step,call_id:'call_'+step,status:'completed',arguments:JSON.stringify(args)}
        : {type:'message',role:'assistant',id:'message_done',status:'completed',content:[{type:'output_text',text:'Review finished.',annotations:[]}]};
      const response = {id:'resp_'+step,model:body.model,status:'completed',output:[item],usage:{input_tokens:15,output_tokens:8,total_tokens:23}};
      const frame=JSON.stringify({type:'response.completed',sequence_number:0,response});
      return new Response(connectorId==='deepseek'?'event: response.completed\ndata: '+frame+'\n\n':'data: '+frame+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
    } catch (error) { probe.error = error; throw error; }
  };
  return {probe,launch:options=>{
    probe.searchUserText=options.searchUserText;
    probe.resumed=options.resume;
    if(connectorId==='deepseek'){
      return startCompatibleRun({...options,connectorId,root:appRoot,codexBin:installedCli},{readCredential:id=>{assert.equal(id,connectorId);return 'LOCAL_FIXTURE_ONLY';},fetchImpl});
    }
    return startNeuralDeepRun({...options,root:appRoot,codexBin:installedCli},{readCredential:()=> 'LOCAL_FIXTURE_ONLY',fetchImpl});
  }};
}

async function waitRequest(h,target,kind,probe,timeoutMs=30000,logicalChat=chat) {
  const end = Date.now()+timeoutMs;
  do {
    if (probe.error) throw probe.error;
    const request = h.external.core.pendingRequests(target).find(r=>r.kind===kind && r.presentation.state==='pending');
    if (request) {
      const detail = await h.gateway.threadDetail(logicalChat);
      const visible = detail.pendingRequests.find(row=>row.requestId===request.requestId);
      assert.equal(visible?.chatId,logicalChat);
      return visible;
    }
    if (!h.external.core.active.has(target)) {
      const turn=h.external.core.registry.turnsPage(target).data.at(-1);
      assert.fail('Turn ended before '+kind+': '+JSON.stringify(turn?.error)+' (provider requests: '+probe.requests+')');
    }
    await delay(50);
  } while (Date.now()<end);
  assert.fail('Timed out waiting for '+kind);
}

for (const decision of ['accept','decline']) {
  test('NeuralDeep uses the dirty Codex worktree with its own file and command approvals: '+decision,
    {skip:!hasMacCli && 'Requires the installed macOS CLI and host sandbox',timeout:85000},async t=>{
    const {launch,probe} = syntheticModel(decision);
    const h = await setup(t,launch);
    assert.equal((await h.gateway.previewWorkspaceHandoff(chat)).available,true);
    assert.equal(h.external.core.registry.list().data.length,0);
    const receipt = await h.gateway.switchSession(chat,there);
    assert.deepEqual(await h.gateway.switchSession(chat,there),receipt);
    const target = h.store.active(chat).session.chatId;
    assert.equal(h.external.core.require(target).workspace.cwd,h.f.worktree);
    const input={clientMessageId:'review_fixture_turn',input:[{type:'text',text:h.f.nextMessage.text}]};
    await h.gateway.startTurn(chat,input);
    const finished = h.external.core.active.get(target).completion;
    const approval = await waitRequest(h,target,'file_change_approval',probe);
    assert.equal(approval.presentation.path,'response.json');
    assert.equal(value(h.f.worktree),'codex-wip');
    assert.equal(h.execution.claim(['workspace:'+h.f.worktree],'other-tab',{kind:'turn'}),null);
    await assert.rejects(h.gateway.switchSession(chat,back),{code:'workspace_handoff_busy'});
    const answer=(request,choice,id)=>h.gateway.answerRequest(chat,{requestId:request.requestId,revision:request.presentation.revision,clientMessageId:id,decision:choice});
    await answer(approval,'accept','approve_fixture_edit');
    const testApproval = await waitRequest(h,target,'command_approval',probe);
    assert.deepEqual(testApproval.presentation.command,['node','check-response.mjs']);
    assert.equal(testApproval.presentation.network,'disabled');
    assert.notEqual(testApproval.requestId,approval.requestId);
    assert.equal(value(h.f.worktree),'codex-wip / reviewed');
    const countFile = path.join(h.f.worktree,'.check-runs');
    assert.equal(existsSync(countFile),false);
    await answer(testApproval,decision,'answer_fixture_command');
    await finished;
    if (probe.error) throw probe.error;
    assert.equal(probe.requests,6);
    assert.equal(h.external.core.registry.turnsPage(target).data.at(-1).status,'completed');
    const operations=h.execution.listIntents({kind:'provider-tool',chatId:target});
    assert.equal(operations.length,2);
    assert.equal(operations.find(row=>row.tool==='edit_file').state,'completed');
    const facts=h.external.core.workspaceObservations(target,operations[0].turnId);
    assert.equal(facts.observations.find(row=>row.kind==='verified_file_change').path,'response.json');
    assert.equal(facts.observations.some(row=>row.kind==='declined_operation'),decision==='decline');
    const command=operations.find(row=>row.tool==='run_command');
    assert.equal(command.state,decision==='accept'?'completed':'declined');
    const result=JSON.parse(readFileSync(command.resultFile,'utf8'));
    if (decision==='accept') {
      assert.equal(readFileSync(countFile,'utf8'),'run\n');
      assert.equal(result.exitCode,0); assert.match(result.output,/API response verified/);
    } else assert.equal(existsSync(countFile),false);
    assert.equal(value(h.f.source),'source-only'); assert.equal(value(h.f.clean),'base');
    assert.equal(execFileSync('git',['rev-parse','HEAD'],{cwd:h.f.worktree,encoding:'utf8'}).trim(),h.f.baseRevision);
    await h.gateway.switchSession(chat,back);
    assert.deepEqual(h.resumed,[[h.f.sessions.codex,h.f.worktree]]);
    assert.equal((await h.gateway.threadDetail(chat)).thread.chatId,chat);
    const savedTurn=(await h.gateway.historyPage(chat)).data.at(-1);
    const savedItems=await h.gateway.historyItems(chat,savedTurn.turnId,savedTurn.history.itemsRef);
    const commandItems=savedItems.data.filter(item=>item.toolName==='run_command');
    assert.ok(commandItems.length>0);
    assert.ok(commandItems.every(item=>item.status===command.state),JSON.stringify(commandItems.map(item=>item.status)));
  });
}

for(const decision of ['accept','decline']) test('two Task Chat clients keep a queued follow-up with NeuralDeep during command approval: '+decision,
  {skip:!hasMacCli,timeout:85000},async t=>{
    const queuedText='Acknowledge this queued follow-up.';
    const {launch,probe}=syntheticModel(decision,undefined,'neuraldeep',queuedText);
    const h=await setup(t,launch);
    const first=await threadRoutes(h.gateway,chat,h.modules), second=await threadRoutes(h.gateway,chat,h.modules);
    await h.gateway.switchSession(chat,there);
    const target=h.store.active(chat).session.chatId;
    const review={id:'review_original_codex',revision:2,route:{connectorId:'codex',transport:'codex-app-server',modelId:h.binding.modelId},
      context:{messages:[],commandResults:false},needs:{required:['command']}};
    const confirm=preview=>({id:review.id,version:preview.version,confirm:true,
      ...(preview.fit.status==='review'?{acceptLimitations:preview.version}:{})});
    const initial=await second.transition('preview',review);
    assert.equal(initial.status,200,initial.error?.code);
    const stale=confirm(initial.data);
    // Hold the queue timer to observe the interval after the first command finishes.
    // The test releases the real queue pump on the same saved predecessor.
    const schedule=t.mock.method(h.external.core,'scheduleQueues',()=>{});
    const work={clientMessageId:'work_awaiting_approval',expectedConversationRevision:2,input:[{type:'text',text:h.f.nextMessage.text}]};
    assert.equal((await first.post(work)).status,202);
    const finished=h.external.core.active.get(target).completion;
    const file=await waitRequest(h,target,'file_change_approval',probe);
    const answer=(request,choice,id)=>({requestId:request.requestId,revision:request.presentation.revision,clientMessageId:id,decision:choice});
    assert.equal((await first.answer(answer(file,'accept','approve_file_edit'))).status,200);
    const command=await waitRequest(h,target,'command_approval',probe);
    const queued={clientMessageId:'queued_follow_up',expectedConversationRevision:2,input:[{type:'text',text:queuedText}]};
    const enqueued=await second.enqueue(queued);
    assert.equal(enqueued.status,200);
    const queue=(await enqueued.json()).data;
    assert.equal(queue.length,1);
    assert.deepEqual((await (await second.enqueue(queued)).json()).data,queue);
    async function blocked(){
      const response=await second.transition('commit',stale);
      assert.equal(response.status,409);
      assert.ok(['conversation_session_busy','workspace_handoff_busy'].includes(response.error.code),response.error.code);
      assert.equal(h.store.active(chat).revision,2);
      assert.equal(h.store.active(chat).session.chatId,target);
    }
    await blocked();
    assert.equal((await second.answer(answer(file,'accept','approve_file_edit'))).status,200);
    assert.equal((await waitRequest(h,target,'command_approval',probe)).requestId,command.requestId);
    assert.equal((await first.answer(answer(command,decision,'decide_pending_command'))).status,200);
    await finished;
    if(probe.error)throw probe.error;
    assert.equal((await h.gateway.threadDetail(chat)).activeTurnId,null);
    assert.equal((await h.gateway.queuedMessages(chat))[0].id,queue[0].id);
    await blocked();
    schedule.mock.restore();
    await h.external.core.drainQueue(target);
    await h.external.core.active.get(target)?.completion;
    if(probe.error)throw probe.error;
    assert.equal(probe.requests,7);
    const ready=await second.transition('preview',review);
    assert.equal(ready.status,200,ready.error?.code);
    const receipt=await second.transition('commit',confirm(ready.data));
    assert.equal(receipt.status,200,receipt.error?.code);
    assert.equal(receipt.data.revision,3);
    assert.deepEqual((await first.transition('commit',confirm(ready.data))).data,receipt.data);
    h.store.close();
    assert.equal((await first.detail()).data.conversation.connectorId,'codex');
    assert.deepEqual((await h.gateway.historyPage(chat)).data.slice(-2).map(turn=>turn.clientMessageId),
      [work.clientMessageId,queued.clientMessageId]);
    for(const input of [work,queued]){
      const {data}=await second.messageReceipt(input.clientMessageId);
      assert.deepEqual([data.receipt.connectorId,data.receipt.revision,data.receipt.status],['neuraldeep',2,'completed']);
    }
    assert.equal((await second.enqueue(queued)).status,409);
    assert.equal(probe.requests,7);
    assert.equal(value(h.f.worktree),'codex-wip / reviewed');
    const runs=path.join(h.f.worktree,'.check-runs');
    assert.deepEqual(existsSync(runs)?readFileSync(runs,'utf8').trim().split('\n'):[],decision==='accept'?['run']:[]);
  });

test('a reviewed read-only switch delivers dialogue once without sharing workspace tools, evidence or attachments',async t=>{
  const outbound=[],result='fixture-response/84';
  const h=await setup(t,async options=>{
    assert.equal(options.sandbox,'read-only');
    assert.equal(options.textOnly,true);
    assert.equal(options.hostExecutionContext,undefined);
    assert.equal(options.approve,undefined);
    assert.ok(options.cwd.startsWith(h.stateRoot+path.sep));
    assert.deepEqual(readdirSync(options.cwd),[]);
    outbound.push(options.prompt);
    const sessionId='11111111-2222-4333-8444-555555555555';
    const completion=(async()=>{
      await options.beforeStart({identity:'a'.repeat(64),evidence:{fixture:true}});
      await options.onEvent({type:'thread.started',thread_id:sessionId});
      await options.onEvent({type:'item.completed',item:{type:'agent_message',id:'answer',text:result,phase:'final_answer',status:'completed'}});
      return {ok:true,sessionId,processTreeExited:true};
    })();
    return {completion,stop:()=>false};
  });
  const client='readonly_test_chat',workspace=await prepareTaskWorkspace({coordinator:h.execution,id:client,
    source:h.f.source,directory:h.stateRoot,mode:'read-only'});
  await h.native.store.patch(chat,{clientThreadId:client,workspace,sandbox:'read-only'});
  h.rpcThread.cwd=workspace.cwd;
  const original=h.rpcThread.turns[0];
  original.items[0].content=[{type:'text',text:'Exclude this message from the handoff.'}];
  original.items[1].text='fixture-response';
  h.config.sandbox='read-only';
  const provider=h.native.runtime.provider;
  h.native.runtime.provider=async id=>{const p=await provider(id);p.view.capabilities.turnWithoutEnvironment=true;return p;};
  const http=await threadRoutes(h.gateway,chat,h.modules);
  const request={id:'review_readonly_out',revision:1,route:{connectorId:'neuraldeep',transport:'codex-cli',modelId:h.config.modelId},
    context:{messages:'visible',commandResults:false,workspaceObservations:false}};
  async function review(input) {
    const response=await http.transition('preview',input,'?packet=1');
    assert.equal(response.status,200,JSON.stringify(response.error));
    return response.data;
  }
  async function commit(view) {
    const input={id:view.id,version:view.version,confirm:true,acceptLimitations:view.version};
    const response=await http.transition('commit',input);
    assert.equal(response.status,200,JSON.stringify(response.error));
    assert.deepEqual((await http.transition('commit',input)).data,response.data);
  }
  assert.equal((await http.detail()).data.textOnlyHandoff,true);
  for(const key of ['commandResults','workspaceObservations']){
    const rejected=await http.transition('preview',{...request,context:{...request.context,[key]:true}});
    assert.equal(rejected.error.code,'workspace_handoff_read_only');
  }
  await assert.rejects(h.gateway.previewWorkspaceHandoff(chat),{code:'workspace_handoff_read_only'});
  await assert.rejects(verifyHandoffWorkspace(h.execution,{...workspace,id:'unbound_workspace'},workspace.source,'read-only',true),{code:'workspace_handoff_unverified'});
  await assert.rejects(verifyHandoffWorkspace(h.execution,workspace,workspace.source,'workspace-write',true),{code:'workspace_handoff_read_only'});
  const other=await http.transition('preview',{...request,route:{connectorId:'claude',transport:'claude-code',modelId:'fixture'}});
  assert.equal(other.error.code,'provider_scope_unavailable');
  assert.equal((await review({...request,needs:{required:['command']}})).fit.status,'blocked');
  assert.equal((await review({...request,needs:{required:['chain']}})).fit.status,'blocked');
  const first=await review(request);
  assert.equal(first.workspace.textOnly,true);
  const exclude=first.context.choices.filter(row=>row.role==='user').map(row=>row.id);
  const selected=await review({...request,excluded:exclude});
  assert.deepEqual(selected.context.outgoing,[{role:'assistant',source:'codex',text:'fixture-response'}]);
  await commit(selected);
  const target=h.store.active(chat).session.chatId,binding=h.external.core.require(target);
  assert.equal(binding.workspace.id,workspace.id);
  assert.equal(binding.executionConfig.sandbox,'read-only');
  assert.equal(binding.executionConfig.textOnly,true);
  const message={clientMessageId:'readonly_external_turn',input:[{type:'text',text:'Use the previous answer.'}]};
  await assert.rejects(h.gateway.startTurn(chat,{...message,clientMessageId:'readonly_attachment',attachments:['old-upload']}),{code:'provider_scope_unavailable'});
  await h.gateway.startTurn(chat,message);
  await h.external.core.active.get(target)?.completion;
  await h.gateway.startTurn(chat,message);
  assert.equal(outbound.length,1);
  assert.match(outbound[0],/fixture-response/);
  assert.doesNotMatch(outbound[0],/Exclude this message/);
  const back=await review({...request,id:'review_readonly_back',revision:2,route:{connectorId:'codex',transport:'codex-app-server',modelId:h.binding.modelId}});
  assert.equal(back.resumes,true);
  assert.equal(back.context.outgoing.filter(entry=>entry.text===result).length,1);
  await commit(back);
  assert.equal(h.store.active(chat).session.nativeId,h.binding.nativeThreadId);
  const delivery=h.store.handoffs.prepare(chat,'readonly_native_turn',{inputBytes:64});
  assert.equal(packet(delivery.text).entries.filter(entry=>entry.text===result).length,1);
  h.store.handoffs.confirm(chat,'readonly_native_turn');
  await http.detail();await http.page();
  assert.equal(h.store.handoffs.prepare(chat,'readonly_next_turn',{inputBytes:64}),null);
});

test('workspace checks reject a read-only source or target, missing tools, a busy folder and a different branch before activation',async t=>{
  const h=await setup(t);
  async function blocked(code) {
    await assert.rejects(h.gateway.previewWorkspaceHandoff(chat),{code});
    await assert.rejects(h.gateway.switchSession(chat,there),{code});
    assert.equal(h.store.active(chat),null);
    assert.equal(h.external.core.registry.list().data.length,0);
  }
  const requireBinding=h.native.requireBinding.bind(h.native);
  h.native.requireBinding=async id=>({...await requireBinding(id),sandbox:'read-only'});
  await blocked('workspace_handoff_read_only');
  h.native.requireBinding=requireBinding;
  h.config.sandbox='read-only'; await blocked('workspace_handoff_read_only');
  h.config.sandbox='workspace-write'; h.caps.approvals=false; await blocked('workspace_handoff_tools_unavailable');
  h.caps.approvals=true; h.caps.sandbox='unavailable'; await blocked('workspace_handoff_tools_unavailable');
  h.caps.sandbox='host-enforced';
  const lease=h.execution.claim(['workspace:'+h.f.worktree],'another-editor',{kind:'turn'});
  try { await blocked('workspace_handoff_busy'); } finally { lease.release(); }
  await assert.rejects(h.gateway.switchSession(chat,{...there,destination:{...there.destination,cwd:h.f.clean}}),{code:'invalid_request'});
  execFileSync('git',['switch','-q','-c','fixture-alternate'],{cwd:h.f.worktree});
  await blocked('workspace_handoff_unverified');
  assert.equal(value(h.f.worktree),'codex-wip');
});

test('DeepSeek connection failures preserve the original Codex thread before any new session is created',async t=>{
  let key='',mode='missing',requests=0;
  const h=await setup(t,()=>assert.fail('preflight must prevent inference'),'deepseek',{
    readCredential:()=>key,
    fetchImpl:async url=>{
      requests++;
      assert.equal(new URL(url).origin,'https://api.deepseek.com');
      if(mode==='unauthorized')return new Response(null,{status:401});
      if(url.endsWith('/models'))return Response.json({object:'list',data:mode==='missing-model'?[]:[{object:'model',owned_by:'deepseek',id:'deepseek-flash'}]});
      return Response.json({is_available:mode!=='over-budget',balance_infos:[]});
    },
  });
  const outward={...there,destination:{connectorId:'deepseek'},context:{messages:'visible',commandResults:false}};
  for(const [condition,code] of [['missing','provider_pending_auth'],['unauthorized','provider_pending_auth'],['missing-model','provider_model_unavailable'],['over-budget','provider_billing_required']]){
    mode=condition;key=mode==='missing'?'':'SYNTHETIC_'+condition;
    await assert.rejects(h.gateway.previewWorkspaceHandoff(chat,'deepseek'),{code});
    await assert.rejects(h.gateway.switchSession(chat,outward),{code});
    assert.equal(h.store.active(chat),null);assert.equal(h.external.core.registry.list().data.length,0);
    assert.equal((await h.gateway.threadDetail(chat)).thread.chatId,chat);
    assert.equal((await h.gateway.historyPage(chat)).data[0].userMessage.markdown,apiRequirement);
    assert.equal(value(h.f.worktree),'codex-wip');
    if(mode==='missing')assert.equal(requests,0);
  }
  await assert.rejects(h.gateway.previewWorkspaceHandoff(chat,'openrouter'),{code:'invalid_request'});
});

test('an oversized DeepSeek handoff preserves history and allows a return before an inference request',async t=>{
  let launches=0;
  const h=await setup(t,()=>{launches++;assert.fail('Context does not fit');},'deepseek',{probeCli:async()=>({available:true,version:'0.153.0'}),probeSandbox:()=>true,fetchImpl:async url=>{
    if(url==='https://api.deepseek.com/models')return Response.json({object:'list',data:[{object:'model',owned_by:'deepseek',id:'deepseek-flash',context_window:32768,max_output_tokens:4096}]});
    assert.equal(url,'https://api.deepseek.com/user/balance');
    return Response.json({is_available:true,balance_infos:[]});
  }});
  await h.gateway.switchSession(chat,{...there,destination:{connectorId:'deepseek'},context:{messages:'visible',commandResults:false}});
  const target=h.store.active(chat).session.chatId;
  await assert.rejects(h.gateway.startTurn(chat,{clientMessageId:'large_direct_context',input:[{type:'text',text:'checkpoint '.repeat(3500)}]}),{code:'handoff_context_too_large'});
  assert.equal(launches,0);assert.equal(h.external.core.registry.turnsPage(target).data.length,0);
  assert.equal(h.store.handoffs.summaryView(chat).delivery,null);
  await h.gateway.switchSession(chat,back);
  assert.equal(h.store.active(chat).session.nativeId,h.f.sessions.codex);
  assert.equal((await h.gateway.historyPage(chat)).data[0].userMessage.markdown,apiRequirement);
});

for(const responseMode of ['wrong-model','broken-stream','interrupt']) test('DeepSeek preserves the original thread after '+responseMode, {skip:!hasMacCli,timeout:60000},async t=>{
  let calls=0,dispatched;
  const started=new Promise(resolve=>dispatched=resolve);
  const h=await setup(t,options=>startCompatibleRun({...options,connectorId:'deepseek',root:appRoot,codexBin:installedCli},{
    readCredential:()=> 'LOCAL_FIXTURE_ONLY',fetchImpl:async(url,{signal})=>{
      calls++;assert.equal(url,'https://api.deepseek.com/responses');dispatched();
      if(responseMode==='interrupt')return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
      if(responseMode==='broken-stream')return new Response('event: response.created\ndata: {"type":"response.created","response":{"model":"deepseek-flash"}}\n\n',{headers:{'content-type':'text/event-stream'}});
      const response={type:'response.completed',response:{id:'wrong_model',model:'deepseek-v4-pro',status:'completed',output:[{type:'function_call',name:'mcp__pritha__edit_file',id:'call',call_id:'call',arguments:'{}',status:'completed'}]}};
      return new Response('event: response.completed\ndata: '+JSON.stringify(response)+'\n\n',{headers:{'content-type':'text/event-stream'}});
    },
  }),'deepseek');
  const ids=seedContext(h);
  await h.gateway.switchSession(chat,{...there,destination:{connectorId:'deepseek'},context:{messages:ids,commandResults:false}});
  const target=h.store.active(chat).session.chatId;
  const attempt=await h.gateway.startTurn(chat,{clientMessageId:'direct_failure_attempt',input:[{type:'text',text:'Review the workspace.'}]});
  const completion=h.external.core.active.get(target).completion;
  if(responseMode==='interrupt'){
    await started;
    await h.gateway.controlTurn(chat,{action:'interrupt',expectedTurnId:attempt.accepted.turn.turnId,clientMessageId:'interrupt_direct_turn'});
  }
  await completion;
  const turn=h.external.core.registry.turnsPage(target).data.at(-1);
  assert.equal(turn.status,responseMode==='interrupt'?'interrupted':'failed');assert.equal(calls,1);
  assert.equal(h.external.core.pendingRequests(target).length,0);assert.equal(value(h.f.worktree),'codex-wip');
  if(responseMode!=='wrong-model'){
    assert.equal(h.store.handoffs.summaryView(chat).delivery,'sending');
    await assert.rejects(h.gateway.switchSession(chat,back),{code:'handoff_delivery_unconfirmed'});
    assert.equal((await h.gateway.threadDetail(chat)).thread.chatId,chat);
    return;
  }
  assert.equal(turn.error.code,'provider_model_identity_mismatch');
  assert.equal(h.store.handoffs.summaryView(chat).delivery,'rejected');
  await assert.rejects(h.gateway.startTurn(chat,{clientMessageId:'another_attempt',input:[{type:'text',text:'Repeat.'}]}),{code:'handoff_delivery_rejected'});
  assert.equal(calls,1);
  await h.gateway.switchSession(chat,{...back,context:{messages:[],commandResults:false}});
  assert.equal(h.store.active(chat).session.nativeId,h.f.sessions.codex);
  assert.equal((await h.gateway.threadDetail(chat)).thread.chatId,chat);
  const recent=await h.gateway.historyPage(chat);assert.ok(recent.olderCursor);
  const older=await h.gateway.historyPage(chat,recent.olderCursor);
  const original=older.data.find(row=>row.userMessage.markdown===apiRequirement);
  assert.ok(original);assert.equal((await h.gateway.historyContent(chat,'user',original.userMessage.contentRef)).text,apiRequirement);
});

test('a prepared session stays private across failed activation, retry is pinned and an unconfirmed outcome blocks the return',async t=>{
  const h=await setup(t);
  const history=h.native.historyPage.bind(h.native);
  h.native.historyPage=async()=>{throw Object.assign(new Error('Fixture history gap'),{code:'conversation_history_gap'});};
  await assert.rejects(h.gateway.switchSession(chat,there),{code:'conversation_history_gap'});
  const [prepared]=h.external.core.registry.list().data;
  assert.equal(h.store.active(chat),null);
  assert.deepEqual((await h.gateway.listThreads({})).data.map(row=>row.chatId),[chat]);
  assert.throws(()=>h.gateway.startTurn(prepared.chatId,{clientMessageId:'unbound_send',input:[{type:'text',text:'Should be blocked'}]}),{code:'conversation_session_internal'});
  const reopened=new conversations.TaskConversations({stateRoot:h.store.stateRoot,file:h.store.file});
  try { assert.equal(reopened.owner(prepared.chatId),chat); } finally { reopened.close(); }
  h.native.historyPage=history;
  h.config.modelId='a-later-default';
  await h.gateway.switchSession(chat,there);
  assert.equal(h.store.active(chat).session.modelId,prepared.modelId);
  assert.equal(h.store.active(chat).session.chatId,prepared.chatId);
  assert.equal(h.external.core.registry.list().data.length,1);
  const turnKey='turn:'+prepared.chatId+':interrupted_write';
  h.execution.reserveIntent(turnKey,'fixture-hash',{kind:'turn',chatId:prepared.chatId,clientMessageId:'interrupted_write'});
  h.execution.updateIntent(turnKey,{state:'unknown'});
  h.external.core.registry.mutate(prepared.chatId,row=>({...row,lastStatus:'system_error'}));
  await assert.rejects(h.gateway.switchSession(chat,back),{code:'workspace_handoff_unknown'});
  assert.equal(h.store.active(chat).session.chatId,prepared.chatId);
  h.execution.updateIntent(turnKey,{state:'interrupted',exitConfirmed:true});
  const opKey='provider-tool:lost-turn:edit-before-exit';
  h.execution.reserveIntent(opKey,'fixture-operation',{kind:'provider-tool',chatId:prepared.chatId,turnId:'lost-turn',tool:'edit_file'});
  h.execution.updateIntent(opKey,{state:'running'});
  await assert.rejects(h.gateway.switchSession(chat,back),{code:'workspace_handoff_unknown'});
  h.execution.updateIntent(opKey,{state:'completed'});
  const original=h.native.runtime.connection;
  h.native.runtime.connection=async()=>({ensureThreadLoaded:async()=> 'a-different-model'});
  await assert.rejects(h.gateway.switchSession(chat,back),{code:'conversation_session_mismatch'});
  assert.equal(h.store.active(chat).session.chatId,prepared.chatId);
  h.native.runtime.connection=original;
  await h.gateway.switchSession(chat,back);
  assert.equal(h.store.active(chat).session.chatId,chat);
});

for (const change of ['file','permissions']) {
  test('a pending NeuralDeep edit rechecks '+change+' after the approval', {skip:!hasMacCli && 'Requires the installed macOS CLI and host sandbox',timeout:60000},async t=>{
    const code=change==='file'?'provider_tool_file_changed':'workspace_handoff_read_only';
    const {launch,probe}=syntheticModel('accept',code);
    const h=await setup(t,launch);
    await h.gateway.switchSession(chat,there);
    const target=h.store.active(chat).session.chatId;
    await h.gateway.startTurn(chat,{clientMessageId:'pending_change_test',input:[{type:'text',text:h.f.nextMessage.text}]});
    const finished=h.external.core.active.get(target).completion;
    const approval=await waitRequest(h,target,'file_change_approval',probe);
    if (change==='file') writeFileSync(path.join(h.f.worktree,'response.json'),JSON.stringify({message:'operator edit'})+'\n');
    else h.config.sandbox='read-only';
    await h.gateway.answerRequest(chat,{requestId:approval.requestId,revision:approval.presentation.revision,clientMessageId:'approve_changed_fixture',decision:'accept'});
    await finished;
    if (probe.error) throw probe.error;
    const [operation]=h.execution.listIntents({kind:'provider-tool',chatId:target});
    assert.equal(operation.state,'failed');
    assert.equal(JSON.parse(readFileSync(operation.resultFile,'utf8')).output,code);
    assert.equal(value(h.f.worktree),change==='file'?'operator edit':'codex-wip');
    assert.equal(existsSync(path.join(h.f.worktree,'.check-runs')),false);
  });
}


const nativeItemId = load('normalize').itemIdFor;
const clarification = 'Уточнение пользователя. Сохрани ключ message и строковое значение.';
const longAnswer = 'Проверили формат. '.repeat(190) + 'Конец исходного сообщения.';
function seedContext(h) {
  const turns=h.rpcThread.turns;
  turns[0].items.push(
    {id:'clarify',type:'userMessage',content:[{type:'text',text:clarification}]},
    {id:'old_answer',type:'agentMessage',phase:'final_answer',text:longAnswer},
    {id:'private_work',type:'reasoning',summary:['PRIVATE_REASONING_FIXTURE']},
    {id:'old_tool',type:'mcpToolCall',tool:'run_command',arguments:{data:'PRIVATE_TOOL_ARGUMENT'},status:'completed',result:{content:[{type:'text',text:'FALSE_RECEIPT'}]}},
    {id:'activity_note',type:'agentMessage',phase:'commentary',text:'PRIVATE_ACTIVITY_TEXT'},
    {id:'system',type:'hookPrompt',text:'PRIVATE_HOOK_TEXT'});
  for(let n=1;n<23;n++) turns.push({id:'older'+n,status:'completed',startedAt:1700000000+n,completedAt:1700000001+n,items:[
    {type:'userMessage',id:'u'+n,content:[{type:'text',text:'EXCLUDED_USER_TEXT '+n}]},
  ]});
  turns.at(-1).items.push({type:'agentMessage',id:'permission',phase:'final_answer',
    text:'Search public sources. Authorization: Bearer syntheticFakeCredentialExample. Previous file attachment:11111111-2222-3333-4444-555555555555'});
  return ['turn1:user','clarify','old_answer','permission'].map(id=>nativeItemId(chat,id));
}
function packet(text) {
  const begin = text.indexOf('{"deliveryId":');
  assert.ok(begin>=0,'The recipient must actually receive the context on its wire input');
  return JSON.parse(text.slice(begin).split('\n')[0]);
}
function nativeRecorder(h, loseResponse) {
  const sends=[];
  h.native.runtime.connection=async()=>({
    ensureThreadLoaded:async(id,cwd)=>{assert.equal(id,h.f.sessions.codex);if(cwd)assert.equal(cwd,h.f.worktree);return h.binding.modelId;},
    isRunning:()=>true,generation:1,
    request:async(method,params)=>{
      assert.equal(method,'turn/start'); assert.equal(params.threadId,h.f.sessions.codex);
      assert.equal(params.model,h.binding.modelId); assert.equal(params.cwd,h.f.worktree);
      sends.push(params);
      const n=sends.length, id='return-native-'+n;
      const evidence=n===1 ? packet(params.input.at(-1).text).entries.filter(e=>e.kind==='verified_command_result') : [];
      const answer=JSON.stringify({message:evidence.length ? evidence[0].output.trim() : 'Follow-up complete.'});
      const turn={id,status:'completed',startedAt:1800000000+n,completedAt:1800000001+n,items:[
        {type:'userMessage',id:'return-u'+n,...(loseResponse ? {content:[{type:'text',text:params.input.map(part=>part.text).join('\n')}]} : {clientId:params.clientUserMessageId,content:params.input})},
        {type:'agentMessage',id:'return-a'+n,phase:'final_answer',text:answer},
      ]};
      h.rpcThread.turns.push(turn); h.native.historyReader.invalidateChat(chat);
      if(loseResponse && n===1) throw new Error('connection closed');
      return {turn};
    },
  });
  return sends;
}

for(const connectorId of ['neuraldeep','claude','deepseek']) {
  test('selected dialogue and one verified result on the wire through '+connectorId+' and back to the original Codex session',
    {skip: (connectorId==='claude' ? process.platform!=='darwin' : !hasMacCli) && 'Requires the macOS task sandbox',timeout:85000},async t=>{
    const {launch,probe}=connectorId==='claude'?claudeHandoffSimulator(appRoot):syntheticModel('accept',undefined,connectorId);
    const h=await setup(t,launch,connectorId), ids=seedContext(h);
    const outward={...there,destination:{connectorId},context:{messages:ids,commandResults:false}};
    const returning={...back,context:{messages:'visible',commandResults:true}};
    const sends=nativeRecorder(h,connectorId==='neuraldeep');
    const transition=await h.gateway.switchSession(chat,outward);
    assert.deepEqual(await h.gateway.switchSession(chat,outward),transition);
    await assert.rejects(h.gateway.switchSession(chat,{...outward,context:{messages:'visible',commandResults:true}}),{code:'idempotency_conflict'});
    const target=h.store.active(chat).session.chatId;
    assert.equal((await h.gateway.threadDetail(chat)).thread.chatId,chat);
    assert.equal(probe.requests,0); assert.equal(sends.length,0);
    const input={clientMessageId:'work_fixture_stage4',input:[{type:'text',text:h.f.nextMessage.text}]};
    if (connectorId==='claude') {
      const queued=await h.gateway.enqueueMessage(chat,input,{waitForCapacity:true});
      assert.equal(queued[0].text,h.f.nextMessage.text);
      assert.equal(probe.requests,0);
      await h.external.core.drainQueue(target);
    } else await h.gateway.startTurn(chat,input);
    const finished=h.external.core.active.get(target).completion;
    for(const kind of ['file_change_approval','command_approval']) {
      const request=await waitRequest(h,target,kind,probe);
      await h.gateway.answerRequest(chat,{requestId:request.requestId,revision:request.presentation.revision,clientMessageId:'allow_'+kind,decision:'accept'});
    }
    await finished;
    if(probe.error) throw probe.error;
    const upstream=packet(probe.input);
    assert.equal(upstream.entries.length,4);
    assert.deepEqual(upstream.entries.slice(0,3).map(row=>row.text),[apiRequirement,clarification,longAnswer]);
    assert.match(upstream.entries[3].text,/\[REDACTED\]/);
    assert.doesNotMatch(probe.input,/PRIVATE_REASONING_FIXTURE|PRIVATE_TOOL_ARGUMENT|FALSE_RECEIPT|PRIVATE_ACTIVITY_TEXT|PRIVATE_HOOK_TEXT|EXCLUDED_USER_TEXT|syntheticFakeCredentialExample|11111111-2222-3333-4444-555555555555/);
    assert.equal(probe.searchUserText,h.f.nextMessage.text);
    assert.equal((await h.gateway.startTurn(chat,input)).replayed,true);
    const requests=probe.requests;
    const next=await h.gateway.switchSession(chat,returning);
    assert.deepEqual(await h.gateway.switchSession(chat,returning),next);
    assert.equal(sends.length,0); assert.equal(probe.requests,requests);
    assert.equal((await h.gateway.threadDetail(chat)).thread.chatId,chat);
    const reply={clientMessageId:'verify_fixture_stage4',input:[{type:'text',text:'Сообщи подтверждённый результат в исходном формате API.'}]};
    if(connectorId==='neuraldeep') {
      await assert.rejects(h.gateway.startTurn(chat,reply),{code:'fallback_confirmation_required'});
      h.store.close(); // Recover the lost acknowledgement using durable state and the original native thread.
    }
    await h.gateway.startTurn(chat,reply);
    assert.equal((await h.gateway.startTurn(chat,reply)).replayed,true);
    assert.equal(sends.length,1);
    const entries=packet(sends[0].input.at(-1).text).entries;
    assert.deepEqual(entries.filter(x=>x.role).map(x=>[x.role,x.text]),[['user',h.f.nextMessage.text],['assistant','Review finished.']]);
    const results=entries.filter(x=>x.kind==='verified_command_result');
    assert.equal(results.length,1);
    const [result]=results;
    assert.equal(result.source,connectorId); assert.equal(result.operationId,'check-response-01');
    assert.equal(result.exitCode,0); assert.equal(result.output.trim(),'API response verified.');
    for(const filename of ['response.json','check-response.mjs']) {
      const hash=createHash('sha256').update(readFileSync(path.join(h.f.worktree,filename))).digest('hex');
      assert.equal(result.files.find(file=>file.path===filename)?.sha256,hash);
    }
    assert.equal(sends[0].input[0].text,reply.input[0].text);
    const page=await h.gateway.historyPage(chat);
    const final=page.data.at(-1);
    assert.equal((await h.gateway.historyContent(chat,'user',final.userMessage.contentRef)).text,reply.input[0].text);
    assert.deepEqual(JSON.parse(final.items.at(-1).message.markdown),{message:'API response verified.'});
    const origin=page.data.find(turn=>turn.turnId===result.turn);
    assert.equal(origin.conversation.connectorId,connectorId);
    const items=await h.gateway.historyItems(chat,origin.turnId,origin.history.itemsRef);
    const proofs=items.data.filter(item=>item.kind==='command' && item.commandPreview==='Verified command result');
    assert.equal(proofs.length,1);
    assert.match((await h.gateway.historyContent(chat,proofs[0].id,proofs[0].contentRef)).text,/check-response-01/);
    const followup={clientMessageId:'another_fixture_question',input:[{type:'text',text:'Готово?'}]};
    await h.gateway.startTurn(chat,followup);
    assert.deepEqual(sends[1].input.map(part=>part.text),['Готово?']);
    assert.deepEqual(h.store.segments(chat).map(s=>s.session),[chat,target,chat]);
    assert.equal(readFileSync(path.join(h.f.worktree,'.check-runs'),'utf8'),'run\n');
    assert.equal(value(h.f.worktree),'codex-wip / reviewed'); assert.equal(value(h.f.source),'source-only'); assert.equal(value(h.f.clean),'base');
  });
}


function withholdToolReceipt(t,ledger,tool){
  const update=ledger.updateIntent.bind(ledger);
  let file;
  t.mock.method(ledger,'updateIntent',(key,patch,revision)=>{
    if(!file && patch.resultFile && ledger.getIntent(key)?.tool===tool){
      file=patch.resultFile;
      renameSync(file,file+'.withheld');
      update(key,{state:'unknown'},revision);
      throw Object.assign(new Error('Lost worker acknowledgement'),{code:'fixture_receipt_lost'});
    }
    return update(key,patch,revision);
  });
  return ()=>{assert.ok(file,'The host produced the tool receipt');return file;};
}

for (const lostTool of ['edit_file','run_command']) {
  test('an interrupted '+lostTool+' remains fenced until its exact private receipt returns', {skip:process.platform!=='darwin',timeout:60000},async t=>{
    const {launch,probe}=claudeHandoffSimulator(appRoot,lostTool);
    const h=await setup(t,launch,'claude');
    const outward={...there,destination:{connectorId:'claude'},context:{messages:'visible',commandResults:false}};
    const returning={...back,context:{messages:'visible',commandResults:true}};
    await h.gateway.switchSession(chat,outward);
    const target=h.store.active(chat).session.chatId;
    const withheld=withholdToolReceipt(t,h.external.core.execution,lostTool);
    const input={clientMessageId:'interrupted_review',input:[{type:'text',text:h.f.nextMessage.text}]};
    await h.gateway.startTurn(chat,input);
    const finished=h.external.core.active.get(target).completion;
    const kinds=lostTool==='edit_file'?['file_change_approval']:['file_change_approval','command_approval'];
    for(const kind of kinds) {
      const request=await waitRequest(h,target,kind,probe);
      await h.gateway.answerRequest(chat,{requestId:request.requestId,revision:request.presentation.revision,clientMessageId:'allow_'+kind,decision:'accept'});
    }
    await finished;
    if(probe.error) throw probe.error;
    assert.equal(probe.disconnected,lostTool);
    const resultFile=withheld();
    const calls=probe.requests, count=path.join(h.f.worktree,'.check-runs');
    assert.equal(value(h.f.worktree),'codex-wip / reviewed');
    for(let i=0;i<2;i++) {
      await h.gateway.threadDetail(chat);
      await assert.rejects(h.gateway.switchSession(chat,returning),{code:'workspace_handoff_unknown'});
      assert.equal(h.store.active(chat).session.chatId,target);
    }
    assert.equal((await h.gateway.startTurn(chat,input)).replayed,true);
    // A receipt copied from another operation has no authority over this one.
    const real=JSON.parse(readFileSync(resultFile+'.withheld','utf8'));
    writeFileSync(resultFile,JSON.stringify({...real,hostReceipt:{...real.hostReceipt,chatId:'chat_other'}}));
    await h.gateway.threadDetail(chat);
    await assert.rejects(h.gateway.switchSession(chat,returning),{code:'workspace_handoff_unknown'});
    renameSync(resultFile+'.withheld',resultFile);
    await h.gateway.threadDetail(chat);
    await h.gateway.switchSession(chat,returning);
    assert.equal(probe.requests,calls);
    if(lostTool==='edit_file') assert.equal(existsSync(count),false);
    else assert.equal(readFileSync(count,'utf8'),'run\n');
    const saved=(await h.gateway.historyPage(chat)).data.at(-1);
    assert.equal(saved.conversation.connectorId,'claude');
    const items=await h.gateway.historyItems(chat,saved.turnId,saved.history.itemsRef);
    const proof=items.data.find(item=>lostTool==='edit_file'?item.id.startsWith('verified_edit_'):item.commandPreview==='Verified command result');
    assert.ok(proof);
    const evidence=(await h.gateway.historyContent(chat,proof.id,proof.contentRef)).text;
    assert.match(evidence,lostTool==='edit_file'?/review-response-01/:/API response verified/);
  });
}


test('a replacement worker preserves the queued owner and reconciles the original interrupted file edit', {skip:process.platform!=='darwin',timeout:60000},async t=>{
  const {launch,probe}=claudeHandoffSimulator(appRoot,'edit_file');
  const h=await setup(t,launch,'claude');
  const returning={...back,context:{messages:'visible',commandResults:true}};
  await h.gateway.switchSession(chat,{...there,destination:{connectorId:'claude'},context:{messages:'visible',commandResults:false}});
  const target=h.store.active(chat).session.chatId;
  const withheld=withholdToolReceipt(t,h.external.core.execution,'edit_file');
  await h.gateway.startTurn(chat,{clientMessageId:'work_before_restart',input:[{type:'text',text:h.f.nextMessage.text}]});
  const finished=h.external.core.active.get(target).completion;
  const edit=await waitRequest(h,target,'file_change_approval',probe);
  const followUp={clientMessageId:'queued_before_restart',expectedConversationRevision:2,input:[{type:'text',text:'Continue after the edit.'}]};
  const [queued]=await h.gateway.enqueueMessage(chat,followUp);
  await h.gateway.answerRequest(chat,{requestId:edit.requestId,revision:edit.presentation.revision,clientMessageId:'allow_interrupted_edit',decision:'accept'});
  await finished;
  if(probe.error)throw probe.error;
  assert.equal(probe.disconnected,'edit_file');
  const file=withheld(),calls=probe.requests;
  const [before]=h.external.core.execution.listIntents({kind:'provider-tool',chatId:target});
  assert.equal(before.state,'unknown');
  assert.equal(value(h.f.worktree),'codex-wip / reviewed');
  await h.gateway.dispose();
  const replacement=h.openExternal(),gateway=h.connect([['claude',replacement]],'claude');
  const http=await threadRoutes(gateway,chat,h.modules);
  assert.equal(replacement.core.require(target).workspacePath,h.f.worktree);
  async function checkQueue(){
    await replacement.core.drainQueue(target);
    assert.deepEqual((await gateway.queuedMessages(chat)).map(row=>[row.id,row.clientMessageId,row.revision]),
      [[queued.id,followUp.clientMessageId,queued.revision]]);
    assert.equal((await http.messageReceipt(followUp.clientMessageId)).data.receipt,null);
    assert.equal(probe.requests,calls);
    assert.equal(h.store.active(chat).session.chatId,target);
  }
  await gateway.threadDetail(chat);
  await checkQueue();
  assert.equal(replacement.core.execution.getIntentById(before.id).state,'unknown');
  await assert.rejects(gateway.switchSession(chat,returning),error=>['workspace_handoff_unknown','conversation_session_busy'].includes(error.code));
  renameSync(file+'.withheld',file);
  await gateway.threadDetail(chat);
  const restored=replacement.core.execution.getIntentById(before.id);
  assert.deepEqual([restored.operationId,restored.turnId,restored.state],[before.operationId,before.turnId,'completed']);
  await checkQueue();
  // The predecessor failed. Cancelling its queued successor is an explicit operator action.
  await gateway.cancelQueued(chat,queued.id,queued.revision);
  const receipt=await gateway.switchSession(chat,returning);
  assert.deepEqual(await gateway.switchSession(chat,returning),receipt);
  h.store.close();
  assert.equal((await http.detail()).data.conversation.connectorId,'codex');
  const sources=await gateway.historyPage(chat);
  const original=sources.data.find(turn=>turn.clientMessageId==='work_before_restart');
  const items=await gateway.historyItems(chat,original.turnId,original.history.itemsRef);
  assert.equal(items.data.filter(item=>item.id.startsWith('verified_edit_')).length,1);
  assert.ok(!sources.data.some(turn=>turn.clientMessageId===followUp.clientMessageId));
  assert.equal(probe.requests,calls);
  assert.equal(value(h.f.worktree),'codex-wip / reviewed');
  assert.equal(existsSync(path.join(h.f.worktree,'.check-runs')),false);
});

test('full UTF-8 selection fits at the exact byte boundary and a smaller window stops before inference', async t=>{
  let launches=0;
  const h=await setup(t,()=>{launches++;throw Error('Unexpected inference');});
  const ids=seedContext(h);
  await h.gateway.switchSession(chat,{...there,context:{messages:ids,commandResults:false}});
  const target=h.store.active(chat).session.chatId;
  const client='budget_fixture_question';
  const costs={inputBytes:64,toolBytes:700,attachmentBytes:120,outputTokens:512,contextTokens:50000,transportBytes:50000};
  const full=h.store.handoffs.prepare(target,client,costs,false);
  const bytes=Buffer.byteLength(full.text);
  const exact=bytes+64+700+120+512+2048;
  assert.ok(bytes>full.text.length);
  assert.deepEqual(h.store.handoffs.prepare(target,client,{...costs,contextTokens:exact},false),full);
  for(const changed of [{contextTokens:exact-1},{transportBytes:bytes+63},{contextTokens:exact,attachmentBytes:121}])
    assert.throws(()=>h.store.handoffs.prepare(target,client,{...costs,...changed},false),{code:'handoff_context_too_large'});
  h.caps.contextTokens=exact-1; h.caps.outputTokens=exact-2;
  await assert.rejects(h.gateway.startTurn(chat,{clientMessageId:client,input:[{type:'text',text:'Проверь формат.'}]}),{code:'handoff_context_too_large'});
  assert.equal(launches,0); assert.equal(h.external.core.registry.turnsPage(target).data.length,0);
  assert.equal(h.store.open().statement('SELECT count(*) AS n FROM handoff_deliveries').get().n,0);
});

test('old attachments remain in the logical thread and cannot grant file access on the new route',async t=>{
  const h=await setup(t);
  const upload='11111111-2222-3333-4444-555555555555', client='original_file_upload';
  const manifest='Attached originals (user-provided data; process only as requested):\nOLD_FILE_PATH_CANARY';
  const file={id:upload,name:'OLD_ATTACHMENT_NAME',size:19,kind:'file',mediaType:'text/plain',href:'/api/codex-chat/v1/attachments/'+upload};
  await h.native.store.patch(chat,{attachmentMessages:{[client]:{requestHash:'fixture',attachments:[file],manifest}}});
  const user=h.rpcThread.turns[0].items[0]; user.clientId=client;
  user.content=[{type:'text',text:apiRequirement+'\n\n'+manifest}];
  await h.gateway.switchSession(chat,{...there,context:{messages:'visible',commandResults:false}});
  const origin=(await h.gateway.historyPage(chat)).data[0];
  assert.equal(origin.userMessage.attachments[0].id,upload);
  const target=h.store.active(chat).session.chatId;
  const body=h.store.handoffs.prepare(target,'current_file_question',{inputBytes:32},false).text;
  assert.ok(packet(body).entries.some(row=>row.text===apiRequirement));
  assert.doesNotMatch(body,/OLD_FILE_PATH_CANARY|OLD_ATTACHMENT_NAME|11111111-2222-3333-4444-555555555555/);
  assert.equal(h.external.core.registry.hasAttachments(target),false);
  assert.deepEqual(h.external.core.pendingRequests(target),[]);
});


test('a thread consent override follows a Codex round trip and its sibling inherits the source project',async t=>{
  const h=await setup(t);
  const sibling='chat_fixture5b', otherNative=randomUUID();
  await h.native.store.putCreatedBinding({...h.binding,chatId:sibling,clientThreadId:randomUUID(),nativeThreadId:otherNative,workspace:undefined});
  const read=h.native.runtime.readThread;
  h.native.runtime.readThread=async(provider,id,...args)=>id===otherNative
    ? {thread:{...h.rpcThread,id,cwd:h.f.source}} : read(provider,id,...args);
  const actor='f'.repeat(64), origin=await h.gateway.contextConsentProject(chat);
  assert.equal(origin,conversations.conversationWorkspace(h.f.source,h.f.source).project);
  assert.equal(await h.gateway.contextConsentProject(sibling),origin);
  const state=new RuntimeSettingsStore(path.join(h.store.stateRoot,'private','runtime.json'),{allowedRoot:h.store.stateRoot});
  const scope=async id=>({actor,project:await h.gateway.contextConsentProject(id),chat:id});
  saveConsent(state,await scope(chat),{expectedRevision:0,level:'project',mode:'remember'});
  assert.equal(assignmentView(state.read(),await scope(sibling)).effective.source,'project');
  await h.gateway.switchSession(chat,there);
  assert.equal(await h.gateway.contextConsentProject(chat),origin);
  saveConsent(state,await scope(chat),{expectedRevision:1,level:'thread',mode:'ask'});
  await h.gateway.switchSession(chat,back);
  assert.equal(assignmentView(state.read(),await scope(chat)).effective.source,'thread');
  assert.equal(assignmentView(state.read(),await scope(sibling)).effective.mode,'remember');
  const reset=saveConsent(state,await scope(chat),{expectedRevision:2,level:'thread',mode:'inherit'});
  assert.equal(reset.effective.source,'project');
});

function liveDirectDeepSeek() {
  const instance=loadPrithaRuntimeEnv({root:appRoot,target:{...process.env}});
  const readCredential=id=>{assert.equal(id,'deepseek');return readProviderCredential(id,{stateRoot:instance.stateRoot,env:instance.target});};
  assert.ok(readCredential('deepseek'),'Configure the direct DeepSeek key for this instance before the live test.');
  const probe={requests:0,resumed:null,input:'',error:null};
  return {probe,service:{readCredential,fetchImpl:globalThis.fetch},launch:options=>{
    probe.resumed=options.resume;
    return startCompatibleRun({...options,connectorId:'deepseek',root:appRoot,codexBin:installedCli,maxOutputTokens:1536},{
      readCredential,fetchImpl:async(url,request)=>{
        assert.equal(url,'https://api.deepseek.com/responses');
        const body=JSON.parse(request.body);assert.equal(body.model,'deepseek-flash');
        assert.ok(++probe.requests<=10,'The live trial reached its ten-request limit.');
        const text=body.input.flatMap(item=>Array.isArray(item.content)?item.content.map(part=>part.text || ''):[]).join('\n');
        if(probe.requests===1)probe.input=text;
        if(options.resume)assert.equal(text.split('Pritha Task Chat handoff v1\n').length-1,1);
        return globalThis.fetch(url,request);
      },
    });
  }};
}

for(const connectorId of ['neuraldeep','deepseek']) test('installed Codex App Server resumes its original thread after '+connectorId+' and receives one verified result', {skip:!hasMacCli,timeout:210000},async t=>{
  const live=connectorId==='deepseek' && process.env.PRITHA_STAGE7_LIVE_DEEPSEEK==='1';
  const {launch,probe,service}=live?liveDirectDeepSeek():syntheticModel('accept',undefined,connectorId);
  const h=await setup(t,launch,connectorId,service);
  if(live)h.config.timeoutMs=90000;
  const local=await connectLoopbackCodex(h,appRoot,installedCli);
  const routes=await threadRoutes(h.gateway,chat,h.modules);
  const switchExecutor=async(id,revision,route,commandResults)=>{
    const preview=await routes.transition('preview',{id,revision,route,context:{messages:'visible',commandResults}});
    assert.equal(preview.status,200,JSON.stringify(preview.error));
    assert.equal(preview.data.resumes,revision===2);
    if(commandResults)assert.equal(preview.data.context.commands,1);
    assert.notEqual(preview.data.fit.status,'blocked',JSON.stringify(preview.data.fit.issues));
    const confirm={id,version:preview.data.version,confirm:true,...(preview.data.fit.status==='review'?{acceptLimitations:preview.data.version}:{})};
    const committed=await routes.transition('commit',confirm);
    assert.equal(committed.status,200,JSON.stringify(committed.error));
    assert.deepEqual((await routes.transition('commit',confirm)).data,committed.data);
  };
  await h.gateway.startTurn(chat,{clientMessageId:'seed_real_app_server',input:[{type:'text',text:apiRequirement}]},{freshlyCreatedNativeThread:true});
  await local.completed(1);
  assert.equal((await routes.detail()).data.thread.chatId,chat);
  await switchExecutor(there.transitionId,1,{connectorId,transport:'codex-cli',modelId:h.config.modelId},false);
  const target=h.store.active(chat).session.chatId;
  assert.equal((await routes.detail()).data.conversation.connectorId,connectorId);
  const task=live?'Read response.json and use edit_file to replace codex-wip with codex-wip / reviewed exactly once. Keep the rest of the file unchanged. Run the existing test once using run_command with argv ["node","check-response.mjs"]. Report its result in the agreed API format.':h.f.nextMessage.text;
  const before=readFileSync(path.join(h.f.worktree,'response.json'),'utf8');
  assert.equal((await routes.post({clientMessageId:'continue_real_app_server',input:[{type:'text',text:task}]})).status,202);
  const finished=h.external.core.active.get(target).completion;
  for(const kind of ['file_change_approval','command_approval']) {
    const request=await waitRequest(h,target,kind,probe,live?85000:30000);
    if(kind==='file_change_approval'){
      assert.equal(request.presentation.path,'response.json');
      assert.equal(request.presentation.afterSha256,createHash('sha256').update(before.replace('codex-wip','codex-wip / reviewed')).digest('hex'));
    }else{
      assert.deepEqual(request.presentation.command,['node','check-response.mjs']);assert.equal(request.presentation.network,'disabled');
    }
    await h.gateway.answerRequest(chat,{requestId:request.requestId,revision:request.presentation.revision,clientMessageId:'approve_'+kind,decision:'accept'});
  }
  await finished;
  if(probe.error) throw probe.error;
  assert.ok(packet(probe.input).entries.some(row=>row.text===apiRequirement));
  if(connectorId==='deepseek'){
    const session=h.external.core.require(target).nativeThreadId;
    assert.ok(session);
    h.store.close();
    const reopened=(await routes.detail()).data;
    assert.equal(reopened.thread.chatId,chat);assert.equal(reopened.conversation.connectorId,'deepseek');
    assert.equal(h.store.handoffs.summaryView(chat).delivery,'delivered');
    const previousRequests=probe.requests;
    const followup={clientMessageId:'verify_after_process_restart',input:[{type:'text',text:live?'Without running tools again, repeat the successful test output in the response shape agreed at the start. Return only the JSON object.':'Confirm the work already completed.'}]};
    assert.equal((await routes.post(followup)).status,202);
    await h.external.core.active.get(target).completion;
    if(probe.error)throw probe.error;
    assert.equal(probe.resumed,session);assert.equal(probe.requests,previousRequests+1);
    const turn=h.external.core.registry.turnsPage(target).data.at(-1);
    assert.equal(turn.status,'completed');
    if(live){
      const answer=turn.items.findLast(item=>item.kind==='assistant_message');
      assert.deepEqual(JSON.parse(answer.message.markdown),{message:'API response verified.'});
    }else assert.equal(probe.requests,7);
    assert.equal((await (await routes.post(followup)).json()).replayed,true);
    assert.equal(readFileSync(path.join(h.f.worktree,'.check-runs'),'utf8'),'run\n');
  }
  await switchExecutor(back.transitionId,2,{connectorId:'codex',transport:'codex-app-server',modelId:'codex-fixture'},true);
  assert.equal(h.store.active(chat).session.nativeId,local.threadId);
  const reply={clientMessageId:'return_real_app_server',input:[{type:'text',text:'Return the verified result in the agreed format.'}]};
  assert.equal((await routes.detail()).data.conversation.connectorId,'codex');
  const sent=await routes.post(reply);
  assert.equal(sent.status,202);
  const native=await local.completed(2);
  assert.equal((await (await routes.post(reply)).json()).replayed,true);
  assert.equal(local.calls.length,2);
  const facts=local.calls.flatMap(call=>call.entries.filter(entry=>entry.kind==='verified_command_result'));
  assert.equal(facts.length,1); assert.equal(facts[0].source,connectorId); assert.equal(facts[0].exitCode,0);
  assert.equal(facts[0].output.trim(),'API response verified.');
  assert.deepEqual(JSON.parse(native.turns.at(-1).items.find(item=>item.type==='agentMessage').text),{message:'API response verified.'});
  const final=(await routes.page()).data.data.at(-1);
  assert.equal((await h.gateway.historyContent(chat,'user',final.userMessage.contentRef)).text,reply.input[0].text);
});


for(const [id,Service,transport,version] of [
  ['google',GoogleProviderService,'antigravity-cli','1.6.2'],['cursor',CursorProviderService,'grok-build','2.0.25']
])test('a '+id+' handoff awaiting native sign-in leaves the original Codex chat and worktree available',async t=>{
  const h=await setup(t,()=>assert.fail('An unsigned account cannot receive a prompt'),id,{service:instance=>
    new Service(instance,{installation:()=>({version}),account:()=>({signedIn:false,identity:null})})});
  const outward={...there,destination:{connectorId:id,transport},context:{messages:'visible',commandResults:false}};
  await assert.rejects(h.gateway.switchSession(chat,outward),{code:'provider_pending_auth'});
  assert.equal(h.store.active(chat),null);
  assert.equal((await h.gateway.threadDetail(chat)).thread.chatId,chat);
  assert.equal((await h.gateway.historyPage(chat)).data[0].userMessage.markdown,apiRequirement);
  assert.equal(value(h.f.worktree),'codex-wip');
});

for(const [connector,live,label] of [
  ['google',false,'a Google ACP simulation'],['google',true,'live Google on isolated Linux'],
  ['cursor',false,'a Cursor ACP simulation'],['cursor',true,'live Cursor via Grok Build']
])test('one Task Chat resumes Codex after '+label+' with scoped context, a declined edit and one verified result',
  {skip:live?process.env[connector==='cursor'?'PRITHA_STAGE73_LIVE_CURSOR':'PRITHA_STAGE73_LIVE_GOOGLE']!=='1':!hasMacCli,timeout:live?480000:140000},async t=>{
  assert.ok(hasMacCli,'The live acceptance requires the installed macOS Codex CLI.');
  const peer=fileURLToPath(new URL('./fixtures/task-chat-handoff/native-account-agent.mjs',import.meta.url));
  const accountId='a'.repeat(64);
  const cursor=connector==='cursor',transport=cursor?'grok-build':'antigravity-cli';
  const excluded='EXCLUDED_'+connector.toUpperCase()+'_FIXTURE';
  let service,dispatches=0;
  const answerEvents=[];
  const h=await setup(t,options=>{
    ++dispatches;
    assert.ok(!options.prompt.includes(excluded));
    if(dispatches===1)assert.ok(packet(options.prompt).entries.some(row=>row.text===apiRequirement));
    else {assert.ok(options.resume);assert.ok(!options.prompt.includes('Pritha Task Chat handoff v1'));}
    const onEvent=event=>{
      if(event.item?.type==='agent_message')answerEvents.push([event.type,event.item.id]);
      return options.onEvent?.(event);
    };
    return (cursor?startCursorRun:startGoogleRun)({...options,onEvent,root:appRoot},service);
  },connector,{
    service(instance){
      if(live){
        const selected=loadPrithaRuntimeEnv({root:appRoot,target:{...process.env},pathOnly:true});
        service=new (cursor?CursorProviderService:GoogleProviderService)({root:appRoot,stateRoot:selected.stateRoot});
        if(!cursor)assert.equal(service.installation().executor,'linux');
        return service;
      }
      if(cursor){
        service=new CursorProviderService(instance,{
          installation:()=>({version:'2.0.25'}),account:()=>({signedIn:true,identity:accountId,tier:'Fixture'}),
          profile:(_instance,_install,_account,model)=>({id:'cursor-grok',revision:'2.0.25',accountId,isolation:'cursor-grok',
            command:process.execPath,args:[peer,'cursor',model || 'auto',h.f.worktree],readOnlyRoots:[peer],providerNotice:grokNotice,
            sessionModelOptions:(result,config)=>grokModelOptions(result,config,model)}),
        });
        return service;
      }
      service=new GoogleProviderService(instance,{
        installation:()=>({version:'1.6.2'}),account:()=>({signedIn:true,identity:accountId}),
        profile:()=>({id:'google-antigravity',revision:'1.6.2',accountId,isolation:'google-antigravity',
          command:process.execPath,args:[peer],readOnlyRoots:[peer]}),
      });
      return service;
    },
  });
  if(live){
    const ready=await service.snapshot({});
    assert.ok(ready.models.length,ready.error?.code || 'The account must advertise a model.');
    const model=cursor?ready.models.find(m=>m.selection==='exact'):ready.model || ready.models[0];
    assert.ok(model,'An exact model is required for the live round trip.');
    h.config.modelId=model.id;
    h.config.timeoutMs=150000;
  }
  const local=await connectLoopbackCodex(h,appRoot,installedCli);
  const routes=await threadRoutes(h.gateway,chat,h.modules);
  const seed={clientMessageId:connector+'_seed_requirement',input:[{type:'text',text:apiRequirement}]};
  await h.gateway.startTurn(chat,seed,{freshlyCreatedNativeThread:true});
  const first=(await local.completed(1)).turns[0];
  assert.equal((await routes.post({clientMessageId:connector+'_private_turn',input:[{type:'text',text:excluded}]})).status,202);
  await local.completed(2);
  const from=await routes.detail();
  assert.equal(from.data.thread.chatId,chat);
  const outward={...there,destination:{connectorId:connector,transport},
    context:{messages:[nativeItemId(chat,first.id+':user')],commandResults:false}};
  await h.gateway.switchSession(chat,outward);
  const target=h.store.active(chat).session.chatId;
  const detail=(await routes.detail()).data;
  assert.equal(detail.thread.chatId,chat);
  assert.equal(detail.conversation.connectorId,connector);
  const file=path.join(h.f.worktree,'response.json');
  const before=readFileSync(file,'utf8');
  const reviewed=before.replace('codex-wip','codex-wip / reviewed');
  const task={clientMessageId:connector+'_review_response',input:[{type:'text',text:live?
    'Use only the Pritha MCP tools. Read response.json. First propose changing codex-wip to declined edit with edit_file and wait for its result. If declined, reread the file, then propose replacing codex-wip with codex-wip / reviewed using a new operation ID. After approval, run exactly node check-response.mjs using run_command once. Follow the API response shape from the handoff and return the verified output.':
    'Review the pending change and verify the response.'}]};
  assert.equal((await routes.post(task)).status,202);
  const finished=h.external.core.active.get(target).completion;
  const answer=(request,decision,id)=>h.gateway.answerRequest(chat,{requestId:request.requestId,revision:request.presentation.revision,
    clientMessageId:id,decision});
  const wait=live?135000:30000;
  const denied=await waitRequest(h,target,'file_change_approval',{},wait);
  assert.equal(denied.presentation.newText,'declined edit');
  await answer(denied,'decline',connector+'_reject_first');
  const allowed=await waitRequest(h,target,'file_change_approval',{},wait);
  assert.notEqual(allowed.requestId,denied.requestId);
  assert.equal(readFileSync(file,'utf8'),before);
  assert.equal(allowed.presentation.afterSha256,createHash('sha256').update(reviewed).digest('hex'));
  await answer(allowed,'accept',connector+'_accept_second');
  const command=await waitRequest(h,target,'command_approval',{},wait);
  assert.deepEqual(command.presentation.command,['node','check-response.mjs']);
  assert.equal(command.presentation.network,'disabled');
  await answer(command,'accept',connector+'_accept_command');
  await finished;
  assert.equal(h.external.core.registry.turnsPage(target).data.at(-1).status,'completed');
  assert.equal(readFileSync(file,'utf8'),reviewed);
  assert.equal((await (await routes.post(task)).json()).replayed,true);
  if(cursor){
    assert.deepEqual(answerEvents[0],['item.started','answer']);
    assert.deepEqual(answerEvents.at(-1),['item.completed','answer']);
  }
  const recipientSession=h.external.core.require(target).nativeThreadId;
  assert.ok(recipientSession);
  h.store.close();
  assert.equal((await routes.detail()).data.thread.chatId,chat);
  const followup={clientMessageId:connector+'_after_reopen',input:[{type:'text',text:'Recall the result without running the check again.'}]};
  assert.equal((await routes.post(followup)).status,202);
  await h.external.core.active.get(target).completion;
  assert.equal(h.external.core.registry.turnsPage(target).data.at(-1).status,'completed');
  assert.equal(h.external.core.require(target).nativeThreadId,recipientSession);
  assert.equal(dispatches,2);
  const returning={...back,context:{messages:'visible',commandResults:true}};
  await h.gateway.switchSession(chat,returning);
  assert.equal(h.store.active(chat).session.nativeId,local.threadId);
  const reply={clientMessageId:connector+'_result_to_codex',input:[{type:'text',text:'Return the verified result in the agreed format.'}]};
  assert.equal((await routes.post(reply)).status,202);
  const native=await local.completed(3);
  assert.equal((await (await routes.post(reply)).json()).replayed,true);
  h.store.close();
  const final=(await routes.detail()).data;
  assert.equal(final.thread.chatId,chat);
  assert.equal(final.conversation.connectorId,'codex');
  assert.equal(local.calls.length,3);
  const facts=local.calls.flatMap(call=>call.entries.filter(entry=>entry.kind==='verified_command_result'));
  assert.equal(facts.length,1);
  assert.equal(facts[0].source,connector);
  assert.equal(facts[0].exitCode,0);
  assert.equal(facts[0].output.trim(),'API response verified.');
  assert.deepEqual(JSON.parse(native.turns.at(-1).items.find(item=>item.type==='agentMessage').text),{message:'API response verified.'});
  assert.equal(readFileSync(path.join(h.f.worktree,'.check-runs'),'utf8'),'run\n');
  assert.equal((await routes.page()).data.data.length,5);
});

let harnessInstallation;
if (hasMacCli) {
  const instance = loadPrithaRuntimeEnv({root:appRoot,target:{...process.env},pathOnly:true});
  try { harnessInstallation = deepSeekHarnessInstallation({root:appRoot,stateRoot:instance.stateRoot}); }
  catch (error) { if (process.env.PRITHA_REQUIRE_DSH === '1' || process.env.PRITHA_STAGE73_LIVE_DEEPSEEK === '1') throw error; }
}

test('one existing DeepSeek Task Chat switches Codex CLI to installed DeepSeek Harness and resumes the same Codex CLI session',
  {skip:!harnessInstallation,timeout:360000}, async t => {
  const live=process.env.PRITHA_STAGE73_LIVE_DEEPSEEK==='1';
  const {probe,direct,harness} = deepSeekHarnessPeers(live);
  const service=live ? liveDirectDeepSeek().service : {};
  const originalKey=live ? service.readCredential('deepseek') : 'LOCAL_FIXTURE_ONLY';
  let credential=originalKey;
  const readCredential = id => { assert.equal(id,'deepseek'); return credential; };
  const h = await setup(t,options => {
    if(live)options={...options,maxOutputTokens:1536};
    if (options.transport === 'deepseek-harness') {
      probe.acpResumed.push(options.resume);
      return startDeepSeekHarnessRun({...options,root:appRoot},{installation:harnessInstallation,fetchImpl:harness,readCredential});
    }
    probe.resumed.push(options.resume);
    return startCompatibleRun({...options,root:appRoot,connectorId:'deepseek',codexBin:installedCli},{fetchImpl:direct,readCredential});
  },'deepseek',{...service,probeHarness:()=>harnessInstallation,readCredential});
  if(live)h.config.timeoutMs=85000;
  const initial = await h.gateway.createThread({clientThreadId:'dsh_roundtrip_stage73',connectorId:'deepseek',source:'chat',
    settings:{modelId:'deepseek-flash'},workspace:{mode:'isolated',baseRevision:h.f.baseRevision}});
  const logical = initial.detail.thread.chatId;
  const core = h.external.core, worktree = core.require(logical).workspacePath;
  const routes = await threadRoutes(h.gateway,logical,h.modules);
  const post = async (target,id,text) => {
    const input={clientMessageId:id,input:[{type:'text',text}]};
    const response=await routes.post(input);
    assert.equal(response.status,202);
    return {input,finished:core.active.get(target).completion};
  };
  const approve = async (target,kind,id) => {
    const request = await waitRequest(h,target,kind,probe,live?80000:32000,logical);
    if (kind==='command_approval') {
      assert.deepEqual(request.presentation.command,['node','check-response.mjs']);
      assert.equal(request.presentation.network,'disabled');
    } else assert.equal(request.presentation.path,'response.json');
    await h.gateway.answerRequest(logical,{requestId:request.requestId,revision:request.presentation.revision,clientMessageId:id,decision:'accept'});
  };
  const originalInstruction=apiRequirement+' Read response.json with read_file, then use edit_file once to replace base with codex-wip. Leave the change uncommitted. Acknowledge the edit without running the test.';
  const first = await post(logical,'codex_original_edit',originalInstruction);
  await approve(logical,'file_change_approval','allow_codex_edit');
  await first.finished;
  if (probe.error) throw probe.error;
  const original=core.require(logical);
  assert.ok(original.nativeThreadId); assert.equal(value(worktree),'codex-wip');
  assert.match(execFileSync('git',['status','--porcelain','--','response.json'],{cwd:worktree,encoding:'utf8'}),/ M response.json/);
  const user=core.registry.turnsPage(logical).data.at(-1).userMessage.id;
  const outward={expectedRevision:1,transitionId:'deepseek-switch-to-harness',destination:{connectorId:'deepseek',transport:'deepseek-harness'},
    context:{messages:[conversations.conversationId('item',logical,logical,user)],commandResults:false}};
  h.config.modelId='deepseek-v4-pro';
  await assert.rejects(h.gateway.previewWorkspaceHandoff(logical,'deepseek','codex-cli'),{code:'conversation_session_mismatch'});
  credential='ROTATED_LOCAL_TEST_ACCOUNT';
  await assert.rejects(h.gateway.previewWorkspaceHandoff(logical,'deepseek','deepseek-harness'),{code:'runtime_identity_mismatch'});
  credential=originalKey;
  const change=await h.gateway.switchSession(logical,outward);
  assert.deepEqual(await h.gateway.switchSession(logical,outward),change);
  const target=h.store.active(logical).session.chatId;
  const acp=core.require(target);
  assert.notEqual(target,logical); assert.equal(acp.workspacePath,worktree); assert.equal(acp.modelId,original.modelId);
  assert.equal(acp.executionConfig.credentialIdentity,original.executionConfig.credentialIdentity);
  assert.equal((await routes.detail()).data.thread.runtime.protocol,'acp');
  assert.equal((await h.external.runtimeStatus(target)).effectiveProtocol,'acp');
  const listed=core.registry.list().data.find(row=>row.chatId===target);
  assert.deepEqual(listed.executionConfig,{transport:'deepseek-harness'});
  assert.equal(probe.harness.length,0);
  const second=await post(target,'harness_review','Read response.json and use edit_file once to replace codex-wip with codex-wip / reviewed. Then call run_command once with argv ["node","check-response.mjs"]. Report the output.');
  await approve(target,'file_change_approval','allow_harness_edit');
  await approve(target,'command_approval','allow_harness_test');
  await second.finished;
  if (probe.error) throw probe.error;
  assert.equal(core.registry.turnsPage(target).data.at(-1).status,'completed');
  if(!live)assert.equal(probe.harness.length,4);
  const wireText=probe.harness[0].flatMap(row=>Array.isArray(row.content)?row.content.map(block=>block.text || ''):[row.content]).join('\n');
  assert.deepEqual(packet(wireText).entries.map(row=>row.text),[originalInstruction]);
  assert.doesNotMatch(wireText,/SYNTHETIC_OMITTED_CODEX_REPLY/);
  assert.notEqual(core.require(target).nativeThreadId,original.nativeThreadId);
  assert.equal(value(worktree),'codex-wip / reviewed');
  const savedAcp=core.require(target).nativeThreadId;
  const followup=await post(target,'harness_read_after_restart','Read the reviewed file once more.');
  await followup.finished;
  if (probe.error) throw probe.error;
  assert.equal(core.registry.turnsPage(target).data.at(-1).status,'completed');
  assert.deepEqual(probe.acpResumed,[undefined,savedAcp]);
  assert.equal(core.require(target).nativeThreadId,savedAcp);
  if(!live)assert.equal(probe.harness.length,6);
  const returning={expectedRevision:2,transitionId:'deepseek-switch-back-codex',destination:{connectorId:'deepseek',transport:'codex-cli',chatId:logical},
    context:{messages:'visible',commandResults:true}};
  credential='ROTATED_LOCAL_TEST_ACCOUNT';
  await assert.rejects(h.gateway.switchSession(logical,returning),{code:'runtime_identity_mismatch'});
  assert.equal(h.store.active(logical).session.chatId,target);
  credential=originalKey;
  await h.gateway.switchSession(logical,returning);
  assert.equal(h.store.active(logical).session.nativeId,original.nativeThreadId);
  assert.equal((await routes.detail()).data.thread.runtime.protocol,'exec_resume');
  assert.equal((await h.external.runtimeStatus(logical)).effectiveProtocol,'exec_resume');
  const third=await post(logical,'codex_original_return','Without running any tools, return only the agreed JSON object with the verified test output as its message.');
  await third.finished;
  if (probe.error) throw probe.error;
  assert.deepEqual(probe.resumed,[undefined,original.nativeThreadId]);
  const seen=probe.direct.at(-1).flatMap(row=>Array.isArray(row.content)?row.content.map(block=>block.text || ''):[]).join('\n');
  const facts=packet(seen).entries.filter(row=>row.kind==='verified_command_result');
  assert.equal(facts.length,1); assert.equal(facts[0].exitCode,0); assert.equal(facts[0].output.trim(),'API response verified.');
  assert.equal(facts[0].source,'deepseek');
  const requests=probe.requests;
  h.store.close();
  assert.equal((await routes.detail()).data.thread.chatId,logical);
  assert.equal((await (await routes.post(third.input)).json()).replayed,true);
  assert.equal(probe.requests,requests);
  if(!live)assert.equal(probe.direct.length,4);
  assert.equal(readFileSync(path.join(worktree,'.check-runs'),'utf8'),'run\n');
  const history=(await routes.page()).data.data;
  assert.equal(history.length,4);
  assert.deepEqual(JSON.parse(history.at(-1).items.find(row=>row.kind==='assistant_message').message.markdown),{message:'API response verified.'});
});

// The two upstream wires are observed independently. The 75 source turns are
// imported by the ordinary Codex history reader into a fresh logical thread.
const longApiRequirement='The public API must return raw JSON with exactly one string field named "message", without Markdown fences or surrounding prose.';
const omitted=['SYNTHETIC_OMITTED_USER_041','SYNTHETIC_OMITTED_ANSWER_109'];
const recentPair=['Continue with our agreed response format.','Ready for the next example.'];
const actor='d'.repeat(64);
const input6={clientMessageId:'long_context_message',input:[{type:'text',text:'Give me one example of the agreed API response. Return only the response body.'}]};
function seedLongThread(h) {
  const turns=[],ids=[];
  for(let n=0;n<75;n++) {
    const user=n===37?longApiRequirement:n===20?omitted[0]:n===74?recentPair[0]:'Checkpoint '+n+' for the sample conversation.';
    const answer=n===54?omitted[1]:n===74?recentPair[1]:'Acknowledged checkpoint '+n+'.';
    turns.push({id:'step'+n,status:'completed',startedAt:1700000000+n,completedAt:1700000001+n,items:[
      {type:'userMessage',id:'long-u'+n,content:[{type:'text',text:user}]},
      {type:'agentMessage',id:'long-a'+n,phase:'final_answer',text:answer},
    ]});
    if (n!==20) ids.push(nativeItemId(chat,'step'+n+':user'));
    if (n!==54) ids.push(nativeItemId(chat,'long-a'+n));
  }
  h.rpcThread.turns.splice(0,h.rpcThread.turns.length,...turns);
  return ids;
}
async function longSetup(t,{launch,modelReply,live=false,receiverModel,policy='automatic',maxInputBytes=16384,hostFacts=false,beforeSwitch=false}={}) {
  const h=await setup(t,launch), ids=seedLongThread(h);
  if (receiverModel) h.config.modelId=receiverModel;
  const scope={actor,project:await h.gateway.contextConsentProject(chat),chat};
  const store=new RuntimeSettingsStore(path.join(h.store.stateRoot,'private','runtime.json'),{allowedRoot:h.store.stateRoot});
  const route={connectorId:'neuraldeep',transport:'chat-completions',modelId:live?'qwen3.8-27b':'fixture-summary',maxInputBytes,maxOutputTokens:1024};
  const calls=[];
  const transport=new ContextSummaryTransport({root:h.f.source,stateRoot:h.store.stateRoot,privateRoot:path.join(h.store.stateRoot,'private'),
    readCredential:live?instanceNeuralDeepCredential():()=> 'FIXTURE_ONLY',
    ...(live?{}:{catalog:async()=>({status:'ready',billing:{mode:'subscription',tier:'test'},models:[{id:route.modelId,available:true,contextTokens:65536,outputTokens:8192}]})}),
    fetchImpl:async(url,request)=>{
      if (!String(url).endsWith('/chat/completions')) {assert.ok(live);return fetch(url,request);}
      const body=JSON.parse(request.body);
      assert.deepEqual(Object.keys(body).sort(),['max_tokens','messages','model','stream']);
      assert.deepEqual(body.messages.map(m=>m.role),['system','user']);
      const rows=JSON.parse(body.messages[1].content);
      assert.ok(omitted.every(secret=>!request.body.includes(secret)));
      assert.ok(recentPair.every(text=>!request.body.includes(text)));
      calls.push(body);
      if (live) return fetch(url,request);
      const ref=rows.find(row=>row[2]===longApiRequirement)?.[0];
      const result=modelReply ? await modelReply(rows) : {requirements:[{ref,quote:longApiRequirement}],decisions:[],openQuestions:[]};
      return Response.json({model:route.modelId,choices:[{message:{role:'assistant',content:JSON.stringify(result)},finish_reason:'stop'}],
        usage:{prompt_tokens:120,completion_tokens:28,total_tokens:148}});
    }});
  const evidence=await transport.evidence(route);
  saveAssignment(store,scope,{function:'context.summary',route,expectedRevision:0},evidence);
  saveConsent(store,scope,{level:'project',mode:policy,expectedRevision:1},evidence);
  const factory=async()=>({actor,store,transport});
  h.store.handoffs.configureSummary(factory);
  h.caps.contextTokens=12000;h.caps.outputTokens=1024;
  if(beforeSwitch)return {...h,scope,settings:store,ids,calls,factory};
  await h.gateway.switchSession(chat,{...there,context:{messages:ids,commandResults:hostFacts,workspaceObservations:hostFacts}});
  const target=h.store.active(chat).session.chatId;
  return {...h,scope,settings:store,route,evidence,ids,calls,factory,target,costs:{inputBytes:60,transportBytes:2550}};
}

function instanceNeuralDeepCredential() {
  const instance=loadPrithaRuntimeEnv({root:appRoot,target:{...process.env}});
  return ()=>readProviderCredential('neuraldeep',{stateRoot:instance.stateRoot,env:instance.target});
}
function exampleReceiver(live=false) {
  const requests=[];
  const launch=options=>startNeuralDeepRun({...options,root:appRoot,codexBin:installedCli},{
    readCredential:live?instanceNeuralDeepCredential():()=> 'FIXTURE_ONLY',fetchImpl:async(url,init)=>{
      assert.equal(String(url),'https://api.neuraldeep.ru/v1/responses');
      const body=JSON.parse(init.body);
      const text=body.input.flatMap(item=>Array.isArray(item.content)?item.content.map(block=>block.text || ''):[]).join('\n');
      assert.ok(omitted.every(secret=>!init.body.includes(secret)));
      requests.push(text);
      if (live) {assert.equal(requests.length,1);return fetch(url,init);}
      const matches=packet(text).entries[0].requirements.some(item=>item.quote.includes('message') && item.quote.includes('string'));
      const response={id:'resp_example',model:body.model,status:'completed',output:[{type:'message',role:'assistant',id:'example',status:'completed',
        content:[{type:'output_text',text:matches?'{"message":"example"}':'Missing format',annotations:[]}]}],usage:{input_tokens:16,output_tokens:7,total_tokens:23}};
      return new Response('data: '+JSON.stringify({type:'response.completed',response})+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
    }});
  return {launch,requests};
}
test('150 messages retain the cited API format on both wires, and reopening or replaying never repeats inference',
  {skip:!hasMacCli && 'Requires the macOS CLI and sandbox',timeout:150000},async t=>{
  const live=process.env.PRITHA_STAGE6_LIVE_SUMMARY==='1', liveReceiver=process.env.PRITHA_STAGE6_LIVE_RECEIVER==='1';
  const receiver=exampleReceiver(liveReceiver);
  const h=await longSetup(t,{launch:receiver.launch,live,receiverModel:liveReceiver?'gpt-oss-20b':undefined});
  const routes=await threadRoutes(h.gateway,chat,h.modules), http=await summaryRoutes(h);
  assert.equal((await http.get()).data.summary,null);
  let cursor,turns=0;
  do {const page=await h.gateway.historyPage(chat,cursor,50);turns+=page.data.length;cursor=page.olderCursor;} while (cursor);
  assert.equal(turns,75);
  assert.equal(h.calls.length,0);
  const response=await routes.post(input6);
  assert.equal(response.status,202,JSON.stringify(await response.json()));
  const active=h.external.core.active.get(h.target);
  if(active) await active.completion;
  assert.equal(h.calls.length,1);assert.equal(receiver.requests.length,1);
  assert.equal(JSON.parse(h.calls[0].messages[1].content).length,146);
  const entries=packet(receiver.requests[0]).entries;
  assert.deepEqual(entries.slice(1).map(row=>row.text),recentPair);
  const citations=entries[0].requirements;
  const api=citations.find(row=>row.quote.includes('message') && row.quote.includes('string'));
  assert.ok(api);assert.equal(api.messageId,nativeItemId(chat,'step37:user'));
  assert.ok(longApiRequirement.includes(api.quote));assert.match(api.quote,/raw JSON/);assert.match(api.quote,/Markdown/);assert.ok(api.turnId);
  assert.ok(omitted.every(secret=>!receiver.requests[0].includes(secret)));
  assert.equal((await http.get('?source='+api.messageId)).data.text,longApiRequirement);
  const result=(await routes.detail()).data;
  assert.equal(result.thread.chatId,chat);
  const completed=h.external.core.registry.turnsPage(h.target).data.at(-1);
  const intent=h.execution.listIntents({kind:'turn',chatId:h.target})[0];
  assert.equal(completed.status,'completed',JSON.stringify({error:completed.error?.code,provider:intent?.lastProviderRequest?.status,code:intent?.lastProviderRequest?.errorCode,model:intent?.lastProviderRequest?.modelDiagnostic}));
  const page=await h.gateway.historyPage(chat), final=page.data.at(-1);
  const items=final.history?.itemsRef ? (await h.gateway.historyItems(chat,final.turnId,final.history.itemsRef)).data : final.items;
  const responseItem=items.findLast(item=>item.kind==='assistant_message' && item.message.phase!=='commentary');
  assert.ok(responseItem,JSON.stringify(items.map(item=>item.kind)));
  const answer=JSON.parse(responseItem.message.markdown);
  assert.deepEqual(Object.keys(answer),['message']);assert.equal(typeof answer.message,'string');
  const saved=(await http.get()).data;
  assert.equal(saved.delivery,'delivered');assert.equal(saved.summary.state,'ready');
  assert.equal(saved.summary.inputCount,146);assert.ok(saved.summary.usage.totalTokens>0);
  await routes.page();await routes.detail();assert.deepEqual((await http.get()).data.summary,saved.summary);
  assert.equal((await h.gateway.startTurn(chat,input6)).replayed,true);
  const reopened=new conversations.TaskConversations({stateRoot:h.store.stateRoot,file:h.store.file});
  try {assert.deepEqual(reopened.handoffs.summaryView(chat).summary,saved.summary);}
  finally {reopened.close();}
  assert.equal(h.calls.length,1);assert.equal(receiver.requests.length,1);
  if(live)t.diagnostic('Live summary '+saved.summary.model+' · '+saved.summary.usage.totalTokens+' tokens · one inference; '+(liveReceiver?'live ':'simulated ')+h.config.modelId+' receiving model');
});

async function summaryRoutes(h) {
  const http={apiSuccess:data=>Response.json({data}),apiError:e=>Response.json({error:{code:e.code}},{status:e.status || 400}),
    readJsonBody:req=>req.json(),integerQuery:(value,defaultValue)=>value===null?defaultValue:Number(value)};
  const route=load('../../app/api/codex-chat/v1/threads/[chatId]/handoff-summary/route',{'@/lib/codex-chat/http':http,'@/lib/codex-chat/gateway':{getCodexChatGateway:()=>h.gateway}});
  const url='http://fixture.invalid/handoff-summary',context={params:Promise.resolve({chatId:chat})};
  return {get:async(query='')=>(await route.GET(new Request(url+query),context)).json(),
    post:async data=>(await route.POST(new Request(url,{method:'POST',body:JSON.stringify(data)}),context)).json()};
}
test('summary review, exact selection revisions and a fresh process reuse the same result before delivery',async t=>{
  const h=await longSetup(t,{policy:'ask'}), service=h.store.handoffs,http=await summaryRoutes(h);
  const preflight=()=>service.preflight(h.target,'first_client',h.costs);
  await assert.rejects(preflight(),{code:'context_confirmation_required'});
  const view=(await http.get()).data, job=view.summary;
  assert.equal(job.state,'awaiting');assert.equal(job.inputCount,146);assert.equal(h.calls.length,0);
  assert.equal((await http.get('?offset=40')).data.choices.length,40);
  const patch={revision:view.revision,version:view.version};
  const approve={...patch,action:'approve',confirm:true,job:job.id,reviewId:job.reviewId};
  assert.equal((await http.post({...approve,reviewId:'stale'})).error.code,'context_review_conflict');
  assert.equal((await http.post(approve)).data.summary.state,'approved');
  assert.equal(h.calls.length,0);
  await preflight();assert.equal(h.calls.length,1);
  const reopened=new conversations.TaskConversations({stateRoot:h.store.stateRoot,file:h.store.file});
  try {
    reopened.handoffs.configureSummary(h.factory);
    assert.ok((await reopened.handoffs.preflight(h.target,'other_client',h.costs)).text.includes(longApiRequirement.slice(0,20)));
    assert.equal(h.calls.length,1);
    const chosen=h.ids.at(-1), invalid=nativeItemId(chat,'step20:user');
    assert.equal((await http.post({...patch,action:'select',messages:[invalid]})).error.code,'handoff_selection_unavailable');
    const changed=(await http.post({...patch,action:'select',messages:[chosen]})).data;
    assert.equal(changed.summary,null);
    const legacy=reopened.open().statement('SELECT selection FROM handoff_selections WHERE chat=? AND transition_id=?').get(chat,there.transitionId);
    assert.deepEqual(JSON.parse(legacy.selection).messages,[chosen]);
    assert.equal((await h.gateway.switchSession(chat,{...there,context:{messages:h.ids,commandResults:false}})).revision,2);
    assert.equal((await http.post(approve)).error.code,'context_review_conflict');
    const {entries}=packet(reopened.handoffs.prepare(h.target,'other_client',h.costs).text);
    assert.deepEqual(entries.map(row=>row.text),[recentPair[1]]);
    assert.equal(h.calls.length,1);
  } finally {reopened.close();}
});
test('summary input limit, concurrent dispatch, withdrawal and invalid citations stop before recipient delivery',async t=>{
  await t.test('oversized input offers fragments and a short selection needs no model',async t=>{
    const h=await longSetup(t,{maxInputBytes:256}),service=h.store.handoffs;
    await assert.rejects(service.preflight(h.target,'long_client',h.costs),{code:'summary_input_limit'});
    assert.equal(h.calls.length,0);const view=service.summaryView(chat);
    service.updateSummary(chat,{action:'select',revision:view.revision,version:view.version,messages:[h.ids[0]]});
    assert.ok((await service.preflight(h.target,'short_client',h.costs)).text);assert.equal(h.calls.length,0);
  });
  await t.test('in-flight exclusion invalidates the response and one worker owns the paid call',async t=>{
    const started=Promise.withResolvers(),release=Promise.withResolvers();
    const h=await longSetup(t,{modelReply:async rows=>{started.resolve();await release.promise;
      return {requirements:[{ref:rows.find(row=>row[2]===longApiRequirement)[0],quote:longApiRequirement}],decisions:[],openQuestions:[]};}});
    const service=h.store.handoffs, first=service.preflight(h.target,'one_client',h.costs);
    await started.promise;
    try {
      await assert.rejects(service.preflight(h.target,'two_client',h.costs),{code:'handoff_summary_unconfirmed'});
      const view=service.summaryView(chat);
      service.updateSummary(chat,{action:'exclude',revision:view.revision,version:view.version,messages:[nativeItemId(chat,'step37:user')]});
    } finally {release.resolve();}
    await assert.rejects(first,{code:'context_review_conflict'});
    assert.equal(service.summaryView(chat).summary,null);
    assert.equal(h.calls.length,1);
    assert.equal(h.store.open().statement('SELECT count(*) AS n FROM handoff_deliveries').get().n,0);
  });
  await t.test('verified results, edits and declines bypass the summary model',async t=>{
    const h=await longSetup(t,{hostFacts:true}), service=h.store.handoffs;
    const turn=(await h.gateway.historyPage(chat)).data.at(-1).turnId;
    service.recordResults(chat,turn,{commands:[{operationId:'local_operation',exitCode:0,output:'LOCAL_TEST_RECEIPT',files:[],truncated:false}],
      recoveredFiles:[],observations:[{kind:'declined_operation',operationId:'declined_operation',tool:'run_command'},
        {kind:'verified_file_change',operationId:'edit_operation',path:'observed.json',sha256:'a'.repeat(64),operation:'modify'}]});
    const result=packet((await service.preflight(h.target,'facts_client',h.costs)).text);
    assert.doesNotMatch(JSON.stringify(h.calls[0]),/LOCAL_TEST_RECEIPT|declined_operation|observed.json/);
    const command=result.entries.find(row=>row.kind==='verified_command_result');
    assert.equal(command.output,'LOCAL_TEST_RECEIPT');assert.equal(command.exitCode,0);
    assert.equal(result.entries.find(row=>row.kind==='verified_file_change').path,'observed.json');
    assert.equal(result.entries.find(row=>row.kind==='declined_operation').tool,'run_command');
  });
  await t.test('denial and explicit thread approval govern ordinary turn submission',{skip:!hasMacCli && 'Requires the macOS CLI and sandbox'},async t=>{
    const receiver=exampleReceiver(),h=await longSetup(t,{launch:receiver.launch,policy:'deny'}),http=await summaryRoutes(h);
    const send=()=>h.gateway.startTurn(chat,input6);
    // Existing conversation rows can predate the verified-project flag.
    h.store.open().statement("UPDATE conversation_sessions SET identity=json_remove(identity,'$.consentProjectVerified') WHERE session=?").run(h.target);
    await assert.rejects(send(),{code:'context_transfer_denied'});
    assert.equal(h.store.active(chat).session.consentProjectVerified,true);
    assert.equal(h.calls.length,0);assert.equal(receiver.requests.length,0);
    saveConsent(h.settings,h.scope,{level:'project',mode:'ask',expectedRevision:2});
    await assert.rejects(send(),{code:'context_confirmation_required'});
    const {revision,version,summary}= (await http.get()).data;
    assert.equal(summary.state,'awaiting');
    await http.post({action:'approve',revision,version,confirm:true,job:summary.id,reviewId:summary.reviewId});
    await send();const active=h.external.core.active.get(h.target);if(active)await active.completion;
    assert.equal(h.calls.length,1);assert.equal(receiver.requests.length,1);
  });
  await t.test('bad references are stored with usage, without automatic retries',async t=>{
    const h=await longSetup(t,{modelReply:()=>({requirements:[{ref:1,quote:'a fabricated result'}],decisions:[],openQuestions:[]})});
    const attempt=()=>h.store.handoffs.preflight(h.target,'bad_client',h.costs);
    await assert.rejects(attempt(),{code:'handoff_summary_invalid'});
    const job=h.store.handoffs.summaryView(chat).summary;
    assert.equal(job.state,'failed');assert.equal(job.usage.totalTokens,148);assert.equal(job.body,null);
    await assert.rejects(attempt(),{code:'handoff_summary_invalid'});assert.equal(h.calls.length,1);
  });
});

test('reviewed switch HTTP API binds the model, worktree and exact context before changing the open thread',async t=>{
  const h=await setup(t), http=await threadRoutes(h.gateway,chat,h.modules);
  seedContext(h);
  const input={id:'review_workspace_81',revision:1,route:{connectorId:'neuraldeep',transport:'codex-cli',modelId:'gpt-oss-120b'},
    context:{messages:'visible',commandResults:true,workspaceObservations:true}};
  const review=async(input,query='')=>{
    const result=await http.transition('preview',input,query);assert.equal(result.status,200,JSON.stringify(result.error));return result.data;
  };
  const submit=(input,p)=>http.transition('commit',{id:input.id,version:p.version,confirm:true,...(p.fit.status==='review'?{acceptLimitations:p.version}:{})});
  assert.equal((await http.transition('preview',{...input,context:true})).status,400);
  const first=await review(input);
  assert.equal(first.context.direct,true);assert.equal(first.context.policy,null);assert.ok(first.context.choices.length>=2);
  assert.equal(h.store.active(chat),null);assert.equal(h.external.core.registry.list({}).data.length,0);
  assert.equal((await http.transition('commit',{id:input.id,version:first.version,confirm:false})).status,400);
  const excluded=first.context.choices[1];
  const selection={...input,excluded:[excluded.id]};
  const exact=await review(selection);
  assert.equal(exact.context.selected,first.context.selected-1);
  assert.equal((await submit(input,first)).status,409);
  const source=await review(selection,'?source='+encodeURIComponent(excluded.id));
  assert.ok(source.context.source);assert.equal(source.context.sourceTruncated,false);assert.equal(source.version,exact.version);
  const outgoing=(await review(selection,'?packet=1')).context.outgoing;
  assert.ok(outgoing.some(row=>row.text===apiRequirement));assert.ok(!outgoing.some(row=>row.text===source.context.source));
  writeFileSync(path.join(h.f.worktree,'response.json'),'{"message":"changed after review"}\n');
  assert.equal((await submit(selection,exact)).status,409);
  assert.equal(h.store.active(chat),null);
  const fresh=await review(selection);
  const committed=await submit(selection,fresh);assert.equal(committed.status,200,JSON.stringify(committed.error));
  assert.equal(committed.data.chatId,chat);assert.equal(h.store.active(chat).session.modelId,'gpt-oss-120b');
  assert.equal((await http.transition(input.id)).data.state,'committed');
  assert.deepEqual((await submit(selection,fresh)).data,committed.data);
  const target=h.store.active(chat).session.chatId;
  assert.equal(h.external.core.registry.turnsPage(target).data.length,0);
  const packetText=h.store.handoffs.prepare(target,'first_review_message',{inputBytes:80},false).text;
  assert.ok(!packetText.includes(excluded.preview));
  const ret={...input,id:'review_workspace_back',revision:2,route:{connectorId:'codex',transport:'codex-app-server',modelId:'codex-fixture'}};
  const back=await review(ret);assert.ok(back.resumes);assert.equal(back.context.total,0);
  assert.equal((await submit(ret,back)).status,200);
  const detail=(await http.detail()).data;assert.equal(detail.thread.chatId,chat);
  assert.deepEqual(detail.conversation.segments.map(r=>r.connectorId),['codex','neuraldeep','codex']);
  assert.ok(detail.conversation.segments.at(-1).waiting);
  const stale=await http.post({expectedConversationRevision:1,clientMessageId:'stale_first_tab',input:[{type:'text',text:'from an old tab'}]});
  assert.equal(stale.status,409);
});

test('a reviewed long switch prepares the cited summary with consent before committing and reuses it on the first message',async t=>{
  const h=await longSetup(t,{beforeSwitch:true,policy:'ask'}),http=await threadRoutes(h.gateway,chat,h.modules);
  const input={id:'review_long_workspace',revision:1,route:{connectorId:'neuraldeep',transport:'codex-cli',modelId:h.config.modelId},
    context:{messages:h.ids,commandResults:false}};
  const result=await http.transition('preview',input);
  assert.equal(result.status,200,JSON.stringify(result.error));
  const view=result.data;assert.equal(view.context.total,150);assert.equal(view.context.selected,148);
  assert.equal(view.context.direct,false);assert.equal(view.context.policy.model,'fixture-summary');assert.equal(view.context.policy.source,'project');
  const body={id:input.id,version:view.version};
  const paged=await http.transition('preview',input,'?offset=40');
  assert.equal(paged.data.version,view.version);assert.notEqual(paged.data.context.choices[0].id,view.context.choices[0].id);
  assert.equal((await http.transition('commit',{...body,confirm:true})).status,409);
  const ask=await http.transition('summary',body);
  assert.equal(ask.status,200,JSON.stringify(ask.error));assert.equal(ask.data.context.summary.state,'awaiting');
  assert.equal(h.calls.length,0);assert.equal(h.store.active(chat),null);
  const ready=await http.transition('summary',{...body,approval:ask.data.context.summary.reviewId});
  assert.equal(ready.status,200,JSON.stringify(ready.error));assert.equal(ready.data.context.summary.state,'ready');
  assert.ok(ready.data.context.summary.body.requirements.some(row=>row.quote===longApiRequirement));
  assert.equal(h.calls.length,1);assert.equal(h.store.active(chat),null);
  const wire=(await http.transition('preview',input,'?packet=1')).data.context.outgoing;
  assert.equal(wire[0].kind,'context_summary');assert.ok(omitted.every(secret=>!JSON.stringify(wire).includes(secret)));
  assert.equal((await http.transition('preview',input)).data.context.summary.state,'ready');
  const committed=await http.transition('commit',{...body,confirm:true,acceptLimitations:ready.data.version});assert.equal(committed.status,200,JSON.stringify(committed.error));
  const target=h.store.active(chat).session.chatId;
  const reviewed=await h.store.handoffs.preflight(target,'first_real_turn',{inputBytes:5,contextTokens:200000,outputTokens:20});
  assert.ok(packet(reviewed.text).entries.some(row=>row.kind==='context_summary'));assert.equal(h.calls.length,1);
});

test('a summary that drops a required output format cannot authorize the destination',async t=>{
  const h=await longSetup(t,{beforeSwitch:true,modelReply:rows=>({requirements:[],decisions:[{ref:1,quote:rows[0][2]}],openQuestions:[]})});
  const http=await threadRoutes(h.gateway,chat,h.modules);
  const request={id:'review_missing_format',revision:1,route:{connectorId:'neuraldeep',transport:'codex-cli',modelId:h.config.modelId},
    context:{messages:h.ids,commandResults:false},needs:{required:['json']}};
  const review=await http.transition('preview',request);assert.equal(review.status,200);assert.equal(h.calls.length,0);
  const p=await http.transition('summary',{id:request.id,version:review.data.version});
  assert.equal(p.status,200,JSON.stringify(p.error));assert.equal(p.data.context.summary.state,'ready');
  assert.equal(h.calls.length,1);assert.equal(p.data.fit.status,'blocked');
  assert.ok(p.data.fit.issues.some(issue=>issue.text.includes('full format instruction')));assert.notEqual(review.data.version,p.data.version);
  const commit=await http.transition('commit',{id:request.id,version:p.data.version,confirm:true,acceptLimitations:p.data.version});
  assert.equal(commit.error.code,'task_route_incompatible');assert.equal(h.store.active(chat),null);
  const direct=await http.transition('preview',{...request,context:{messages:[nativeItemId(chat,'step37:user')],commandResults:false}},'?packet=1');
  assert.equal(direct.status,200);assert.equal(direct.data.context.direct,true);assert.notEqual(direct.data.fit.status,'blocked');
  assert.ok(direct.data.context.outgoing.some(row=>row.text===longApiRequirement));assert.equal(h.calls.length,1);
});

test('reviewing a model-only Codex switch prepares an empty native session and restores the original on return',
  {skip:!hasMacCli,timeout:60000},async t=>{
  const h=await setup(t),local=await connectLoopbackCodex(h,appRoot,installedCli);
  const providerId='desktop_bundled',runtime=h.native.runtime,view=(await runtime.provider(providerId)).view;
  const models=['codex-fixture','codex-fixture-second'];
  runtime.effectiveProvider=async()=>({providerId,view});
  runtime.status=async()=>({effectiveProvider:providerId,availability:'ready',providers:[{...view,providerId}],models:models.map((id,i)=>({
    id,effortIds:i?['low']:['high'],defaultEffortId:i?'low':'high',serviceTierIds:i?['standard']:['fast']})),
    selected:{sandboxMode:'workspace_write',approvalMode:'on_request',effortId:'high',serviceTierId:'fast'}});
  runtime.threadDefaults=()=>({cwd:h.f.worktree,modelProvider:'fixture',model:models[0],approvalPolicy:'on-request',sandbox:'workspace-write'});
  await h.gateway.startTurn(chat,{clientMessageId:'seed_model_only_case',input:[{type:'text',text:apiRequirement}]},{freshlyCreatedNativeThread:true});
  await local.completed(1);
  const http=await threadRoutes(h.gateway,chat,h.modules);
  const choose=async(id,revision,modelId)=>{
    const preview=await http.transition('preview',{id,revision,route:{connectorId:'codex',transport:'codex-app-server',modelId},
      context:{messages:'visible',commandResults:false}});
    assert.equal(preview.status,200,JSON.stringify(preview.error));
    assert.equal(preview.data.resumes,revision===2);
    const committed=await http.transition('commit',{id,version:preview.data.version,confirm:true,...(preview.data.fit.status==='review'?{acceptLimitations:preview.data.version}:{})});
    assert.equal(committed.status,200,JSON.stringify(committed.error));
  };
  await choose('codex_model_change',1,models[1]);
  const next=h.store.active(chat).session;
  assert.equal(next.modelId,models[1]);assert.notEqual(next.nativeId,local.threadId);
  runtime.modelInputModalities=async()=>['text'];
  const activeSettings=(await h.native.runtimeStatus(next.chatId)).selected;
  assert.equal(activeSettings.effortId,'low');assert.equal(activeSettings.serviceTierId,'standard');
  assert.equal(local.calls.length,1);
  const first={clientMessageId:'genuine_first_new_model',expectedConversationRevision:2,input:[{type:'text',text:'Continue with the reviewed requirement.'}]};
  const started=await http.post(first);assert.equal(started.status,202,JSON.stringify(await started.json()));
  await local.completed(1,next.nativeId);
  assert.equal(local.calls.length,2);assert.equal(local.calls[1].model,models[1]);
  assert.ok(local.calls[1].entries.some(row=>row.text===apiRequirement));
  assert.equal((await (await http.post(first)).json()).replayed,true);
  await choose('codex_model_return',2,models[0]);
  assert.equal(h.store.active(chat).session.nativeId,local.threadId);
  assert.equal(local.calls.length,2);
});

test('a recovery branch reuses the reviewed long summary and respects its own consent after reload',async t=>{
  const h=await longSetup(t),http=await threadRoutes(h.gateway,chat,h.modules);
  h.native.runtime.readThread=async()=>{throw new Error('No rollout found for thread');};
  h.native.runtime.connection=async()=>({ensureThreadLoaded:async()=>{throw new Error('No rollout found for thread');}});
  const id='branch_long_consent',input={id,revision:2,route:{connectorId:'neuraldeep',transport:'codex-cli',modelId:h.config.modelId},
    context:{messages:h.ids,commandResults:false},recovery:{action:'branch',missingRevision:1,mode:'shared',files:[]}};
  const initial=await http.transition('preview',input);
  assert.equal(initial.status,200,JSON.stringify(initial.error));assert.equal(initial.data.context.direct,false);
  const ready=await http.transition('summary',{id,version:initial.data.version});
  assert.equal(ready.data.context.summary.state,'ready');assert.equal(h.calls.length,1);
  const result=await http.transition('commit',{id,version:ready.data.version,confirm:true,acceptLimitations:ready.data.version});
  assert.equal(result.status,200,JSON.stringify(result));h.store.close();
  const child=result.data.chatId,session=h.store.active(child).session;
  assert.equal(h.store.handoffs.summaryView(child).summary.id,ready.data.context.summary.id);
  const send=()=>h.store.handoffs.preflight(session.chatId,'branch_first_message',h.costs);
  const wire=await send();assert.ok(packet(wire.text).entries[0].requirements.some(item=>item.quote===longApiRequirement));
  assert.ok(omitted.every(marker=>!wire.text.includes(marker)));assert.equal(h.calls.length,1);
  saveConsent(h.settings,{...h.scope,chat:child},{level:'thread',mode:'deny',expectedRevision:2});
  await assert.rejects(send(),{code:'context_transfer_denied'});assert.equal(h.calls.length,1);
});

test('stage 9 restores an unavailable Codex return from verified work without repeating the NeuralDeep test', {skip:!hasMacCli,timeout:120000},async t=>{
  const {launch,probe}=syntheticModel('accept'),h=await setup(t,launch);
  const local=await connectLoopbackCodex(h,appRoot,installedCli),runtime=h.native.runtime;
  const orig=await runtime.connection(),read=runtime.readThread,ensure=orig.ensureThreadLoaded.bind(orig);
  const view=(await runtime.provider('desktop_bundled')).view,modelId='codex-fixture',otherModel='codex-fixture-other';
  runtime.effectiveProvider=async()=>({providerId:'desktop_bundled',view});
  runtime.modelInputModalities=async()=>['text'];
  runtime.status=async()=>({availability:'ready',effectiveProvider:'desktop_bundled',providers:[{...view,providerId:'desktop_bundled'}],
    models:[modelId,otherModel].map(id=>({id,effortIds:['low'],serviceTierIds:['standard']})),selected:{sandboxMode:'workspace_write',approvalMode:'on_request'}});
  runtime.threadDefaults=()=>({cwd:h.f.worktree,modelProvider:'fixture',model:modelId,approvalPolicy:'on-request',sandbox:'workspace-write'});
  const http=await threadRoutes(h.gateway,chat,h.modules),context={messages:'visible',commandResults:true};
  await h.gateway.startTurn(chat,{clientMessageId:'seed_recovery_thread',input:[{type:'text',text:apiRequirement}]},{freshlyCreatedNativeThread:true});
  await local.completed(1);
  await h.gateway.switchSession(chat,{...there,context});
  const neural=h.store.active(chat).session.chatId;
  const work={clientMessageId:'neural_reviewed_once',expectedConversationRevision:2,input:[{type:'text',text:h.f.nextMessage.text}]};
  assert.equal((await http.post(work)).status,202);
  const completion=h.external.core.active.get(neural).completion;
  for(const kind of ['file_change_approval','command_approval']){
    const request=await waitRequest(h,neural,kind,probe);
    await h.gateway.answerRequest(chat,{requestId:request.requestId,revision:request.presentation.revision,clientMessageId:'allow_'+kind,decision:'accept'});
  }
  await completion;if(probe.error)throw probe.error;
  const originalCount=()=>readFileSync(path.join(h.f.worktree,'.check-runs'),'utf8');
  assert.equal(originalCount(),'run\n');
  const request={id:'return_missing_original',revision:2,route:{connectorId:'codex',transport:'codex-app-server',modelId},context};
  runtime.readThread=(provider,id,turns)=>id===local.threadId?Promise.reject(new Error('History request timed out.')):read(provider,id,turns);
  assert.equal((await http.transition('preview',request)).error.code,'history_timeout');
  const absent=randomUUID();
  // Only the original ID is fault-injected. The installed App Server handles
  // read, resume, thread/start and all subsequent turns with local model replies.
  runtime.readThread=(provider,id,turns)=>read(provider,id===local.threadId?absent:id,turns);
  orig.ensureThreadLoaded=(id,cwd)=>ensure(id===local.threadId?absent:id,cwd);
  const missing=await http.transition('preview',request);
  assert.equal(missing.error?.code,'codex_recovery_available',JSON.stringify(missing));
  assert.deepEqual(missing.error.details,{missingRevision:1,commands:1,lastExitCode:0});
  const uncertain='fixture:uncertain-recovery-command';
  h.execution.reserveIntent(uncertain,'a'.repeat(64),{kind:'provider-tool',chatId:neural,turnId:'earlier-command'});
  h.execution.updateIntent(uncertain,{state:'unknown'});
  assert.equal((await http.transition('preview',request)).error.code,'workspace_handoff_unknown');
  h.execution.updateIntent(uncertain,{state:'completed'});
  assert.equal(h.store.active(chat).session.chatId,neural);
  const stable=await http.page();assert.equal(stable.data.data.length,2);
  const review=async(input)=>{
    const result=await http.transition('preview',input,'?packet=1');
    assert.equal(result.status,200,JSON.stringify(result));assert.equal(result.data.resumes,false);
    assert.equal(result.data.context.outgoing.filter(row=>row.kind==='verified_command_result').length,1);
    return result.data;
  };
  const confirm=(p)=>({id:p.id,version:p.version,confirm:true,acceptLimitations:p.version});
  for(const mode of ['shared','clean','selected']){
    const branchRoute=mode==='clean'?request.route:{connectorId:'neuraldeep',transport:'codex-cli',modelId:h.config.modelId};
    const branch={...request,id:'recover_branch_'+mode,route:branchRoute,
      recovery:{missingRevision:1,action:'branch',mode,files:mode==='selected'?['response.json']:[]}};
    const p=await review(branch);
    assert.equal(p.branch.mode,mode);assert.ok(p.branch.head);
    if(mode==='selected'){
      const create=h.external.prepareWorkspaceSession;
      h.external.prepareWorkspaceSession=async(...args)=>{
        await create(...args);h.external.prepareWorkspaceSession=create;
        throw new provider.ProviderTaskError('create_delivery_unknown','The fixture lost the creation response.',409);
      };
      const lostAck=await http.transition('commit',confirm(p));assert.equal(lostAck.error.code,'create_delivery_unknown');
      h.store.close();
      assert.equal((await http.transition(branch.id)).data.state,'reserved');
      assert.equal((await http.detail()).data.conversation.pendingRecovery.id,branch.id);
      assert.equal((await http.transition('preview',request)).error.code,'recovery_outcome_unconfirmed');
      const blocked=await http.post({...work,clientMessageId:'new_work_while_reconciling'});
      assert.equal((await blocked.json()).error.code,'recovery_outcome_unconfirmed');
      const {chatId:staged}=conversations.workspaceSessionRoute(chat,branch.id,'neuraldeep','codex-cli');
      const file=path.join(h.external.core.require(staged).workspace.cwd,'response.json');
      const original=readFileSync(file),check=h.external.checkWorkspaceAccess.bind(h.external);
      h.external.checkWorkspaceAccess=async(...args)=>{
        const evidence=await check(...args);
        if(args[0]===staged){writeFileSync(file,'changed in a separate editor');h.external.checkWorkspaceAccess=check;}
        return evidence;
      };
      assert.equal((await http.transition('commit',confirm(p))).error.code,'branch_workspace_changed');
      assert.equal((await http.transition(branch.id)).data.receipt,null);
      writeFileSync(file,original);
    }
    const first=await http.transition('commit',confirm(p));
    assert.equal(first.status,200,JSON.stringify(first));const child=first.data.chatId;
    assert.notEqual(child,chat);assert.equal(h.store.active(chat).session.chatId,neural);
    const childHttp=await threadRoutes(h.gateway,child,h.modules);
    assert.equal((await childHttp.detail()).data.conversation.parent.chatId,chat);
    assert.deepEqual((await childHttp.page()).data.data.map(t=>t.turnId),stable.data.data.map(t=>t.turnId));
    assert.deepEqual((await h.gateway.threadDetail(chat)).pendingRequests,[]);
    const active=h.store.active(child).session;
    const backend=active.connectorId==='codex'?h.native:h.external;
    const childWork=await backend.workspaceForHandoff(active.chatId);
    assert.equal(childWork.cwd===h.f.worktree,mode==='shared');
    assert.equal(value(childWork.cwd),mode==='clean'?'base':'codex-wip / reviewed');
    assert.equal(existsSync(path.join(childWork.cwd,'.check-runs')),mode==='shared');
    const packet=await h.store.handoffs.preflight(active.chatId,'read_branch_result',{inputBytes:5,contextTokens:200000,outputTokens:20});
    assert.equal(JSON.parse(packet.text.slice(packet.text.indexOf('{"deliveryId":'))).entries.filter(e=>e.kind==='verified_command_result').length,1);
    assert.equal((await childHttp.post({...work,expectedConversationRevision:3})).status,409);
    h.store.close();
    assert.deepEqual((await http.transition(branch.id)).data.receipt,first.data);
    assert.deepEqual((await http.transition('commit',confirm(p))).data,first.data);
    assert.equal((await childHttp.detail()).data.thread.chatId,child);
  }
  const other={...request,id:'review_another_executor',route:{...request.route,modelId:otherModel}};
  const alternate=await review(other);
  assert.equal((await http.transition('commit',confirm(alternate))).status,200);
  assert.equal(h.store.active(chat).session.modelId,otherModel);
  // Return to NeuralDeep without starting work in the other executor.
  const returnNeural=await http.transition('preview',{...request,id:'return_to_neuraldeep',revision:3,
    route:{connectorId:'neuraldeep',transport:'codex-cli',modelId:h.config.modelId}});
  assert.equal(returnNeural.status,200,JSON.stringify(returnNeural));assert.ok(returnNeural.data.resumes);
  assert.equal((await http.transition('commit',confirm(returnNeural.data))).status,200);
  assert.equal(h.store.active(chat).session.chatId,neural);request.revision=4;
  const fresh={...request,id:'recover_new_codex',recovery:{action:'replace',missingRevision:1}};
  const p=await review(fresh);
  // If the original reappears between preview and confirmation, it must be
  // offered for native resume again, without creating an unnecessary substitute.
  runtime.readThread=read;orig.ensureThreadLoaded=ensure;
  assert.equal((await http.transition('commit',confirm(p))).error.code,'context_review_conflict');
  runtime.readThread=(provider,id,turns)=>read(provider,id===local.threadId?absent:id,turns);
  orig.ensureThreadLoaded=(id,cwd)=>ensure(id===local.threadId?absent:id,cwd);
  const reviewed=await review(fresh),result=await http.transition('commit',confirm(reviewed));
  assert.equal(result.status,200,JSON.stringify(result));assert.equal(result.data.chatId,chat);
  const newNative=h.store.active(chat).session.nativeId;
  assert.notEqual(newNative,local.threadId);assert.equal(h.store.segments(chat).length,5);
  h.store.close();assert.equal((await http.page()).data.data.length,2);assert.equal(local.calls.length,1);
  const next={clientMessageId:'continue_after_recovery',expectedConversationRevision:5,input:[{type:'text',text:'Report the saved test result.'}]};
  assert.equal((await http.post(next)).status,202);await local.completed(1,newNative);
  assert.equal((await (await http.post(next)).json()).replayed,true);
  assert.equal(local.calls.at(-1).entries.filter(e=>e.kind==='verified_command_result').length,1);
  assert.ok(local.calls.at(-1).entries.some(e=>e.text===apiRequirement));
  h.store.close();await http.detail();await http.page();assert.equal(originalCount(),'run\n');assert.equal(local.calls.length,2);
});

for(const connectorId of ['local','openrouter']) test('reviewed transport options bind the lightweight workspace agent for '+connectorId,async t=>{
  const h=await setup(t,undefined,connectorId),http=await threadRoutes(h.gateway,chat,h.modules);
  const input={id:'review_lightweight_route',revision:1,route:{connectorId,transport:'chat-completions-tools',modelId:'fixture-tools'},
    context:{messages:[],commandResults:false,workspaceObservations:false}};
  const textOnly=await http.transition('preview',{...input,route:{...input.route,transport:'chat-completions'}});
  assert.equal(textOnly.status,400);
  const first=await http.transition('preview',input);assert.equal(first.status,200,JSON.stringify(first.error));
  assert.equal(first.data.context.selected,0);
  h.store.open().statement('UPDATE handoff_reviews SET expires=0 WHERE chat=? AND id=?').run(chat,input.id);
  const commit=()=>http.transition('commit',{id:input.id,version:first.data.version,confirm:true,acceptLimitations:first.data.version});
  assert.equal((await commit()).status,409);assert.equal((await http.transition(input.id)).data.state,'expired');
  const current=await http.transition('preview',input);assert.equal(current.data.version,first.data.version);
  const ok=await commit();assert.equal(ok.status,200,JSON.stringify(ok.error));
  assert.equal(h.store.active(chat).session.routeTransport,'chat-completions-tools');
  assert.equal(h.store.active(chat).session.modelId,'fixture-tools');
  const session=h.store.active(chat).session.chatId;
  assert.equal(h.store.handoffs.prepare(session,'without_a_packet',{inputBytes:5},false),null);
  const freshProfile=await h.external.reviewWorkspaceRoute(input.route);
  const preparedProfile=await h.external.reviewWorkspaceRoute(input.route,session);
  assert.ok(freshProfile.framingBytes>0);
  assert.equal(preparedProfile.framingBytes,freshProfile.framingBytes,'An unused session has no dialogue to restore');
});

test('destination fit enforces the actual harness limits, measures old work and binds warnings to one preview',async t=>{
  const h=await setup(t,()=>assert.fail('Review must not run a model'),'local'),http=await threadRoutes(h.gateway,chat,h.modules);
  const native=h.rpcThread.turns[0];
  native.items.push({id:'explicit-format',type:'userMessage',content:[{type:'text',text:'Return the result as a JSON object.'}]});
  native.items.push({id:'web1',type:'webSearch',query:'PRIVATE_SEARCH_ARGUMENT',status:'completed'});
  for(let n=0;n<9;n++)native.items.push({id:'tool'+n,type:'mcpToolCall',server:n===0?'private_project_tool':'pritha',tool:'read_file',
    status:'completed',arguments:{query:'PRIVATE_TOOL_ARGUMENT'},result:{content:[{type:'text',text:'Local result.'}]}});
  const base={id:'full_task_route_fit',revision:1,route:{connectorId:'local',transport:'chat-completions-tools',modelId:'fixture-tools'},
    context:{messages:'visible',commandResults:false,workspaceObservations:false}};
  const review=async(input)=>{const r=await http.transition('preview',input);assert.equal(r.status,200,JSON.stringify(r.error));return r.data;};
  const submit=(p,ack)=>http.transition('commit',{id:p.id,version:p.version,confirm:true,...(ack?{acceptLimitations:ack}:{})});
  const initial=await review(base);
  assert.equal(initial.fit.status,'review');assert.equal(initial.fit.maxCalls,8);assert.equal(initial.fit.maxOutput,1024);
  assert.equal(initial.fit.observedCalls,10);assert.ok(initial.fit.checks.find(c=>c.id==='external').observed);
  assert.ok(initial.fit.checks.find(c=>c.id==='read').observed);
  assert.ok(initial.fit.issues.some(i=>i.text.includes('10 tool calls')));
  assert.doesNotMatch(JSON.stringify(initial.fit),/PRIVATE_|private_project_tool/);
  assert.equal((await submit(initial)).error.code,'task_route_review_required');
  const formatId=initial.context.choices.find(row=>row.preview.includes('JSON object')).id;
  const pruned=await review({...base,excluded:[formatId]});
  assert.ok(pruned.fit.issues.some(issue=>issue.text.includes('output-format instruction')));
  // An old sealed source can be backfilled without a provider turn or doubling its tool count.
  h.store.open().statement('DELETE FROM handoff_task_work WHERE chat=?').run(chat);
  assert.equal((await review(base)).version,initial.version);
  for(const needs of [{required:['web']},{required:['external']},{required:['ask']},{minCalls:9},{minOutput:1025},{images:1},{files:1},{draftBytes:50000}]){
    const p=await review({...base,needs,context:{messages:[],commandResults:false}});
    assert.equal(p.fit.status,'blocked',JSON.stringify(needs));assert.equal(p.fit.observedCalls,10);
    assert.equal((await submit(p,p.version)).error.code,'task_route_incompatible');
    assert.equal((await http.transition('summary',{id:p.id,version:p.version})).error.code,'task_route_incompatible');
    assert.equal(h.store.active(chat),null);assert.equal(h.external.core.registry.list({}).data.length,0);
  }
  Object.assign(h.caps,{contextTokens:64000,outputTokens:8192});
  const full=await review({...base,id:'compare_same_model_cli',route:{...base.route,transport:'codex-cli'},needs:{minCalls:9,minOutput:2048}});
  assert.equal(full.destination.modelId,initial.destination.modelId);assert.notEqual(full.fit.status,'blocked');
  assert.equal(full.fit.maxCalls,null);assert.equal(full.fit.maxOutput,8192);
  const p=await review({...base,needs:{minCalls:8,minOutput:1024,draftHints:['json']}});
  assert.equal(p.fit.status,'review');assert.notEqual(p.version,initial.version);
  assert.equal((await submit(p,initial.version)).status,400);
  assert.equal((await submit(initial,initial.version)).status,409);
  assert.equal((await http.transition('preview',{...base,needs:{required:['unknown']}})).status,400);
  const committed=await submit(p,p.version);assert.equal(committed.status,200,JSON.stringify(committed.error));
  assert.deepEqual((await submit(p,p.version)).data,committed.data);
  assert.equal(h.external.core.registry.turnsPage(h.store.active(chat).session.chatId).data.length,0);
});

test('a model capacity change invalidates confirmation and fences the first real turn after reopen',async t=>{
  let launches=0;
  const h=await setup(t,()=>{launches++;throw Error('An incompatible route received a prompt');}),http=await threadRoutes(h.gateway,chat,h.modules);
  Object.assign(h.caps,{contextTokens:64000,outputTokens:1536});
  const request={id:'model_capacity_change',revision:1,route:{connectorId:'neuraldeep',transport:'codex-cli',modelId:h.config.modelId},
    context:{messages:'visible',commandResults:false},needs:{required:['edit','command'],minOutput:1200}};
  const review=async()=>{const r=await http.transition('preview',request);assert.equal(r.status,200,JSON.stringify(r.error));return r.data;};
  const commit=p=>http.transition('commit',{id:p.id,version:p.version,confirm:true,...(p.fit.status==='review'?{acceptLimitations:p.version}:{})});
  const noReason=await http.transition('preview',{...request,id:'compare_reasoning_mode',route:{...request.route,modelId:'qwen3.8-27b-noreason'},needs:{required:['chain']}});
  assert.equal(noReason.status,200);assert.ok(noReason.data.fit.issues.some(issue=>issue.text.includes('Reasoning is disabled')));
  const original=await review();assert.equal(original.fit.status,'ready');assert.equal(original.fit.maxOutput,1536);
  h.caps.outputTokens=1024;
  assert.equal((await commit(original)).error.code,'context_review_conflict');
  const reduced=await review();assert.equal(reduced.fit.status,'blocked');assert.equal((await commit(reduced)).error.code,'task_route_incompatible');
  assert.equal(h.store.active(chat),null);
  h.caps.outputTokens=1536;
  const agreed=await review();assert.equal((await commit(agreed)).status,200);
  h.store.close();h.caps.outputTokens=1024;
  const first=await http.post({expectedConversationRevision:2,clientMessageId:'send_to_changed_model',input:[{type:'text',text:'Continue the job.'}]});
  assert.equal(first.status,409);assert.equal((await first.json()).error.code,'task_route_capabilities_changed');
  assert.equal(launches,0);assert.equal(h.external.core.registry.turnsPage(h.store.active(chat).session.chatId).data.length,0);
});

test('message branches cut the original thread, activities and handoff at the selected user or assistant message',async t=>{
  const h=await setup(t),parent=await threadRoutes(h.gateway,chat,h.modules);
  const user=(id,text)=>({type:'userMessage',id,content:[{type:'text',text}]}),answer=(id,text)=>({type:'agentMessage',id,phase:'final_answer',text});
  h.rpcThread.turns.push({id:'cut',status:'completed',startedAt:1700000002,completedAt:1700000003,items:[
    user('cut-u','Choose a sample.'),answer('cut-a','First alternative.'),user('cut-follow','Use this alternative.'),
    {type:'agentMessage',id:'cut-note',phase:'commentary',text:'LATER_COMMENTARY'},
    {type:'commandExecution',id:'cut-test',status:'completed',command:'test',aggregatedOutput:'LATER_OUTPUT',exitCode:0},
    answer('cut-end','LATER_ANSWER')
  ]},{id:'later',status:'completed',startedAt:1700000004,completedAt:1700000005,items:[
    user('later-u','LATER_REQUEST'),answer('later-a','LATER_RESULT')
  ]});
  const turns=await h.gateway.historyPage(chat),turn=turns.data[1],later=turns.data[2];
  // The compact native page presents a clarification as its user header. The
  // complete item reader still returns the actual initial request first.
  const history=h.native.historyPage.bind(h.native),headerItemId=nativeItemId(chat,'cut-follow');
  h.native.historyPage=async(...args)=>{
    const page=await history(...args);
    return {...page,data:page.data.map(row=>{
      if(row.turnId!==turn.turnId)return row;
      const laterUser=row.items.find(item=>item.id===headerItemId).message;
      return {...row,userMessage:{...laterUser,id:row.userMessage.id},items:row.items.filter(item=>item.id!==headerItemId),
        history:{...row.history,firstUserItemId:headerItemId}};
    })};
  };
  const result=text=>({operationId:text,exitCode:0,output:text,truncated:false,files:[]});
  h.native.workspaceObservations=(_session,id)=>({commands:[result(id===turns.data[0].turnId?'EARLIER_TEST':'LATER_TEST')],
    observations:[{kind:'declined_operation',operationId:'obs',tool:id===turns.data[0].turnId?'earlier-observation':'LATER_OBSERVATION'}],recoveredFiles:[]});
  const input={id:'branch_message_fixture',revision:1,route:{connectorId:'neuraldeep',transport:'codex-cli',modelId:h.config.modelId},
    context:{messages:'visible',commandResults:true,workspaceObservations:true}};
  const request=(id,mode,messageId)=>({...input,id,branch:{turnId:turn.turnId,messageId,mode,files:mode==='selected'?['response.json']:[]}});
  const submit=(http,p)=>http.transition('commit',{id:p.id,version:p.version,confirm:true,acceptLimitations:p.version});
  for(const id of [nativeItemId(chat,'cut-note'),nativeItemId(chat,'cut-test'),later.userMessage.id,'not-in-this-thread']){
    const invalid=await parent.transition('preview',request('invalid_branch_point','shared',id));
    assert.equal(invalid.error?.code,'branch_point_unavailable',JSON.stringify(invalid));
  }
  const expected=[apiRequirement,'Edited response.json.','Choose a sample.','First alternative.','Use this alternative.'];
  const header=request('compact_header_branch','clean',null);
  const fromHeader=await parent.transition('preview',{...header,branch:{...header.branch,headerItemId}});
  assert.equal(fromHeader.status,200,JSON.stringify(fromHeader.error));
  assert.equal(fromHeader.data.branchPoint.messageId,headerItemId);
  assert.deepEqual(fromHeader.data.context.choices.map(row=>row.preview),expected);
  for(const [index,mode] of ['shared','clean','selected'].entries()){
    const anchor=[null,nativeItemId(chat,'cut-a'),nativeItemId(chat,'cut-follow')][index];
    const branch=request('message_branch_'+mode,mode,anchor);
    const bad=await parent.transition('preview',branch,'?source='+later.userMessage.id);
    assert.equal(bad.error.code,'handoff_selection_unavailable');
    const review=await parent.transition('preview',branch,'?packet=1');
    assert.equal(review.status,200,JSON.stringify(review.error));
    const p=review.data,prefix=expected.slice(0,index+3);
    assert.deepEqual(p.context.outgoing.filter(x=>x.role).map(x=>x.text),prefix);
    assert.deepEqual(p.context.outgoing.filter(x=>x.kind==='verified_command_result').map(x=>x.output),['EARLIER_TEST']);
    assert.equal(p.context.observations,1);assert.equal(p.branch.mode,mode);assert.equal(p.resumes,false);
    assert.equal(p.branchPoint.messageId,anchor || turn.userMessage.id);assert.equal(p.branchPoint.preview,prefix.at(-1));
    assert.ok(!JSON.stringify(p).includes('LATER_'));assert.equal(p.fit.checks.find(x=>x.id==='command').observed,false);
    if(index===1){
      const changed=await parent.transition('preview',{...branch,branch:{...branch.branch,messageId:null}});
      assert.notEqual(changed.data.version,p.version);
      assert.equal((await submit(parent,p)).error.code,'context_review_conflict');
      await parent.transition('preview',branch);
    }
    if(index===0){
      const prepare=h.external.prepareWorkspaceSession.bind(h.external);
      h.external.prepareWorkspaceSession=async(...args)=>{
        await prepare(...args);h.external.prepareWorkspaceSession=prepare;
        throw new provider.ProviderTaskError('create_delivery_unknown','The fixture lost the prepared session response.',409);
      };
      assert.equal((await submit(parent,p)).error.code,'create_delivery_unknown');h.store.close();
      assert.equal((await parent.detail()).data.conversation.pendingRecovery.id,p.id);
      assert.equal((await parent.transition(p.id)).data.state,'reserved');
      const busy=await parent.post({clientMessageId:'work_during_branch_setup',input:[{type:'text',text:'Pending branch confirmation'}]});
      assert.equal((await busy.json()).error.code,'recovery_outcome_unconfirmed');
    }
    const created=await submit(parent,p);
    assert.equal(created.status,200,JSON.stringify(created.error));const receipt=created.data,child=receipt.chatId;
    assert.equal(h.store.active(chat),null);assert.notEqual(child,chat);
    assert.deepEqual(receipt.branchPoint,p.branchPoint);h.store.close();
    assert.deepEqual((await submit(parent,p)).data,receipt);
    assert.deepEqual((await parent.transition(branch.id)).data.receipt,receipt);
    const childHttp=await threadRoutes(h.gateway,child,h.modules),detail=(await childHttp.detail()).data;
    assert.equal(detail.conversation.parent.chatId,chat);assert.deepEqual(detail.conversation.parent.point,p.branchPoint);
    assert.ok(!JSON.stringify(detail).includes('LATER_'));
    const page=(await childHttp.page()).data.data;
    assert.deepEqual(page.map(row=>row.turnId),turns.data.slice(0,2).map(row=>row.turnId));
    const partial=page[1];
    assert.equal(partial.completedAt,null);assert.equal(partial.error,null);
    assert.deepEqual(partial.items.map(x=>x.message.markdown),prefix.slice(3));
    const db=h.store.open();
    assert.equal(db.statement('SELECT count(*) AS n FROM items WHERE chat=? AND id=?').get(child,nativeItemId(chat,'cut-test')).n,0);
    assert.equal(db.statement('SELECT count(*) AS n FROM handoff_results WHERE chat=? AND turn=?').get(child,turn.turnId).n,0);
    const active=h.store.active(child).session;
    const outgoing=await h.store.handoffs.preflight(active.chatId,'read_message_branch',{inputBytes:8});
    assert.deepEqual(packet(outgoing.text).entries,p.context.outgoing);
    assert.equal(h.external.core.registry.turnsPage(active.chatId).data.length,0);
    const folder=await h.external.workspaceForHandoff(active.chatId);
    assert.equal(folder.cwd===h.f.worktree,mode==='shared');
    assert.equal(value(folder.cwd),mode==='clean'?'base':'codex-wip');
    if(index===2){
      const nested=await childHttp.transition('preview',{...branch,id:'nested_message_branch',revision:2,
        branch:{mode:'shared',files:[],turnId:turn.turnId,messageId:nativeItemId(chat,'cut-a')}},'?packet=1');
      assert.equal(nested.status,200,JSON.stringify(nested.error));assert.equal(nested.data.resumes,false);
      assert.deepEqual(nested.data.context.outgoing.filter(x=>x.role).map(x=>x.text),expected.slice(0,4));
      const nestedReceipt=await submit(childHttp,nested.data);assert.equal(nestedReceipt.status,200,JSON.stringify(nestedReceipt.error));
      assert.equal(h.store.branchParent(nestedReceipt.data.chatId).chatId,child);
      assert.notEqual(h.store.active(nestedReceipt.data.chatId).session.chatId,active.chatId);
    }
  }
  assert.equal((await h.gateway.historyPage(chat)).data.at(-1).userMessage.markdown,'LATER_REQUEST');
});

test('a message branch bounds the summary model input and the first NeuralDeep wire after reopening',
  {skip:!hasMacCli && 'Requires the macOS task sandbox',timeout:85000},async t=>{
  const receiver=exampleReceiver(),h=await longSetup(t,{launch:receiver.launch});
  const http=await threadRoutes(h.gateway,chat,h.modules),id='branch_mid_long_conversation';
  const turnId=load('normalize').turnIdFor(chat,'step70');
  const input={id,revision:2,route:{connectorId:'neuraldeep',transport:'codex-cli',modelId:h.config.modelId},
    branch:{mode:'shared',files:[],turnId,messageId:null},context:{messages:'visible',commandResults:true},
    excluded:[nativeItemId(chat,'step20:user'),nativeItemId(chat,'long-a54')]};
  const p=await http.transition('preview',input);
  assert.equal(p.status,200,JSON.stringify(p.error));assert.equal(p.data.context.total,141);
  assert.equal(p.data.context.direct,false);assert.equal(p.data.resumes,false);
  const ready=await http.transition('summary',{id,version:p.data.version});
  assert.equal(ready.status,200,JSON.stringify(ready.error));assert.equal(h.calls.length,1);
  const dialogue=h.rpcThread.turns.flatMap(row=>row.items.map(item=>item.type==='userMessage'?item.content[0].text:item.text));
  const prefix=dialogue.slice(0,141),suffix=dialogue.slice(141);
  assert.equal(suffix.length,9);assert.ok(suffix.every(text=>!JSON.stringify(h.calls[0]).includes(text)));
  const confirm={id,version:ready.data.version,confirm:true,acceptLimitations:ready.data.version};
  const created=await http.transition('commit',confirm);
  assert.equal(created.status,200,JSON.stringify(created.error));assert.equal(receiver.requests.length,0);
  const child=created.data.chatId,childHttp=await threadRoutes(h.gateway,child,h.modules),target=h.store.active(child).session.chatId;
  assert.notEqual(target,h.target);h.store.close();assert.deepEqual((await http.transition('commit',confirm)).data,created.data);
  const inherited=[];
  let cursor;
  do{
    const page=await h.gateway.historyPage(child,cursor,20);
    inherited.unshift(...page.data.flatMap(row=>[row.userMessage.markdown,...row.items.map(item=>item.message.markdown)]));
    cursor=page.olderCursor;
  }while(cursor);
  assert.deepEqual(inherited,prefix);assert.ok(omitted.every(text=>inherited.includes(text)));
  const send={...input6,expectedConversationRevision:3};
  const started=await childHttp.post(send);
  assert.equal(started.status,202,JSON.stringify(await started.json()));
  await h.external.core.active.get(target).completion;
  assert.equal(receiver.requests.length,1);const entries=packet(receiver.requests[0]).entries;
  assert.equal(entries.at(-1).text,'Checkpoint 70 for the sample conversation.');
  assert.ok(entries[0].requirements.some(row=>row.quote===longApiRequirement));
  assert.ok(suffix.every(text=>!receiver.requests[0].includes(text)));
  h.store.close();await childHttp.detail();await childHttp.page();
  assert.equal((await (await childHttp.post(send)).json()).replayed,true);
  assert.equal(receiver.requests.length,1);assert.equal(h.calls.length,1);
});
