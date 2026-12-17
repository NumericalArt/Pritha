import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {CodexAppServerBuildExecutor} from '../../agents-mother/build-executors.mjs';
import {loadPrithaRuntimeEnv} from '../../lib/env.mjs';
import {resolvePrithaRoot,resolvePrithaStatePathFrom} from '../../lib/paths.mjs';
import {MeteredConnection,withSecondMessage} from './adapter.mjs';
import {auditArchive} from './audit.mjs';
import {analyze} from './analyze.mjs';
import {gradeHoldout,holdouts} from './holdout-cases.mjs';
import {materialize,sha,snapshot} from './grading.mjs';

const [primaryName,runName] = process.argv.slice(2);
assert.ok([primaryName,runName].every(v=>typeof v === 'string' && /^[a-z0-9][a-z0-9-]{1,70}$/.test(v)));
const opts = loadPrithaRuntimeEnv({root:resolvePrithaRoot(),pathOnly:true});
const studyDir = name=>resolvePrithaStatePathFrom(opts,'private','experiments',name);
const read = f=>JSON.parse(readFileSync(f,'utf8'));
const prior = studyDir(primaryName), dir = studyDir(runName);
const closed = read(path.join(prior,'closed.json')), protocol = read(path.join(prior,'protocol.json'));
const primary = read(path.join(prior,'results.json'));
assert.ok(!closed.stop && closed.finished === protocol.schedule.flat().length && primary.every(r=>r.usd != null));
const stats = analyze(primary.map(r=>({...r,task:r.id,success:r.passed,strict:r.strictPassed,artifact:r.verification.passed,checks:r.verification.checks,checksTotal:r.verification.total})));
const eligible = protocol.models.filter(m=>stats[m].cluster95.qualityDelta[0] > -0.03 && stats[m].cluster95.ratio?.[1] < 1);
assert.ok(eligible.length);
const order = [['normalization','B'],['normalization','A'],['whitespace','A'],['whitespace','B']];
mkdirSync(dir,{recursive:false,mode:0o700});
const verify = path.join(dir,'verification'), attempts = path.join(dir,'attempts');
mkdirSync(verify,{mode:0o700});mkdirSync(attempts,{mode:0o700});
const controls = {};
for (const [id,task] of Object.entries(holdouts)) {
  const tmp = mkdtempSync(path.join(verify,'control-'));
  try {
    materialize(opts.root,tmp,task);
    const initial = snapshot(tmp);
    const negative = await gradeHoldout(opts.root,verify,id,tmp,initial);
    materialize(opts.root,tmp,task,true);
    const positive = await gradeHoldout(opts.root,verify,id,tmp,initial);
    assert.ok(!negative.passed && positive.passed);
    controls[id] = {negative,positive};
  } finally {rmSync(tmp,{recursive:true,force:true});}
}
const rule = 'B must pass both new tasks, meet or exceed A on successes and have lower pooled spend per success. Report individual reversals. Production recovery remains a separate gate.';
const frozen = {primarySha:sha(readFileSync(path.join(prior,'protocol.json'))),eligible,order,rule,controls,tasks:holdouts,
  goal:protocol.tokenBudget,timeoutMs:protocol.timeoutMs,runnerSha:sha(readFileSync(new URL(import.meta.url))),graderSha:sha(readFileSync(new URL('./holdout-cases.mjs',import.meta.url)))};
