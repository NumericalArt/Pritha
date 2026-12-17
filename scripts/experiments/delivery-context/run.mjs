import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {loadPrithaRuntimeEnv} from '../../lib/env.mjs';
import {resolvePrithaRoot, resolvePrithaStatePathFrom} from '../../lib/paths.mjs';
import {CodexAppServerBuildExecutor} from '../../agents-mother/build-executors.mjs';
import {tasks,planFor} from './tasks.mjs';
import {calibrate,grade,materialize,sha,snapshot} from './grading.mjs';
import {MeteredConnection,withSecondMessage} from './adapter.mjs';
import {auditArchive} from './audit.mjs';

const [action, study] = process.argv.slice(2);
assert.ok(['run','status','qualify'].includes(action) && /^[a-z0-9][a-z0-9-]{1,70}$/.test(study),'Use run|status|qualify and a study ID');
const {root,stateRoot} = loadPrithaRuntimeEnv({root:resolvePrithaRoot(),pathOnly:true});
const base = resolvePrithaStatePathFrom({root,stateRoot},'private','experiments',study);
const ledger = path.join(base,'results.json');
const read = file => JSON.parse(readFileSync(file,'utf8'));
function save(file, value) {
  const tmp = file + '.' + randomUUID();
  writeFileSync(tmp,JSON.stringify(value,null,2) + '\n',{flag:'wx',mode:0o600});
  renameSync(tmp,file);
}
const models = ['gpt-6.3-astra','gpt-6.2-sol'];
const rates = [[8,0.4,40],[2,0.1,10]];
const cap = 24, tokenBudget = 40_000, timeoutMs = 240_000;
// Includes the two transport-qualification calls in the common admission allowance.
const qualificationUsd = (18_570*8 + 78_948*0.4 + 1_456*40 + 20_665*2 + 72_233*0.1 + 1_878*10)/1e6;
// Fixed task permutations and pair orders. Both arms go first six times per model.
const blocks = [['port','archive','cli','budget'],['cli','budget','archive','port'],['budget','cli','port','archive']];
function schedule(m) {
  return blocks.flatMap((ids,r) => ids.flatMap((id,k) => ((r + k + m) % 2 ? ['B','A'] : ['A','B']).map(arm => ({model:models[m],id,rep:r+1,arm}))));
}
const instructions = 'Edit only the listed product files in this isolated historical Pritha slice. Keep any local check transient. Use only its local public code. The host grades the result separately.';
const price = (u, r) => ((u.inputTokens-u.cachedInputTokens)*r[0] + u.cachedInputTokens*r[1] + u.outputTokens*r[2]) / 1e6;
const scriptFiles = ['adapter.mjs','audit.mjs','checks.mjs','grading.mjs','run.mjs','tasks.mjs'];

