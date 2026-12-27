import assert from 'node:assert/strict';
import test from 'node:test';
import {PROVIDER_CONNECTOR_IDS} from '../scripts/lib/provider-profile.mjs';
import {workspaceHost} from './helpers/task-chat-workspace.mjs';
import {circuit,matrixChat,runMatrix,simulatedExecutors} from './helpers/task-chat-matrix.mjs';

test('all 56 directed provider switches preserve one Task Chat, reviewed context and one command per turn',
  {timeout:300000,skip:process.platform!=='darwin' && 'Requires the macOS workspace command sandbox'},async t=>{
  const ids=PROVIDER_CONNECTOR_IDS,trail=circuit(ids);
  assert.equal(ids.length,8);assert.equal(trail[0],'codex');assert.equal(trail.at(-1),'codex');
  const expected=ids.flatMap(from=>ids.filter(to=>to!==from).map(to=>from+' → '+to)).sort();
  const observed=[];
  const h=await workspaceHost(t,matrixChat);
  const result=await runMatrix(h,simulatedExecutors(h),trail,{commandResults:true,onEdge:({from,to,narrowed})=>{
    observed.push(from+' → '+to);
    if(narrowed)t.diagnostic('Re-reviewed with the previous answer only: '+from+' → '+to);
  }});
  assert.deepEqual(observed.sort(),expected);
  assert.deepEqual(result,{turns:57,sessions:8});
});

const liveIds=process.env.PRITHA_STAGE10_LIVE?.split(',') ?? [];

test('a receipt-only return from Cursor delivers its stdout once without duplicating it in the selected dialogue',
  {skip:process.platform!=='darwin'},async t=>{
  const h=await workspaceHost(t,matrixChat);
  const result=await runMatrix(h,simulatedExecutors(h),['codex','cursor','codex'],{
    commandResults:true,receiptOnlyOnReturn:true,loseAcceptedResponseAt:1
  });
  assert.deepEqual(result,{turns:3,sessions:2});
});

const liveTurns=1+liveIds.length*(liveIds.length-1);
const liveTurnMs=600_000;
test('connected models hand off the previous proof and run the test in one live Task Chat',
  {skip:!liveIds.length,timeout:liveTurns*(liveTurnMs+30000)},async t=>{
  assert.ok(liveIds.length>=2 && new Set(liveIds).size===liveIds.length && liveIds.every(id=>PROVIDER_CONNECTOR_IDS.includes(id)));
  const {liveExecutors,liveInstance}=await import('./helpers/task-chat-live-matrix.mjs');
  const instance=liveInstance();
  const h=await workspaceHost(t,matrixChat,instance.presets.codex.modelId);
  const executors=await liveExecutors(h,liveIds,instance,{maxTurnMs:liveTurnMs});
  for(const {route} of Object.values(executors))t.diagnostic('Model '+route.connectorId+' '+route.modelId+' '+route.transport);
  const trail=circuit(liveIds);
  const expected=liveIds.flatMap(from=>liveIds.filter(to=>to!==from).map(to=>from+' → '+to)).sort();
  const observed=[];
  const verifyCursorReceipt=liveIds.length===2 && trail[0]==='codex' && trail[1]==='cursor';
  const result=await runMatrix(h,executors,trail,{commandResults:verifyCursorReceipt,receiptOnlyOnReturn:verifyCursorReceipt,onEdge:edge=>{
    if(verifyCursorReceipt && edge.to==='codex'){
      assert.equal(edge.resumes,true);
      assert.equal(edge.narrowed,false,'The reviewed return includes the host-verified Cursor test result');
    }
    observed.push(edge.from+' → '+edge.to);
    console.log('Live '+JSON.stringify(edge));
  }});
  assert.deepEqual(observed.sort(),expected);
  assert.deepEqual(result,{turns:expected.length+1,sessions:liveIds.length});
  if(verifyCursorReceipt){
    const calls=executors.codex.dispatches;
    assert.equal(calls.length,2,'Only the seed and return reached Codex, including after reopen and replay');
    assert.equal(calls[0].threadId,calls[1].threadId);
    const receipts=calls.flatMap(call=>call.entries.filter(entry=>entry.kind==='verified_command_result'));
    assert.deepEqual(receipts.map(r=>[r.source,r.operationId,r.exitCode]),[['cursor','matrix-command-1',0]]);
    t.diagnostic('One verified Cursor receipt reached the original Codex session; reopening and replay added no dispatch or test execution.');
  }
});

test('one live Task Chat resumes Local after Claude Code and again after NeuralDeep',
  {skip:process.env.PRITHA_STAGE10_LIVE_LOCAL_RETURN!=='1',timeout:5*(liveTurnMs+30000)},async t=>{
  const {liveExecutors,liveInstance}=await import('./helpers/task-chat-live-matrix.mjs');
  const instance=liveInstance();
  const h=await workspaceHost(t,matrixChat,instance.presets.codex.modelId);
  const trail=['local','claude','local','neuraldeep','local'];
  const executors=await liveExecutors(h,trail,instance,{maxTurnMs:liveTurnMs});
  const returns=[];
  const result=await runMatrix(h,executors,trail,{onEdge:edge=>{
    if(edge.to==='local'){
      assert.equal(edge.resumes,true);
      returns.push(edge.from);
    }
    t.diagnostic('Live '+JSON.stringify(edge));
  }});
  assert.deepEqual(returns,['claude','neuraldeep']);
  assert.deepEqual(result,{turns:5,sessions:3});
});

