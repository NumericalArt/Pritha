import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, statSync,symlinkSync,realpathSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { ExecutionCoordinator } from '../scripts/lib/execution-coordinator.mjs';
const moduleUrl = pathToFileURL(path.resolve('scripts/lib/execution-coordinator.mjs')).href;
function fixture() {
  const stateRoot = mkdtempSync(path.join(tmpdir(), 'pritha-execution-test-'));
  const db = new ExecutionCoordinator({ stateRoot });
  return { stateRoot, db, close() { db.close(); rmSync(stateRoot, { recursive: true, force: true }); } };
}
function child(stateRoot, body, onOutput = () => {}, beforeOpen = '') {
  const script = `import {ExecutionCoordinator} from ${JSON.stringify(moduleUrl)};${beforeOpen};const db=new ExecutionCoordinator({stateRoot:${JSON.stringify(stateRoot)}});${body};db.close();`;
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore','pipe','pipe'] });
    let out='',err=''; p.stdout.on('data',d=>{out+=d;onOutput(d.toString());}); p.stderr.on('data',d=>err+=d);
    p.on('error',reject);p.on('exit',code=>code===0?resolve(out.trim()):reject(new Error(err)));
  });
}
test('independent workers reserve one intent and reject payload reuse', async () => {
  const f=fixture();
  try {
    const results=await Promise.all(Array.from({length:4},()=>child(f.stateRoot, `console.log(db.reserveIntent('create:one','payload',{kind:'create'}).created)`)));
    assert.equal(results.filter(r=>r==='true').length,1);
    assert.throws(()=>f.db.reserveIntent('create:one','different',{kind:'create'}), {code:'idempotency_conflict'});
    const before=f.db.getIntent('create:one');
    f.db.updateIntent('create:one',{state:'dispatching'},before.revision);
    assert.throws(()=>f.db.updateIntent('create:one',{state:'bound'},before.revision),{code:'execution_revision_conflict'});
    assert.equal(statSync(f.db.file).mode & 0o777,0o600);
  } finally { f.close(); }
});
test('native claims survive dispatcher exit and require exact generation to release', async () => {
  const f=fixture();
  try {
    await child(f.stateRoot, `db.claim(['storage:thread'],'old-owner',{kind:'turn',detail:{nativeTurnId:'turn-1'}})`);
    assert.equal(f.db.claim(['storage:thread'],'new-owner'),null);
    const old=f.db.claims()[0];
    assert.equal(f.db.reconcileRelease(old.owner,'wrong-generation'),0);
    assert.equal(f.db.claim(['storage:thread'],'new-owner'),null);
    assert.equal(f.db.reconcileRelease(old.owner,old.generation),1);
    const current=f.db.claim(['storage:thread'],'new-owner'); assert.ok(current);
    assert.equal(f.db.reconcileRelease(old.owner,old.generation),0);
    current.assertOwned(); current.release();
  } finally { f.close(); }
});
test('metadata locks recover after proven process exit; execution locks never use age', async () => {
  const f=fixture();
  try {
    await child(f.stateRoot, `db.claim(['metadata:registry'],'abandoned',{kind:'metadata'})`);
    assert.equal(await f.db.withMutation('registry',async()=>42),42);
    assert.equal(f.db.claims().length,0);
    const workspace='workspace:'+realpathSync(f.stateRoot);
    await child(f.stateRoot,`db.claim([${JSON.stringify(workspace)}],'handoff-reader',{kind:'metadata'})`);
    const nested=f.db.claim([workspace+'/nested'],'next-editor');
    assert.ok(nested); nested.release();
    const again=f.db.claim([workspace],'handoff-retry',{kind:'metadata'});
    assert.ok(again); again.release();
    const first=f.db.claim(['repo'],'writer');
    f.db.db.prepare("UPDATE execution_claims SET value=?").run(JSON.stringify({createdAt:'1970-01-01'}));
    assert.equal(f.db.claim(['repo'],'second'),null);
    first.release();
  } finally { f.close(); }
});
test('capacity and resource claims are atomic, read-only work can coexist', () => {
  const f=fixture();
  try {
    const a=f.db.claim(['repo'],'a',{mode:'read',capacity:2});
    const b=f.db.claim(['repo'],'b',{mode:'read',capacity:2});
    assert.ok(a&&b);
    assert.equal(f.db.claim(['other'],'c',{capacity:2}),null);
    b.release(); assert.equal(f.db.claim(['repo'],'writer'),null);
    a.release(); const c=f.db.claim(['repo','service'],'writer');assert.ok(c);c.release();
  } finally { f.close(); }
});
test('serialized asynchronous registry mutations do not lose writes across processes', async () => {
  const f=fixture();
  try {
    const work=`await db.withMutation('test', async()=>{const key='counter';const row=db.getIntent(key);if(!row)db.reserveIntent(key,'one',{kind:'counter',count:0});const count=db.getIntent(key).count;await new Promise(r=>setTimeout(r,20));db.updateIntent(key,{count:count+1});})`;
    await Promise.all(Array.from({length:5},()=>child(f.stateRoot,work)));
    assert.equal(f.db.getIntent('counter').count,5);
  } finally { f.close(); }
});
test('metadata release waits for a competing writer without repeating the mutation', async () => {
  const f=fixture(); let blocker=Promise.resolve(), calls=0;
  try {
    const result=await f.db.withMutation('release-contention',async()=>{
      calls++;
      let acquired;
      const ready=new Promise(resolve=>{acquired=resolve;});
      blocker=child(f.stateRoot, `db.db.exec('BEGIN IMMEDIATE');console.log('locked');await new Promise(r=>setTimeout(r,400));db.db.exec('COMMIT')`,()=>acquired());
      await Promise.race([ready,blocker.then(()=>{throw new Error('writer exited before signalling its lock');})]);
      return 'written';
    },{timeoutMs:2000});
    await blocker;
    assert.equal(result,'written');assert.equal(calls,1);assert.equal(f.db.claims().length,0);
  } finally { await blocker;f.close(); }
});
test('a worker reserves its intent after a temporary writer releases the database',async()=>{
  const f=fixture();let locked=false,writer=Promise.resolve();
  try {
    f.db.db.exec('BEGIN IMMEDIATE');locked=true;
    writer=child(f.stateRoot,"console.log(db.reserveIntent('contended','same',{kind:'fixture'}).created)")
      .then(value=>({value}),error=>({error}));
    await new Promise(resolve=>setTimeout(resolve,400));
    f.db.db.exec('ROLLBACK');locked=false;
    const result=await writer;if(result.error)throw result.error;
    assert.equal(result.value,'true');assert.equal(f.db.getIntent('contended').revision,1);
  }finally{if(locked)f.db.db.exec('ROLLBACK');await writer;f.close();}
});
test('opening an existing coordinator to read progress does not need the writer lock',async()=>{
  const f=fixture();
  try {
    f.db.db.exec('BEGIN IMMEDIATE');
    assert.equal(await child(f.stateRoot,"console.log(db.claims().length)"),'0');
  } finally {f.db.db.exec('ROLLBACK');f.close();}
});
test('concurrent first opens initialize the whole schema and keep every distinct intent',async()=>{
  const stateRoot=mkdtempSync(path.join(tmpdir(),'pritha-first-open-'));
  try {
    await Promise.all(Array.from({length:5},(_,i)=>child(stateRoot,`db.reserveIntent('first_${i}','same',{kind:'fixture'})`)));
    const db=new ExecutionCoordinator({stateRoot});
    try {assert.equal(db.listIntents({kind:'fixture'}).length,5);}finally{db.close();}
  }finally{rmSync(stateRoot,{recursive:true,force:true});}
});

