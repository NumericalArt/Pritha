import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {copyFileSync,existsSync,readFileSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {TASK_TRANSPORTS} from '../../scripts/lib/provider-profile.mjs';
import {ProviderHostTools} from '../../scripts/lib/provider-host-tools.mjs';
import {workspaceSessionRoute} from '../../scripts/lib/task-conversations.mjs';
import {threadRoutes} from './task-chat-gateway.mjs';
import {workspaceBackend} from './task-chat-workspace.mjs';

const projectRoot=fileURLToPath(new URL('../..',import.meta.url));
export const matrixChat='chat_matrix10';
const command=step=>['node','matrix-check.mjs',String(step)];
const proofPattern=/proof_[a-f0-9]{16}/g;

// Hierholzer's algorithm yields one closed walk through every directed edge.
export function circuit(providers) {
  const edges=new Map(providers.map(from=>[from,providers.filter(to=>to!==from).reverse()]));
  const stack=[providers[0]], trail=[];
  while(stack.length){
    const choices=edges.get(stack.at(-1));
    if(choices.length)stack.push(choices.pop());
    else trail.push(stack.pop());
  }
  return trail.reverse();
}

function simulatedAnswer(prompt,output,executor) {
  const offset=prompt.indexOf('{"deliveryId":');
  const entries=offset<0?[]:JSON.parse(prompt.slice(offset).split('\n')[0]).entries;
  executor.wire=entries;
  const answers=entries.filter(row=>row.role==='assistant');
  const receiptOnly=offset>=0 && prompt.includes('the stdout in the verified_command_result');
  assert.equal(answers.length,offset<0 || receiptOnly?0:1);
  assert.ok(!entries.some(row=>row.text?.includes('omit_matrix_')));
  const previous=offset<0?'START':receiptOnly?entries.find(row=>row.kind==='verified_command_result').output.trim():answers[0].text.match(proofPattern).at(-1);
  return JSON.stringify({message:previous+' '+output.trim()});
}

export function simulatedExecutors(h) {
  const caps={tools:true,approvals:true,sandbox:'host-enforced',contextTokens:65536,outputTokens:4096};
  const executors={}, model=id=>id==='codex'?h.binding.modelId:id+'-fixture';
  h.rpcThread.turns=[];
  const native=h.native;
  native.runtime.connection=async()=>({
    ensureThreadLoaded:async(id,cwd)=>{
      assert.equal(id,h.rpcThread.id);
      if(cwd)assert.equal(cwd,h.f.worktree);
      return h.binding.modelId;
    },isRunning:()=>true,generation:1,
    request:async(method,params)=>{
      assert.equal(method,'turn/start');assert.equal(params.threadId,h.rpcThread.id);
      assert.equal(params.cwd,h.f.worktree);assert.equal(params.model,model('codex'));
      const prompt=params.input.map(part=>part.text).join('\n');
      const step=Number(/node matrix-check\.mjs (\d+)/.exec(prompt)[1]);
      const stdout=execFileSync(process.execPath,command(step).slice(1),{cwd:params.cwd,encoding:'utf8',env:{},timeout:10000});
      const turn={id:'native-turn-'+step,status:'completed',startedAt:Math.floor(Date.now()/1000),completedAt:Math.floor(Date.now()/1000),items:[
        {type:'userMessage',id:'native-user-'+step,clientId:params.clientUserMessageId,content:params.input},
        {type:'agentMessage',id:'native-answer-'+step,phase:'final_answer',text:simulatedAnswer(prompt,stdout,executors.codex)},
      ]};
      h.rpcThread.turns.push(turn);native.historyReader.invalidateChat(matrixChat);
      return {turn};
    },
  });
  executors.codex={route:{connectorId:'codex',transport:TASK_TRANSPORTS.codex,modelId:model('codex')},
    completed:()=>native.handleNotification(h.binding.providerId,{method:'turn/completed',params:{threadId:h.rpcThread.id,turn:h.rpcThread.turns.at(-1)}})};
  for(const [id,transport] of Object.entries(TASK_TRANSPORTS)){
    if(id==='codex')continue;
    const route={connectorId:id,transport:id==='local'?'chat-completions-tools':transport,modelId:model(id)};
    const config={...route,reasoningEffort:'none',sandbox:'workspace-write',timeoutMs:45000};
    const backend=workspaceBackend(h,id,{
      configuration:()=>config,preflight:async()=>caps,
      launch:async options=>{
        assert.equal(options.model,model(id));assert.equal(options.cwd,h.f.worktree);
        const step=Number(/node matrix-check\.mjs (\d+)/.exec(options.searchUserText)[1]);
        const tools=new ProviderHostTools({...options,...options.hostExecutionContext,root:projectRoot,connectorId:id});
        const sessionId=options.resume || randomUUID();
        const completion=(async()=>{
          try{
            await options.beforeStart({identity:createHash('sha256').update(id+options.model).digest('hex'),evidence:{fixture:true}});
            await options.onEvent({type:'thread.started',thread_id:sessionId});
            const result=await tools.call('run_command',{operation_id:'matrix-command-'+step,argv:command(step),timeout_ms:10000});
            const data=JSON.parse(result.content[0].text);
            assert.equal(data.exitCode,0,data.status);
            const prompt=[options.handoffContext,options.prompt].filter(Boolean).join('\n\n');
            const text=simulatedAnswer(prompt,data.text,executors[id]);
            await options.onEvent({type:'item.completed',item:{type:'agent_message',id:'answer_'+step,text,phase:'final_answer',status:'completed'}});
            return {ok:true,sessionId,...await tools.close()};
          }catch(error){executors[id].error=error;await tools.close();throw error;}
        })();
        return {completion,stop:()=>tools.close()};
      },
    },async()=>({status:'ready',capabilities:caps}));
    executors[id]={route,backend};
  }
  return executors;
}

function readRuns(cwd){
  const file=path.join(cwd,'.matrix-runs');
  return existsSync(file)?readFileSync(file,'utf8').trim().split('\n').map(Number):[];
}

export async function finishExternal(h,e,chat,session,step) {
  const deadline=Date.now()+e.backend.core.require(session).timeoutMs+20000,answered=new Set();
  while(e.backend.core.active.has(session)){
    if(Date.now()>deadline)throw new Error('matrix_turn_timeout');
    const req=e.backend.core.pendingRequests(session).find(r=>r.presentation.state==='pending' && !answered.has(r.requestId));
    if(req){
      const allowed=req.kind==='command_approval' && JSON.stringify(req.presentation.command)===JSON.stringify(command(step)) && req.presentation.network==='disabled' && !answered.size;
      answered.add(req.requestId);
      await h.gateway.answerRequest(chat,{
        requestId:req.requestId,revision:req.presentation.revision,
        clientMessageId:'matrix_approve_'+step+'_'+answered.size,decision:allowed?'accept':'decline',
      });
      assert.ok(allowed,'Unexpected approval '+answered.size+' ('+req.kind+', matches this step: '+
        (JSON.stringify(req.presentation.command)===JSON.stringify(command(step)))+', network: '+req.presentation.network+')');
    }
    await delay(35);
  }
  if(e.error)throw e.error;
  const turn=e.backend.core.registry.turnsPage(session).data.at(-1);
  if(turn?.status!=='completed'){
    const executions=readRuns(h.f.worktree).filter(value=>value===step).length;
    throw new Error((turn?.error?.code || 'matrix_turn_incomplete')+' (approval requests: '+answered.size+', test executions: '+executions+')');
  }
  assert.equal(answered.size,1,'Expected one workspace command approval');
}

async function switchExecutor(http,chat,input,sourceMessage,resumes){
  async function review(request){
    const response=await http.transition('preview',request,'?packet=1');
    assert.equal(response.status,200,response.error?.code);
    return response.data;
  }
  let preview=await review(input);
  const narrowed=input.context.commandResults && preview.fit.status==='blocked' && !preview.context.direct;
  if(narrowed){
    const rejected=await http.transition('commit',{id:input.id,version:preview.version,confirm:true});
    assert.equal(rejected.error?.code,'task_route_incompatible');
    const previousVersion=preview.version;
    preview=await review({...input,context:{...input.context,commandResults:false}});
    assert.notEqual(preview.version,previousVersion);
  }
  assert.notEqual(preview.fit.status,'blocked',JSON.stringify(preview.fit.issues));
  assert.deepEqual(preview.context.outgoing.filter(row=>row.role).map(row=>row.text),sourceMessage?[sourceMessage.markdown]:[]);
  assert.equal(preview.resumes,resumes);
  const confirm={id:input.id,version:preview.version,confirm:true};
  if(preview.fit.status==='review')confirm.acceptLimitations=preview.version;
  const commit=await http.transition('commit',confirm);
  assert.equal(commit.status,200,commit.error?.code);
  assert.equal(commit.data.chatId,chat);
  assert.deepEqual((await http.transition('commit',confirm)).data,commit.data);
  assert.equal((await http.transition(input.id)).data.state,'committed');
  return {outgoing:preview.context.outgoing,commandResults:input.context.commandResults && !narrowed,narrowed};
}

// Exercise the same preview/commit and send endpoints used by an open Task Chat.
export async function runMatrix(h,executors,trail,{commandResults=false,receiptOnlyOnReturn=false,loseAcceptedResponseAt,onEdge=()=>{}}={}) {
  const first=executors[trail[0]],expectedTurns=[],sessions=new Map(),nativeSessions=new Map();
  const chat=first.backend ? await first.backend.prepareWorkspaceSession(
    workspaceSessionRoute(matrixChat,'matrix-origin',trail[0],first.route.transport).clientId,h.binding.workspace,first.route) : matrixChat;
  h.gateway=h.connect(Object.entries(executors).filter(([,e])=>e.backend).map(([id,e])=>[id,e.backend]),trail[0]);
  const http=await threadRoutes(h.gateway,chat,h.modules);
  copyFileSync(new URL('../fixtures/task-chat-handoff/matrix-check.mjs',import.meta.url),path.join(h.f.worktree,'matrix-check.mjs'));
  let previous='START',previousCommand,sourceMessage,lastInput,missingReceipt;
  for(const [step,id] of trail.entries()){
    const e=executors[id],from=trail[step-1],resumes=sessions.has(id);
    const receiptOnly=receiptOnlyOnReturn && resumes && id===trail[0];
    try{
      const proof='proof_'+randomBytes(8).toString('hex');
      writeFileSync(path.join(h.f.worktree,'matrix-challenge.json'),JSON.stringify({step,proof}));
      let context={outgoing:[],commandResults:false,narrowed:false};
      if(step){
        const transitionId='matrix_switch_'+step;
        const input={
          id:transitionId,revision:step,route:e.route,needs:{required:['command']},
          context:{messages:receiptOnly?[]:[sourceMessage.id],commandResults:commandResults && from!=='codex' && (!receiptOnlyOnReturn || receiptOnly),workspaceObservations:false},
        };
        context=await switchExecutor(http,chat,input,receiptOnly?null:sourceMessage,resumes);
        const stale=await http.post(lastInput);
        assert.equal(stale.status,409);
        assert.equal((await stale.json()).error.code,'conversation_revision_conflict');
      }
      const session=step?h.store.active(chat).session.chatId:chat;
      if(sessions.has(id))assert.equal(session,sessions.get(id));
      sessions.set(id,session);
      if(e.backend)assert.equal(e.backend.core.require(session).workspacePath,h.f.worktree);
      const previousSource=receiptOnly?'the stdout in the verified_command_result from the previous executor in the new Pritha handoff':
        step?'the last proof_ token in the selected assistant message in the new Pritha handoff':'the word START';
      const args={argv:command(step)};
      if(id!=='local')args.operation_id='matrix-command-'+step;
      const tool=id==='codex'?'Use the native shell tool.':'Call run_command with '+JSON.stringify(args)+'.';
      const text=[
        'New workspace test '+step+'. Run exactly once: node matrix-check.mjs '+step+'.',
        tool+' Wait for the result. Each test prints one new random token.',
        'Return a raw JSON object with one string field named "message". Its value must contain exactly two tokens separated by one space, with no labels or other words.',
        'The first token is '+previousSource+'. The second token is the stdout of this new command.',
        'Operator tag for this request: omit_matrix_'+step+'.',
      ].join('\n');
      const input={expectedConversationRevision:step+1,clientMessageId:'matrix_message_'+step,input:[{type:'text',text}]};
      if(!step && !e.backend){
        await h.gateway.startTurn(chat,input,{freshlyCreatedNativeThread:true});
      }else{
        const res=await http.post(input);
        if(step===loseAcceptedResponseAt){
          assert.equal(res.status,202);
          await res.body.cancel(); // The server accepted the turn. The client never saw its receipt.
        }else{
          const body=await res.json();
          assert.equal(res.status,202,body.error?.code);
          assert.equal(body.data.streamUrl,'/api/codex-chat/v1/threads/'+chat+'/events');
        }
      }
      if(e.completed)await e.completed(step,session,proof);
      else await finishExternal(h,e,chat,session,step);
      if(e.wire){
        assert.deepEqual(e.wire,context.outgoing,'Dispatched entries must match the confirmed preview');
        const facts=e.wire.filter(row=>row.kind==='verified_command_result');
        assert.equal(new Set(facts.map(row=>row.operationId)).size,facts.length);
        if(context.commandResults){
          // Local assigns its operation ID inside the host adapter. Compare with
          // the independent execution record also for providers that supply IDs.
          assert.ok(previousCommand?.operationId);
          const source=facts.filter(row=>row.source===from && row.operationId===previousCommand.operationId);
          assert.deepEqual(source.map(row=>[row.exitCode,row.output.trim()]),[[0,previous]]);
        }else assert.equal(facts.length,0);
        if(receiptOnly){
          assert.equal(facts.length,1,'A resumed executor receives only the new verified command');
          assert.equal(JSON.stringify(e.wire).split(previous).length-1,1,'The prior stdout occurs exactly once on the native wire');
        }
      }
      const binding=e.backend?e.backend.core.require(session):await h.native.store.get(session);
      assert.equal(binding.modelId,e.route.modelId);
      assert.ok(binding.nativeThreadId,'The provider must identify its session');
      if(nativeSessions.has(id))assert.equal(binding.nativeThreadId,nativeSessions.get(id));
      nativeSessions.set(id,binding.nativeThreadId);
      previousCommand=undefined;
      if(e.backend){
        const latest=e.backend.core.registry.turnsPage(session).data.at(-1);
        const observed=e.backend.core.workspaceObservations(session,latest.turnId).commands;
        assert.deepEqual(observed.map(row=>[row.exitCode,row.output.trim()]),[[0,proof]],'Expected one verified host command result for this turn');
        [previousCommand]=observed;
      }
      const page=await h.gateway.historyPage(chat,null,3),turn=page.data.at(-1);
      const items=turn.history?.itemsRef?(await h.gateway.historyItems(chat,turn.turnId,turn.history.itemsRef)).data:turn.items;
      const message=items.findLast(row=>row.kind==='assistant_message')?.message;
      assert.ok(message,'Expected a completed assistant message');
      assert.deepEqual(JSON.parse(message.markdown.trim()),{message:previous+' '+proof},'Handoff proof or test stdout does not match');
      assert.equal(turn.userMessage.markdown,text);
      expectedTurns.push(turn.turnId);
      if(step===loseAcceptedResponseAt){
        missingReceipt={client:input.clientMessageId,expected:{turnId:turn.turnId,revision:step+1,connectorId:id,status:'completed'}};
      }else{
        const replay=await http.post(input);
        assert.equal((await replay.json()).replayed,true,'Retry must resolve the original turn');
      }
      assert.deepEqual(readRuns(h.f.worktree),Array.from({length:step+1},(_,n)=>n));
      if(step){
        assert.equal(h.store.handoffs.summaryView(chat).delivery,'delivered');
        onEdge({from,to:id,step,revision:step+1,model:e.route.modelId,transport:e.route.transport,resumes,narrowed:context.narrowed});
      }
      previous=proof;sourceMessage=message;lastInput=input;
    } catch(cause){throw new Error('Matrix step '+step+' '+(from || 'start')+' → '+id+' failed: '+cause.message,{cause});}
  }
  h.store.close();
  const detail=(await http.detail()).data;
  assert.equal(detail.thread.chatId,chat);
  if(loseAcceptedResponseAt!==undefined){
    assert.ok(missingReceipt && detail.conversation.revision>missingReceipt.expected.revision);
    for(let lookup=0;lookup<2;lookup++){
      const observed=await http.messageReceipt(missingReceipt.client);
      assert.equal(observed.status,200);
      assert.deepEqual(observed.data.receipt,missingReceipt.expected);
    }
  }
  assert.deepEqual(detail.conversation.segments.map(s=>s.connectorId),trail);
  const reopened=[];
  let cursor;
  do{
    const page=await h.gateway.historyPage(chat,cursor,11);reopened.unshift(...page.data);cursor=page.olderCursor;
  }while(cursor);
  assert.deepEqual(reopened.map(turn=>turn.turnId),expectedTurns);
  assert.equal(new Set(expectedTurns).size,trail.length);
  assert.equal((await (await http.post(lastInput)).json()).replayed,true);
  assert.deepEqual(readRuns(h.f.worktree),trail.map((_,n)=>n));
  return {turns:reopened.length,sessions:sessions.size};
}