const cursorPeers=['claude','local','neuraldeep'];
const cursorTrail=['cursor',...cursorPeers.flatMap(peer=>[peer,'cursor'])];

test('a live Cursor test whose accepted response was lost is found after returning to Codex', {
  skip:process.env.PRITHA_STAGE10_LIVE_LOST_REPLY!=='1',timeout:3*(liveTurnMs+30000)
},async t=>{
  const {liveExecutors,liveInstance,observeCursorPrompts}=await import('./helpers/task-chat-live-matrix.mjs');
  const instance=liveInstance();
  const h=await workspaceHost(t,matrixChat,instance.presets.codex.modelId);
  const cursor=observeCursorPrompts(t);
  const trail=['codex','cursor','codex'];
  const executors=await liveExecutors(h,trail,instance,{maxTurnMs:liveTurnMs});
  const result=await runMatrix(h,executors,trail,{commandResults:true,receiptOnlyOnReturn:true,loseAcceptedResponseAt:1,
    onEdge:edge=>t.diagnostic('Live '+JSON.stringify(edge))});
  assert.deepEqual(result,{turns:3,sessions:2});
  assert.equal(cursor.calls.length,1);
  const calls=executors.codex.dispatches;
  assert.equal(calls.length,2);
  assert.equal(calls[0].threadId,calls[1].threadId);
  const facts=calls.flatMap(call=>call.entries.filter(entry=>entry.kind==='verified_command_result'));
  assert.deepEqual(facts.map(fact=>[fact.source,fact.operationId,fact.exitCode]),[['cursor','matrix-command-1',0]]);
  t.diagnostic('Cursor received one task prompt. After return and reopen two read-only lookups found the same original turn. Codex received one verified Cursor test result. Three test executions in order.');
});

for(const live of [false,true])test('one '+(live?'live':'simulated')+' Task Chat returns each of three test results once to the original Cursor session',{
  skip:live?process.env.PRITHA_STAGE10_LIVE_CURSOR_RETURN!=='1':process.platform!=='darwin',
  timeout:live?cursorTrail.length*(liveTurnMs+30000):120000
},async t=>{
  const h=await workspaceHost(t,matrixChat);
  let executors,observer;
  if(live){
    const {liveExecutors,liveInstance,observeCursorPrompts}=await import('./helpers/task-chat-live-matrix.mjs');
    observer=observeCursorPrompts(t);
    // Keep each real executor's configured turn timeout. The test deadline
    // above bounds the whole circuit, including process startup and replay.
    executors=await liveExecutors(h,cursorTrail,liveInstance(),{maxTurnMs:Infinity});
    executors.cursor={...executors.cursor,get wire(){return observer.entries;}};
  }else executors=simulatedExecutors(h);
  const edges=[],receipts=[];
  const result=await runMatrix(h,executors,cursorTrail,{commandResults:true,receiptOnlyOnReturn:true,onEdge:edge=>{
    edges.push([edge.from,edge.to]);
    if(edge.to==='cursor'){
      assert.equal(edge.resumes,true);
      assert.equal(edge.narrowed,false);
      const entries=executors.cursor.wire;
      assert.deepEqual(entries.map(row=>[row.kind,row.source,row.exitCode]),[['verified_command_result',edge.from,0]]);
      receipts.push(entries[0]);
    }
    if(live)console.log('Live '+JSON.stringify(edge));
  }});
  assert.deepEqual(edges,cursorPeers.flatMap(peer=>[['cursor',peer],[peer,'cursor']]));
  assert.deepEqual(result,{turns:7,sessions:4});
  assert.equal(new Set(receipts.map(r=>r.output.trim())).size,3);
  if(live){
    const {calls}=observer;
    assert.equal(calls.length,4,'Reopen and replay must leave exactly four real Cursor task prompts');
    const seed=calls[0];
    assert.equal(seed.method,'session/new');
    assert.ok(seed.sessionId);
    assert.ok(seed.confirmedId===seed.sessionId,'Grok Build identified the original native session');
    const text=calls.map(call=>call.text).join('\n');
    for(const [index,receipt] of receipts.entries()){
      const call=calls[index+1],stdout=receipt.output.trim();
      assert.ok(['session/resume','session/load'].includes(call.method) && call.restoredId===seed.sessionId && call.confirmedId===seed.sessionId && call.sessionId===seed.sessionId,
        'Returned to the exact native Cursor session');
      assert.equal(call.text.split(stdout).length-1,1);
      assert.equal(text.split(stdout).length-1,1,'An earlier verified stdout was delivered again');
    }
    t.diagnostic('7 ordered turns and 7 executions after reopen and replay. 4 ACP prompts in the original Cursor session; each of the 3 prior test outputs appeared once across all 4 prompts.');
  }
});