test('a SQLite sidecar disappearing during the file check does not prevent task admission',async()=>{
  const stateRoot=realpathSync(mkdtempSync(path.join(tmpdir(),'pritha-sidecar-race-'))),directory=path.join(stateRoot,'execution');mkdirSync(directory);
  try{
    const wal=path.join(directory,'execution.sqlite-wal');
    const prelude=`import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';
      fs.writeFileSync(${JSON.stringify(wal)},'');const original=fs.lstatSync;let removed=false;
      fs.lstatSync=(file,...args)=>{if(file===${JSON.stringify(wal)}&&!removed){removed=true;fs.rmSync(file);}return original(file,...args);};syncBuiltinESMExports();`;
    assert.equal(await child(stateRoot,"db.reserveIntent('after-wal-close','same',{kind:'fixture'});console.log(removed && db.listIntents({kind:'fixture'}).length===1)",undefined,prelude),'true');
  }finally{rmSync(stateRoot,{recursive:true,force:true});}
});

test('database and sidecar dangling symlinks and directories are still refused before SQLite opens',()=>{
  for(const suffix of ['','-wal','-shm'])for(const kind of ['symlink','directory']){
    const stateRoot=mkdtempSync(path.join(tmpdir(),'pritha-sidecar-type-')),directory=path.join(stateRoot,'execution');mkdirSync(directory);
    try{
      const file=path.join(directory,'execution.sqlite'+suffix);
      if(kind==='symlink')symlinkSync(path.join(stateRoot,'missing-private-target'),file);else mkdirSync(file);
      assert.throws(()=>new ExecutionCoordinator({stateRoot}),{code:'execution_store_invalid_file'});
    }finally{rmSync(stateRoot,{recursive:true,force:true});}
  }
});

