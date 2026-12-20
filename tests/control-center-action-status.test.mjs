import os from "node:os";
import path from "node:path";
import { acquireChildRuntimeLock } from "../scripts/lib/child-runtime-lock.mjs";
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import ts from '../interfaces/control-center/node_modules/typescript/lib/typescript.js';
import {createProbeCache} from '../scripts/lib/async-probe.mjs';

const source=fs.readFileSync('interfaces/control-center/src/lib/control-center/server.ts','utf8');
const tree=ts.createSourceFile('server.ts',source,ts.ScriptTarget.Latest,true);
const functions=new Set(['controlCenterStatusCacheKey','getControlCenterStatus','getControlCenterAgent','runAgentRuntimeAction','runLockedRuntimeAction']);
const declarations=tree.statements.filter(node=>
  ts.isFunctionDeclaration(node)&&functions.has(node.name?.text) ||
  ts.isVariableStatement(node)&&node.declarationList.declarations.some(d=>d.name.getText(tree)==='statusReadCache'));
const code=ts.transpileModule(declarations.map(n=>n.getText(tree)).join('\n'),{
  compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022},
}).outputText.replace(/^export /gm,'');

function fixture({scoped=false,family=false,granted=family,peer='none', runtimeLock, beforeExecute}={}){
  let root='/fixture/main',mode='ok',executions=0,reads=0,issued=0,revoked=0,peerIssued=0,peerRevoked=0,lastEnv=null;
  const running=new Map(),audits=[],commandEnv={FIXTURE_PORT:'3441'},peerCalls=[],familyActions=[];
  // Freeze cache time: the next read must observe the action without waiting
  // for expiry. Only process execution and host diagnostics are fixtures.
  const context={
    acquireChildRuntimeLock:runtimeLock || (()=>({release(){}})),
    sharedProbeCache:(_name,options)=>createProbeCache({...options,now:()=>0}),
    resolvePrithaRoot:()=>root,
    resolvePrithaStateRoot:r=>r+'/state',
    resolvePrithaAgentParent:r=>r+'/children',
    readControlCenterStatus:async()=>{reads++;return {root,childAgents:[{id:'agent',identity:family?{agentId:'authored-child'}:undefined,name:'Fixture',control:{},running:running.get(root)===true}]};},
    selectAgent:(agents,id)=>agents.find(a=>a.id===id)||null,
    buildOperatorActionPlan:()=>({actionEnabled:true,checks:[],confirmation:{requiredPhrase:'confirm'}}),
    operatorActionPhrase:()=> 'confirm',
    blockedOperatorActionResult:()=>({ok:false,status:'pending_confirmation'}),
    operationManifestForAgent:()=>({folder:{absolutePath:root+'/children/agent'},manifest:{}}),
    approvedChildModel:()=>scoped?{configuration:{connection:'pritha'},contractHash:'fixture'}:null,
    approvedFamilyContract:()=>family?{}:null,
    hasFamilyGrant:()=>granted,
    issueFamilyConnection:(_context,id)=>{familyActions.push(['issue',id]);return {PRITHA_FAMILY_MEMORY_TOKEN:'fixture-connection'};},
    revokeFamilyConnection:(_context,id,_remove,token)=>familyActions.push(['revoke',id,token]),
    APP_PORT:3420,
    issueChildModelConnection:()=>{issued++;return {PRITHA_CHILD_MODEL_URL:'http://127.0.0.1:3420/api/child-model',PRITHA_CHILD_MODEL_TOKEN:'synthetic'};},
    revokeChildModelConnection:()=>{revoked++;},
    // Agent communication: the catalog names the authored agent; `peer` says whether it may delegate.
    readAgentCatalog:()=>({agents:[]}),
    findCatalogAgent:(_catalog,id)=>({agentId:'authored-'+id}),
    peerStartEnvironment:(input,options)=>{
      peerCalls.push(['start',input,options]);
      if(peer==='throws')throw Object.assign(Error('fixture peer failure'),{code:'fixture_peer_failure'});
      if(peer!=='eligible')return {};
      peerIssued++;return {PRITHA_PEER_URL:'http://127.0.0.1:3420/api/agent-communication',PRITHA_PEER_TOKEN:'synthetic-peer'};
    },
    revokePeerAccess:(agentId,options)=>{peerCalls.push(['revoke',agentId,options]);peerRevoked++;return true;},
    console:{error:()=>{}},
    validateStructuredOperationsCommand:()=>({ok:true,command:{argv:['fixture']},env:commandEnv,warnings:[]}),
    executeStructuredAgentCommand:async({action,env,restrictedEnvironment,peerEnvironment})=>{
      lastEnv=peerEnvironment?.PRITHA_PEER_TOKEN?{...env,...peerEnvironment}:env;
      if(family){
        assert.equal(restrictedEnvironment,true);
        assert.equal(env.PRITHA_FAMILY_MEMORY_TOKEN, action==='start'?'fixture-connection':undefined);
      }
      if (beforeExecute) await beforeExecute(action);
      executions++;running.set(root,action==='start');
      if(mode==='throw')throw Error('fixture execution error');
      return {status:mode==='failed'?'failed':action==='start'?'running':'stopped',exitCode:mode==='failed'?1:0,readiness:{status:action==='start'?'ok':'failed'}};
    },
    countChecks:()=>({passed:0,warnings:0,failed:0}),
    operatorActionAuditLogRelativePath:()=> 'fixture-audit',
    auditEntryId:()=> 'fixture-action',
    appendManualCheckAudit:(_status,result)=>audits.push(result),
  };
  const api=new Function(...Object.keys(context),code+'\nreturn {getControlCenterStatus,runAgentRuntimeAction};')(...Object.values(context));
  return {...api,familyActions,setRoot:r=>{root=r;},setMode:m=>{mode=m;},stats:()=>({reads,executions,issued,revoked,audits:audits.length}),
    peer:()=>({issued:peerIssued,revoked:peerRevoked,env:lastEnv,commandEnv,calls:peerCalls})};
}