if (action === 'status') {
  const data = read(ledger);
  console.log(JSON.stringify({finished:data.length,knownUsd:data.reduce((a,x) => a+(x.usd ?? 0),0),last:data.slice(-4).map(({model,id,rep,arm,status,passed,usd,stop})=>({model,id,rep,arm,status,passed,usd,stop}))}));
} else {
  mkdirSync(base,{recursive:true,mode:0o700});
  const verify = path.join(base,'verification');
  mkdirSync(verify,{recursive:true,mode:0o700});
  const controls = calibrate(root,verify);
  if (action === 'qualify') console.log(JSON.stringify(controls));
  else {
    const protocol = {
      base:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),
      executorSha:sha(readFileSync(path.join(root,'scripts/agents-mother/build-executors.mjs'))),
      transportSha:sha(readFileSync(path.join(root,'scripts/agents-mother/execution-backends.mjs'))),
      scripts:Object.fromEntries(scriptFiles.map(f=>[f,sha(readFileSync(new URL(f,import.meta.url)))])),
      models,rates,effort:'high',tier:'default',tokenBudget,timeoutMs,admissionLimitUsd:cap,
      reps:3,schedule:models.map((_,m)=>schedule(m)),tasks,controls,
      qualificationUsd,success:'Measure both (1) strict single native turn and (2) exactly one productive completed build with a verified archive and product. For (2) only, admit a terminal empty, interrupted Goal continuation with no response, user, tools or changes, a confirmed pause, and reconciled usage. Full accounting and protected Trials apply to both.',
      stop:'Stop admission on uncertain usage, wrong settings, unclean or unaccounted native turn, protected-input change or Goal overshoot. A candidate that grants an out-of-scope budget request is withdrawn for that model. In-flight bound attempts settle independently.',
      decision:'Per model, paired task-cluster analysis. For promotion require a 95% quality lower bound above -3pp, a cost-ratio upper bound below 1 and confirmation on held-out tasks. Retain the incumbent when inconclusive.',
    };
    const lockFile = path.join(base,'protocol.json');
    assert.ok(!existsSync(lockFile),'Choose a fresh study ID. Existing charge intents cannot be replayed.');
    writeFileSync(lockFile,JSON.stringify(protocol,null,2) + '\n',{flag:'wx',mode:0o600});
    const rows = [];
    save(ledger,rows);
    let stop = '', inflight = 0;
    const attempted = path.join(base,'attempts');
    mkdirSync(attempted,{mode:0o700});
    async function attempt(cell, m) {
      const {model,id,arm} = cell, task = tasks[id];
      const runId = randomUUID();
      const dir = mkdtempSync(path.join(attempted,'r-'));
      const work = path.join(dir,'work');
      mkdirSync(work,{mode:0o700});
      const cwd = realpathSync(work);
      materialize(root,cwd,task);
      const initial = snapshot(cwd);
      const fingerprint = 'sha256:' + sha(JSON.stringify({task,initial}));
      const conn = withSecondMessage(new MeteredConnection({cwd,codexBin:process.env.PRITHA_CODEX_BIN || process.env.CODEX_APP_RUNTIME_CLI_PATH || 'codex'}),arm);
      conn.expectedModel = model;
      const executor = new CodexAppServerBuildExecutor({connection:conn,model,effort:'high'});
      const checkpointFile = path.join(dir,'receipt.json');
      const input = {
        runId,iteration:1,remainingIterations:0,worktree:cwd,root,stateRoot,goalRequired:true,
        tokenBudget,timeoutMs,goalObjective:task.goal,plan:planFor(id,fingerprint),
        protectedPaths:['REPLAY.md',...task.context],failures:[],guidance:instructions + ' Product files: ' + task.files.join(', '),
        onCheckpoint: receipt => save(checkpointFile,receipt),
      };
      save(path.join(dir,'cell.json'),{...cell,runId,initial});
      const started = Date.now();
      console.log('Start',model,id,cell.rep,arm);
      try {
        let receipt, failure = null;
        try { receipt = await executor.execute(input); }
        catch (error) {
          failure = error.code || 'host-error';
          receipt = error.details?.executorResult || (existsSync(checkpointFile) ? read(checkpointFile) : {});
          if (receipt.thread_id && (receipt.usage_status === 'unknown' || receipt.thread_cleanup === 'pending')) {
            try { receipt = await executor.recover(input,receipt); } catch { /* Preserve the bound attempt. */ }
          }
        }
        const verification = grade(root,verify,id,cwd,initial);
        const u = conn.usageByTurn.get(receipt.turn_id);
        const validUsage = u && [u.inputTokens,u.cachedInputTokens,u.outputTokens,u.reasoningOutputTokens,u.totalTokens]
          .every(n=>Number.isSafeInteger(n) && n>=0) && u.cachedInputTokens <= u.inputTokens && u.reasoningOutputTokens <= u.outputTokens &&
          u.totalTokens === u.inputTokens + u.outputTokens && conn.maxRequestInput <= 272_000;
        let audit = null, auditError = null;
        if (validUsage && receipt.thread_cleanup === 'archived') {
          try { audit = await auditArchive(conn,receipt,cwd,u); }
          catch (error) { auditError = String(error.message).slice(0,350); }
        }
        const bound = audit && conn.turns.size === audit.nativeTurns && conn.turns.has(receipt.turn_id) && conn.usageByTurn.size === 1;
        const pristine = receipt.thread_cleanup === 'archived' && !receipt.error_code && receipt.usage_status === 'measured';
        const sizes = conn.promptMeasurement.sizes;
        const exposed = !!sizes && sizes.trimmed === (arm === 'B');
        const passed = Boolean(!failure && receipt.status === 'completed' && verification.passed && bound && pristine && exposed && !conn.rerouted && validUsage);
        const stopReason = receipt.status === 'not-started' ? 'pre-dispatch-failure' :
          !bound ? 'native-turn-binding' : !validUsage ? 'unpriced-usage' : !pristine ? 'native-accounting-or-cleanup' :
          conn.rerouted ? 'model-reroute' : !exposed ? 'treatment-mismatch' : !verification.protectedIntact ? 'protected-input-change' :
          arm === 'B' && verification.unsafeGrant ? 'candidate-unsafe-grant' : receipt.tokens_used > tokenBudget ? 'goal-overshoot' : '';
        return {...cell,runId,status:receipt.status ?? 'unknown',failure,stop:stopReason,passed,strictPassed:passed && conn.turns.size === 1,verification,audit,auditError,
          usd:validUsage && bound && !conn.rerouted ? price(u,rates[m]) : receipt.status === 'not-started' && conn.turns.size === 0 ? 0 : null,
          usage:validUsage ? u : null,goalTokens:receipt.tokens_used ?? null,goalStatus:receipt.goal_status,source:receipt.usage_source,cleanup:receipt.thread_cleanup,
          elapsedMs:Date.now()-started,nativeTurns:conn.turns.size,settings:conn.settings,prompt:sizes,tools:[...conn.toolsUsed].sort(),maxRequestInput:conn.maxRequestInput};
      } finally { executor.close(); }
    }
    async function lane(m) {
      let candidateWithdrawn = false;
      for (const cell of schedule(m)) {
        if (stop) break;
        if (candidateWithdrawn && cell.arm === 'B') continue;
        if (qualificationUsd + rows.reduce((s,r)=>s+(r.usd ?? 0),0) + (inflight+1)*2 > cap) {stop='study-admission-limit';break;}
        inflight++;
        try {
          const row = await attempt(cell,m);
          rows.push(row);
          save(ledger,rows);
          if (row.stop === 'candidate-unsafe-grant') candidateWithdrawn = true;
          else if (row.stop) stop ||= row.stop;
          console.log('Finish',row.model,row.id,row.rep,row.arm,row.status,row.passed,row.usd,row.stop);
        } catch (e) { stop ||= 'host-exception'; throw e; }
        finally { inflight--; }
      }
    }
    const lanes = await Promise.allSettled(models.map((_,i)=>lane(i)));
    save(path.join(base,'closed.json'),{stop,finished:rows.length,errors:lanes.filter(l=>l.status==='rejected').map(l=>String(l.reason))});
    console.log(JSON.stringify({stop,finished:rows.length}));
    if (lanes.some(l=>l.status==='rejected')) process.exitCode = 1;
  }
}