test('nested workspaces conflict across workers, but siblings and read-only ancestors coexist',async()=>{
  const f=fixture();
  try {
    const reader=f.db.claim(['workspace:/project'],'reader',{mode:'read'});
    assert.equal(await child(f.stateRoot,`console.log(Boolean(db.claim(['workspace:/project/child'],'writer')))`),'false');
    const childReader=f.db.claim(['workspace:/project/child'],'child-reader',{mode:'read'});
    assert.ok(childReader);reader.release();childReader.release();
    const a=f.db.claim(['workspace:/project/a'],'a');
    const b=f.db.claim(['workspace:/project/b'],'b');assert.ok(a&&b);
    assert.equal(f.db.extend(a.owner,a.generation,['workspace:/project']),false);
    b.release();assert.equal(f.db.extend(a.owner,a.generation,['workspace:/project']),true);
    assert.equal(f.db.claim(['workspace:/project/a/nested'],'third'),null);a.release();
  }finally{f.close();}
});

test('queue admission limits are atomic across processes and include reserved entries',async()=>{
  const f=fixture();
  try {
    const results=await Promise.all(Array.from({length:6},(_,i)=>child(f.stateRoot,`try{db.reserveIntent('queued:${i}','hash',{kind:'queue',chatId:'one'},{limit:{max:4,states:['queued'],scopeField:'chatId',scopeMax:2}});console.log('admitted')}catch(e){console.log(e.code)}`)));
    assert.equal(results.filter(row=>row==='admitted').length,2);
    assert.equal(results.filter(row=>row==='execution_queue_full').length,4);
  }finally{f.close();}
});

// Peer delegation (plan S2): a guard charges one shared intent in the same
// transaction as the new one, and HTTP claims of dead owners are reconciled.
const vetoError=(code)=>Object.assign(new Error(code),{code});
const budgetGuard=cost=>`(intent,tx)=>{const root=tx.getIntent('peer-root:r1');if(root.remaining<${cost})throw Object.assign(new Error('budget'),{code:'peer_budget_exhausted'});tx.updateIntent('peer-root:r1',{remaining:root.remaining-${cost}},root.revision);}`;

test('a guard reserves tasks against one shared budget atomically across processes',async()=>{
  const f=fixture();
  try {
    f.db.reserveIntent('peer-root:r1','root',{kind:'peer-root',remaining:100});
    const results=await Promise.all(Array.from({length:6},(_,i)=>child(f.stateRoot,`try{db.reserveIntent('peer-task:${i}','h${i}',{kind:'peer-task',caller_agent_id:'caller-${i}'},{guard:${budgetGuard(40)}});console.log('admitted')}catch(e){console.log(e.code)}`)));
    assert.equal(results.filter(row=>row==='admitted').length,2);
    assert.equal(results.filter(row=>row==='peer_budget_exhausted').length,4);
    const root=f.db.getIntent('peer-root:r1');
    assert.equal(root.remaining,20);assert.equal(root.revision,3);
    assert.equal(f.db.listIntents({kind:'peer-task'}).length,2);
  }finally{f.close();}
});