test('the first catalog read after Start and Stop observes the completed action',async()=>{
  const f=fixture();
  assert.equal((await f.getControlCenterStatus()).childAgents[0].running,false);
  for(const action of ['start','stop']){
    assert.equal((await f.runAgentRuntimeAction('agent',action,'confirm')).ok,true);
    const current=await f.getControlCenterStatus();
    assert.equal(current.childAgents[0].running,action==='start');
    assert.equal(await f.getControlCenterStatus(),current,'ordinary reads retain the warm cache');
  }
  assert.equal(f.stats().executions,2);
});

test('runtime mutation invalidates only its own instance status',async()=>{
  const f=fixture();f.setRoot('/fixture/other');const other=await f.getControlCenterStatus();
  f.setRoot('/fixture/main');await f.runAgentRuntimeAction('agent','start','confirm');
  assert.equal((await f.getControlCenterStatus()).childAgents[0].running,true);
  const before=f.stats().reads;f.setRoot('/fixture/other');
  assert.equal(await f.getControlCenterStatus(),other);assert.equal(f.stats().reads,before);
});

test('a failed runtime command still refreshes observed service state',async()=>{
  const f=fixture();f.setMode('failed');
  assert.equal((await f.runAgentRuntimeAction('agent','start','confirm')).ok,false);
  assert.equal((await f.getControlCenterStatus()).childAgents[0].running,true);
});

test('an unexpected execution error cannot retain the pre-action snapshot',async()=>{
  const f=fixture();f.setMode('throw');
  await assert.rejects(f.runAgentRuntimeAction('agent','start','confirm'),/fixture execution error/);
  assert.equal((await f.getControlCenterStatus()).childAgents[0].running,true);
});

test('a rejected confirmation neither runs the command nor discards its fresh diagnostic',async()=>{
  const f=fixture();assert.equal((await f.runAgentRuntimeAction('agent','start','wrong')).ok,false);
  const before=f.stats().reads,current=await f.getControlCenterStatus();
  assert.equal(current.childAgents[0].running,false);assert.equal(f.stats().executions,0);
  assert.equal(f.stats().reads,before);
});

test('failed Start, thrown execution and Stop revoke the scoped model connection',async()=>{
  for(const mode of ['failed','throw']){
    const f=fixture({scoped:true});f.setMode(mode);
    if(mode==='throw')await assert.rejects(f.runAgentRuntimeAction('agent','start','confirm'),/fixture execution error/);
    else assert.equal((await f.runAgentRuntimeAction('agent','start','confirm')).ok,false);
    assert.equal(f.stats().issued,1);assert.equal(f.stats().revoked,1);
  }
  const f=fixture({scoped:true});await f.runAgentRuntimeAction('agent','stop','confirm');
  assert.equal(f.stats().issued,0);assert.equal(f.stats().revoked,1);
});

test('managed dictionary Start binds the authored child and failed Start and Stop revoke its connection',async()=>{
  const f=fixture({family:true});f.setMode('failed');
  await f.runAgentRuntimeAction('agent','start','confirm');
  assert.deepEqual(f.familyActions,[['issue','authored-child'],['revoke','authored-child','fixture-connection']]);
  f.setMode('ok');await f.runAgentRuntimeAction('agent','start','confirm');await f.runAgentRuntimeAction('agent','stop','confirm');
  assert.deepEqual(f.familyActions.slice(2),[['issue','authored-child'],['revoke','authored-child',undefined]]);
  const revoked=fixture({family:true,granted:false});
  assert.equal((await revoked.runAgentRuntimeAction('agent','stop','confirm')).status,'stopped');
});

test('an agent that may not delegate starts and stops with exactly its previous environment',async()=>{
  // Not scoped: the command gets the validated environment itself, not a copy with anything added.
  const plain=fixture();
  for(const action of ['start','stop']){
    await plain.runAgentRuntimeAction('agent',action,'confirm');
    assert.equal(plain.peer().env,plain.peer().commandEnv,action);
  }
  assert.deepEqual([plain.peer().issued,plain.peer().revoked],[0,1],'Stop revokes; nothing was issued');
  // Scoped: the restricted environment with the model connection, and no peer variable.
  const scoped=fixture({scoped:true});
  await scoped.runAgentRuntimeAction('agent','start','confirm');
  const env=scoped.peer().env;
  assert.deepEqual([env.FIXTURE_PORT,env.PRITHA_CHILD_MODEL_TOKEN,Object.keys(env).filter(key=>key.startsWith('PRITHA_PEER'))],['3441','synthetic',[]]);
  // The host is asked about the authored agent of this instance, on the Control Center's own port.
  assert.deepEqual(scoped.peer().calls,[['start',{agentId:'authored-agent',port:3420},{root:'/fixture/main'}]]);
});