writeFileSync(path.join(dir,'protocol.json'),JSON.stringify(frozen,null,2)+'\n',{flag:'wx',mode:0o600});
function save(f,value) {const tmp=f+'.'+randomUUID();writeFileSync(tmp,JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});renameSync(tmp,f);}
const rows = [];
const previousUsd = protocol.qualificationUsd + primary.reduce((n,r)=>n+r.usd,0);
let stop = '';
for (const model of eligible) {
  for (const [id,arm] of order) {
    if (stop) break;
    if (previousUsd + rows.reduce((n,r)=>n+(r.usd??0),0) + 2 > protocol.admissionLimitUsd) {stop='study-admission-limit';break;}
    const task = holdouts[id], runId=randomUUID(), base=mkdtempSync(path.join(attempts,'r-'));
    const work=path.join(base,'work');
    mkdirSync(work,{mode:0o700});materialize(opts.root,work,task);
    const cwd=realpathSync(work), initial=snapshot(cwd), lock='sha256:'+sha(JSON.stringify({task,initial}));
    const cell={model,id,arm,rep:1,runId};
    save(path.join(base,'cell.json'),{...cell,initial});
    const plan={spec_id:'pritha-replay-'+id,agent_slug:'pritha-replay',contract_fingerprint:lock,semantic_lock:lock,interaction_mode:'local-module',
      trials:task.trials.map((statement,i)=>({id:id+'-'+(i+1),kind:'automated',statement,covers:task.files,thenExitCode:0})),demo:task.demo};
    const conn=withSecondMessage(new MeteredConnection({cwd,codexBin:process.env.PRITHA_CODEX_BIN||process.env.CODEX_APP_RUNTIME_CLI_PATH||'codex'}),arm);
    conn.expectedModel=model;
    const executor=new CodexAppServerBuildExecutor({connection:conn,model,effort:protocol.effort});
    const receiptFile=path.join(base,'receipt.json'),start=Date.now();
    const input={runId,iteration:1,remainingIterations:0,worktree:cwd,root:opts.root,stateRoot:opts.stateRoot,goalRequired:true,
      tokenBudget:protocol.tokenBudget,timeoutMs:protocol.timeoutMs,goalObjective:task.goal,plan,protectedPaths:['REPLAY.md'],failures:[],
      guidance:'Edit only the listed product files in this isolated historical Pritha slice. Keep any local check transient. Use only its local public code. The host grades the result separately. Product files: '+task.files.join(', '),
      onCheckpoint:receipt=>save(receiptFile,receipt)};
    console.log('Start holdout',model,id,arm);
    try {
      let receipt, failure=null, audit=null;
      try {receipt=await executor.execute(input);} catch(error) {
        failure=error.code||'host-error';receipt=error.details?.executorResult||(existsSync(receiptFile)?read(receiptFile):{});
        if(receipt.thread_id && (receipt.usage_status==='unknown'||receipt.thread_cleanup==='pending')) {
          try{receipt=await executor.recover(input,receipt);}catch{ /* Keep the uncertain charge visible. */ }
        }
      }
      const u=conn.usageByTurn.get(receipt.turn_id),verification=await gradeHoldout(opts.root,verify,id,cwd,initial);
      if(u && receipt.thread_cleanup==='archived') {
        try{audit=await auditArchive(conn,receipt,cwd,u);}catch{stop='unreconciled-archive';}
      }
      const bound=audit && audit.nativeTurns===conn.turns.size && conn.turns.has(receipt.turn_id) && conn.usageByTurn.size===1;
      if(!bound || receipt.usage_status!=='measured' || receipt.error_code || conn.rerouted || conn.maxRequestInput>272_000 ||
        conn.promptMeasurement.sizes?.trimmed!==(arm==='B') || receipt.tokens_used>protocol.tokenBudget || !verification.protectedIntact) stop||='unreconciled-attempt';
      const [inputRate,cacheRate,outputRate]=protocol.rates[protocol.models.indexOf(model)];
      const usd=bound && !conn.rerouted ? ((u.inputTokens-u.cachedInputTokens)*inputRate+u.cachedInputTokens*cacheRate+u.outputTokens*outputRate)/1e6 : null;
      const passed=!stop && !failure && receipt.status==='completed' && verification.passed;
      rows.push({...cell,passed,strictPassed:passed && conn.turns.size===1,usd,usage:u??null,verification,audit,failure,stop,
        status:receipt.status,elapsedMs:Date.now()-start,nativeTurns:conn.turns.size,settings:conn.settings,prompt:conn.promptMeasurement.sizes,
        goalTokens:receipt.tokens_used??null,maxRequestInput:conn.maxRequestInput});
      save(path.join(dir,'results.json'),rows);
      console.log('Finish holdout',model,id,arm,passed,usd,stop);
    } finally {executor.close();}
  }
}
save(path.join(dir,'closed.json'),{finished:rows.length,stop});