test('a guard veto rolls back its update and the new intent; a replay never runs it',()=>{
  const f=fixture();
  try {
    f.db.reserveIntent('peer-root:r1','root',{kind:'peer-root',remaining:100});
    f.db.reserveIntent('peer-root:r2','root',{kind:'peer-root',remaining:5});
    const root=f.db.getIntent('peer-root:r1'),events=f.db.eventWindow().newest;
    const attempt=(guard,code)=>assert.throws(()=>f.db.reserveIntent('peer-task:a','h',{kind:'peer-task'},{guard}),{code});
    attempt((intent,tx)=>{tx.updateIntent('peer-root:r1',{remaining:0},1);throw vetoError('peer_quota_exceeded');},'peer_quota_exceeded');
    attempt((intent,tx)=>{tx.updateIntent('peer-root:r1',{remaining:0},2);},'execution_revision_conflict');
    attempt((intent,tx)=>{tx.updateIntent('peer-root:r1',{remaining:0});},'execution_revision_required');
    attempt((intent,tx)=>{tx.updateIntent('peer-root:r1',{remaining:0},1);tx.updateIntent('peer-root:r2',{remaining:0},1);},'execution_scope_update_limit');
    let late;
    attempt(async(intent,tx)=>{tx.updateIntent('peer-root:r1',{remaining:1},1);late=tx;},'execution_guard_must_be_synchronous');
    assert.throws(()=>late.getIntent('peer-root:r1'),{code:'execution_scope_closed'});
    attempt('yes','execution_guard_invalid');
    assert.deepEqual(f.db.getIntent('peer-root:r1'),root);
    assert.equal(f.db.getIntent('peer-root:r2').remaining,5);
    assert.equal(f.db.getIntent('peer-task:a'),null);
    assert.equal(f.db.eventWindow().newest,events);
    let calls=0,seen;
    const guard=(intent,tx)=>{calls++;seen={...intent};intent.kind='changed';intent.state='admitted';tx.updateIntent('peer-root:r1',{remaining:90},1);};
    const first=f.db.reserveIntent('peer-task:a','h',{kind:'peer-task',caller_agent_id:'c1'},{guard});
    assert.equal(first.created,true);
    assert.deepEqual(seen,first.intent);
    assert.equal(f.db.getIntent('peer-task:a').kind,'peer-task');assert.equal(f.db.getIntent('peer-task:a').state,'reserved');
    assert.equal(f.db.getIntent('peer-root:r1').remaining,90);
    assert.equal(f.db.reserveIntent('peer-task:a','h',{kind:'peer-task'},{guard}).created,false);
    assert.throws(()=>f.db.reserveIntent('peer-task:a','other',{kind:'peer-task'},{guard}),{code:'idempotency_conflict'});
    // The per-caller limit is checked first, so a refused task never charges the budget.
    assert.throws(()=>f.db.reserveIntent('peer-task:b','h',{kind:'peer-task',caller_agent_id:'c1'},{limit:{max:16,states:['admitted','dispatching'],scopeField:'caller_agent_id',scopeMax:1},guard}),{code:'execution_queue_full'});
    assert.equal(calls,1);assert.equal(f.db.getIntent('peer-root:r1').remaining,90);
  }finally{f.close();}
});