test('an agent that may delegate gets its peer token at Start; failed Start, thrown execution and Stop revoke it',async()=>{
  for(const scoped of [false,true]){
    const f=fixture({scoped,peer:'eligible'});
    assert.equal((await f.runAgentRuntimeAction('agent','start','confirm')).ok,true);
    const env=f.peer().env;
    assert.deepEqual([env.PRITHA_PEER_URL,env.PRITHA_PEER_TOKEN,env.FIXTURE_PORT],['http://127.0.0.1:3420/api/agent-communication','synthetic-peer','3441']);
    assert.equal(env.PRITHA_CHILD_MODEL_TOKEN,scoped?'synthetic':undefined);
    assert.deepEqual(f.peer().commandEnv,{FIXTURE_PORT:'3441'},'the validated environment itself is not changed');
    assert.deepEqual([f.peer().issued,f.peer().revoked],[1,0]);
    await f.runAgentRuntimeAction('agent','stop','confirm');
    assert.deepEqual([f.peer().issued,f.peer().revoked],[1,1]);
    assert.deepEqual(f.peer().calls.at(-1),['revoke','authored-agent',{root:'/fixture/main'}]);
  }
  for(const mode of ['failed','throw']){
    const f=fixture({peer:'eligible'});f.setMode(mode);
    if(mode==='throw')await assert.rejects(f.runAgentRuntimeAction('agent','start','confirm'),/fixture execution error/);
    else assert.equal((await f.runAgentRuntimeAction('agent','start','confirm')).ok,false);
    assert.deepEqual([f.peer().issued,f.peer().revoked],[1,1],mode);
  }
  // A failed or thrown Stop does not revoke twice, and never issues.
  const stop=fixture({peer:'eligible'});stop.setMode('failed');
  await stop.runAgentRuntimeAction('agent','stop','confirm');
  assert.deepEqual([stop.peer().issued,stop.peer().revoked],[0,1]);
});

test('a peer token that cannot be issued does not block Start',async()=>{
  const f=fixture({peer:'throws'});
  assert.equal((await f.runAgentRuntimeAction('agent','start','confirm')).ok,true);
  assert.equal(f.peer().env,f.peer().commandEnv,'the agent starts with its previous environment');
  assert.deepEqual([f.peer().issued,f.peer().revoked,f.stats().executions],[0,1,1]);
});

test('a child with dictionary and peer access receives both at Start and releases both after a failed Start', async () => {
  const f = fixture({ family: true, peer: 'eligible' });
  f.setMode('failed');
  await f.runAgentRuntimeAction('agent', 'start', 'confirm');
  assert.equal(f.peer().env.PRITHA_FAMILY_MEMORY_TOKEN, 'fixture-connection');
  assert.equal(f.peer().env.PRITHA_PEER_TOKEN, 'synthetic-peer');
  assert.deepEqual(f.familyActions, [['issue', 'authored-child'], ['revoke', 'authored-child', 'fixture-connection']]);
  assert.deepEqual(f.peer().calls.map(([operation]) => operation), ['start', 'revoke']);

  const unavailable = fixture({ family: true, peer: 'throws' });
  assert.equal((await unavailable.runAgentRuntimeAction('agent', 'start', 'confirm')).ok, true);
  assert.equal(unavailable.peer().env.PRITHA_FAMILY_MEMORY_TOKEN, 'fixture-connection');
  assert.equal(unavailable.peer().env.PRITHA_PEER_TOKEN, undefined);
});

test("overlapping Start and Stop cannot issue or revoke another Start's model connection", async t => {
  const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), "runtime-transaction-"));
  t.after(() => fs.rmSync(stateRoot, {recursive: true, force: true}));
  const entered = Promise.withResolvers(), proceed = Promise.withResolvers();
  const app = fixture({scoped: true, runtimeLock: (_, id) => acquireChildRuntimeLock(stateRoot, id),
    beforeExecute: async action => { if (action === "start") { entered.resolve(); await proceed.promise; } }});
  const first = app.runAgentRuntimeAction("agent", "start", "confirm");
  try {
    await entered.promise;
    for (const action of ["start", "stop"]) {
      assert.equal((await app.runAgentRuntimeAction("agent", action, "confirm")).ok, false);
    }
    assert.equal(app.stats().issued, 1);
    assert.equal(app.stats().revoked, 0);
  } finally { proceed.resolve(); }
  assert.equal((await first).ok, true);
  assert.equal((await app.runAgentRuntimeAction("agent", "stop", "confirm")).ok, true);
  assert.equal(app.stats().revoked, 1);
});