test('a guard counts recent intents of one field value for a quota window',()=>{
  const f=fixture();
  try {
    for(const i of [1,2,3])f.db.reserveIntent(`peer-task:${i}`,'h',{kind:'peer-task',grant_id:'g1'});
    f.db.reserveIntent('peer-task:other','h',{kind:'peer-task',grant_id:'g2'});
    const old=f.db.getIntent('peer-task:1');
    f.db.db.prepare("UPDATE execution_intents SET value=? WHERE key=?").run(JSON.stringify({...old,createdAt:'2026-01-01T00:00:00.000Z'}),old.id);
    const since=new Date(Date.now()-3600_000).toISOString();
    const quota=max=>(intent,tx)=>{if(tx.countIntents({kind:'peer-task',field:'grant_id',value:intent.grant_id,createdSince:since})>=max)throw vetoError('peer_quota_exceeded');};
    assert.throws(()=>f.db.reserveIntent('peer-task:4','h',{kind:'peer-task',grant_id:'g1'},{guard:quota(2)}),{code:'peer_quota_exceeded'});
    assert.equal(f.db.reserveIntent('peer-task:4','h',{kind:'peer-task',grant_id:'g1'},{guard:quota(3)}).created,true);
    let counts;
    f.db.reserveIntent('peer-task:5','h',{kind:'peer-task',grant_id:'g2'},{guard:(intent,tx)=>{counts=[tx.countIntents({kind:'peer-task'}),tx.countIntents({kind:'peer-task',states:['admitted']}),tx.countIntents({kind:'peer-task',field:'grant_id',value:'g2'})];}});
    assert.deepEqual(counts,[5,0,1]);
    for(const options of [{},{kind:'peer-task',field:"grant_id')=1 OR 1=1 --",value:'g1'},{kind:'peer-task',field:'a.b',value:'x'},{kind:'peer-task',field:'grant_id',value:{}},{kind:'peer-task',states:[]},{kind:'peer-task',createdSince:'yesterday'}])
      assert.throws(()=>f.db.reserveIntent('peer-task:6','h',{kind:'peer-task'},{guard:(intent,tx)=>{tx.countIntents(options);}}),{code:'execution_count_invalid'},JSON.stringify(options));
  }finally{f.close();}
});

test('HTTP claim reconciliation releases only dead owners of the named kind after recording the outcome',async()=>{
  const f=fixture();let live=Promise.resolve();const done=path.join(f.stateRoot,'live-worker-may-exit');
  try {
    f.db.reserveIntent('peer-task:dead','h',{kind:'peer-task'});
    const dispatching=f.db.updateIntent('peer-task:dead',{state:'dispatching'},1);
    const claim=(resource,executionKind)=>`db.claim([${JSON.stringify(resource)}],${JSON.stringify(resource)},{kind:'turn',detail:{executionKind:${JSON.stringify(executionKind)},intentKey:'peer-task:dead'}})`;
    await child(f.stateRoot,claim('peer-capability:dead','peer-http'));
    await child(f.stateRoot,claim('voice-http:dead','voice-http'));
    const mine=f.db.claim(['peer-capability:mine'],'mine',{kind:'turn',detail:{executionKind:'peer-http'}});
    let claimed;const ready=new Promise(resolve=>{claimed=resolve;});
    live=child(f.stateRoot,`${claim('peer-capability:live','peer-http')};console.log('claimed');while(!fs.existsSync(${JSON.stringify(done)}))await new Promise(r=>setTimeout(r,20))`,()=>claimed(),"import fs from 'node:fs'");
    await Promise.race([ready,live.then(()=>{throw new Error('live worker exited before claiming');})]);
    for(const kind of ['peer','codex-native','Peer-http',''])assert.throws(()=>f.db.reconcileHttpClaims(kind,()=>{}),{code:'execution_kind_invalid'},kind);
    assert.throws(()=>f.db.reconcileHttpClaims('peer-http'),{code:'execution_reconcile_invalid'});
    // A failed or asynchronous record keeps the claim and the intent unchanged.
    assert.throws(()=>f.db.reconcileHttpClaims('peer-http',(detail,tx)=>{tx.updateIntent(detail.intentKey,{state:'outcome_unknown'},dispatching.revision);throw new Error('record failed');}),/record failed/);
    assert.throws(()=>f.db.reconcileHttpClaims('peer-http',async(detail,tx)=>{tx.updateIntent(detail.intentKey,{state:'outcome_unknown'},dispatching.revision);}),{code:'execution_reconcile_must_be_synchronous'});
    assert.equal(f.db.claims().length,4);
    assert.deepEqual(f.db.getIntent('peer-task:dead'),dispatching);
    const recorded=[];
    assert.equal(f.db.reconcileHttpClaims('peer-http',(detail,tx)=>{recorded.push(detail.intentKey);const current=tx.getIntent(detail.intentKey);tx.updateIntent(detail.intentKey,{state:'outcome_unknown'},current.revision);}),1);
    assert.deepEqual(recorded,['peer-task:dead']);
    assert.equal(f.db.getIntent('peer-task:dead').state,'outcome_unknown');
    assert.deepEqual(f.db.claims().map(row=>row.detail.executionKind).sort(),['peer-http','peer-http','voice-http']);
    assert.equal(f.db.reconcileHttpClaims('peer-http',()=>{}),0);
    assert.equal(f.db.reconcileVoiceHttpRequests(()=>{}),1);
    mine.release();
    writeFileSync(done,'');await live;
    assert.equal(f.db.reconcileHttpClaims('peer-http',()=>{}),1);
    assert.equal(f.db.claims().length,0);
  }finally{try{writeFileSync(done,'');}catch{}await live.catch(()=>{});f.close();}
});

test('retention deletes only communication records, by id and state, and keeps their events',()=>{
  const f=fixture();
  try{
    const reserve=(key,kind)=>f.db.reserveIntent(key,'hash-'+key,{kind}).intent;
    const done=reserve('peer-task:done','peer-task'),open=reserve('peer-task:open','peer-task'),root=reserve('peer-root:r1','peer-root'),turn=reserve('turn:t1','turn');
    f.db.updateIntent('peer-task:done',{state:'completed'},done.revision);
    f.db.updateIntent('turn:t1',{state:'completed'},turn.revision);
    // Chat and provider intents can never be deleted, whatever their state.
    for(const kind of ['turn','operation','peer-other',undefined])assert.throws(()=>f.db.deleteIntents(kind,[turn.id],{states:['completed']}),{code:'execution_delete_kind_invalid'});
    assert.throws(()=>f.db.deleteIntents('peer-task',['peer-task:done'],{states:['completed']}),{code:'execution_id_invalid'});
    assert.throws(()=>f.db.deleteIntents('peer-task','all',{states:['completed']}),{code:'execution_id_invalid'});
    for(const states of [undefined,[],[''],'completed'])assert.throws(()=>f.db.deleteIntents('peer-task',[done.id],{states}),{code:'execution_delete_states_invalid'});
    // Only the named kind, only in the named states: the open task, the root and the turn stay.
    assert.deepEqual(f.db.deleteIntents('peer-task',[done.id,open.id,root.id,turn.id,'f'.repeat(64)],{states:['completed','failed']}),[done.id]);
    assert.equal(f.db.getIntent('peer-task:done'),null);
    assert.deepEqual([f.db.getIntent('peer-task:open').state,f.db.getIntent('peer-root:r1').state,f.db.getIntent('turn:t1').state],['reserved','reserved','completed']);
    assert.deepEqual(f.db.deleteIntents('peer-root',[root.id,open.id],{states:['reserved']}),[root.id]);
    assert.deepEqual(f.db.deleteIntents('peer-task',[],{states:['completed']}),[]);
    // The audit trail outlives the record.
    assert.ok(f.db.events(0).some(event=>event.executionId===done.id && event.state==='completed'));
    // A deleted key can be reserved again as a new record.
    assert.equal(f.db.reserveIntent('peer-task:done','other-hash',{kind:'peer-task'}).created,true);
  }finally{f.close();}
});
test('a bounded listing is in creation order, and newest first holds the most recent intents',()=>{
  const f=fixture();
  try{
    const keys=[];
    for(let index=0;index<6;index++){keys.push(f.db.reserveIntent('peer-task:'+index,'hash-'+index,{kind:index===4?'turn':'peer-task'}).intent.id);}
    const ids=options=>f.db.listIntents(options).map(row=>row.id);
    assert.deepEqual(ids({}),keys);
    assert.deepEqual(ids({limit:2}),keys.slice(0,2),'by default a bound keeps the oldest');
    assert.deepEqual(ids({limit:2,newestFirst:true}),[keys[5],keys[4]]);
    assert.deepEqual(ids({newestFirst:true}),[...keys].reverse());
    assert.deepEqual(ids({kind:'peer-task',limit:3,newestFirst:true}),[keys[5],keys[3],keys[2]]);
    // An update does not make an intent newer: the order is the order of creation.
    f.db.updateIntent('peer-task:0',{state:'completed'},1);
    assert.deepEqual(ids({kind:'peer-task',states:['completed','reserved'],limit:2,newestFirst:true}),[keys[5],keys[3]]);
    // Only `true` reverses the order.
    for(const value of [false,undefined,null,0,1,'true','DESC'])assert.deepEqual(ids({limit:2,newestFirst:value}),keys.slice(0,2),String(value));
  }finally{f.close();}
});
