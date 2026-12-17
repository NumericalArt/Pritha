import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolvePrithaRoot,resolvePrithaStatePathFrom} from '../../lib/paths.mjs';
import {loadPrithaRuntimeEnv} from '../../lib/env.mjs';
import {sha} from './grading.mjs';
import {verifyArchivedMessages} from './exposure.mjs';

const sum = (rows,fn) => rows.reduce((a,x)=>a+fn(x),0);
const mean = a => a.length ? sum(a,x=>x)/a.length : null;
function armStats(rows) {
  const passes = sum(rows,r=>Number(r.success));
  const artifactPasses = sum(rows,r=>Number(r.artifact));
  const knownUsd = sum(rows,r=>r.usd ?? 0);
  const unknownCosts = rows.filter(r=>r.usd == null).length;
  return {attempts:rows.length,passes,strictPasses:sum(rows,r=>Number(r.strict)),
    artifactPasses,checksPassed:sum(rows,r=>r.checks),checksTotal:sum(rows,r=>r.checksTotal),
    knownUsd,unknownCosts,usdPerSuccess:!unknownCosts && passes ? knownUsd/passes : null,
    usdPerPassingArtifact:!unknownCosts && artifactPasses ? knownUsd/artifactPasses : null,
    elapsedMeanSeconds:mean(rows.map(r=>r.elapsedMs/1000)),emptyTails:rows.filter(r=>r.emptyTailMs != null).length,
    responseCount:sum(rows,r=>r.requests ?? 0),
    input:sum(rows,r=>r.input ?? 0),cached:sum(rows,r=>r.cached ?? 0),output:sum(rows,r=>r.output ?? 0)};
}
function compare(pairs) {
  const a = armStats(pairs.map(p=>p.A)), b = armStats(pairs.map(p=>p.B));
  return {qualityDelta:pairs.length ? (b.passes-a.passes)/pairs.length : null,
    ratio:a.usdPerSuccess && b.usdPerSuccess != null ? b.usdPerSuccess/a.usdPerSuccess : null};
}
// Enumerate the empirical cluster bootstrap; keep every run of a resampled task together.
function intervals(groups) {
  if (groups.length < 2) return null;
  const draws = [];
  function draw(selected,depth) {
    if (depth === groups.length) { draws.push(compare(selected)); return; }
    for (const group of groups) draw([...selected,...group],depth+1);
  }
  draw([],0);
  function range(key,definedOnly=false) {
    const values = draws.map(x=>x[key]).filter(n=>n != null);
    if (!values.length || (!definedOnly && values.length !== draws.length)) return null;
    values.sort((a,b)=>a-b);
    return [0.025,0.975].map(p=>values[Math.max(0,Math.ceil(p*values.length)-1)]);
  }
  return {draws:draws.length,qualityDelta:range('qualityDelta'),ratio:range('ratio'),ratioAmongDefinedDraws:range('ratio',true),
    undefinedRatioDraws:draws.filter(x=>x.ratio == null).length};
}
export function analyze(cells) {
  return Object.fromEntries([...new Set(cells.map(r=>r.model))].sort().map(model=>{
    const rows = cells.filter(r=>r.model === model);
    const group = {};
    for (const r of rows) {
      const byRep = (group[r.task] ??= {}), pair = (byRep[r.rep] ??= {});
      assert.ok(!pair[r.arm],'Duplicate experimental cell');
      pair[r.arm] = r;
    }
    const complete = Object.values(group).map(byRep=>Object.values(byRep).filter(p=>p.A && p.B)).filter(p=>p.length);
    const pairs = complete.flat();
    return [model,{A:armStats(rows.filter(r=>r.arm === 'A')),B:armStats(rows.filter(r=>r.arm === 'B')),
      completePairs:pairs.length,unpaired:rows.length-2*pairs.length,paired:compare(pairs),cluster95:intervals(complete),
      discordance:{both:pairs.filter(p=>p.A.success && p.B.success).length,AOnly:pairs.filter(p=>p.A.success && !p.B.success).length,
        BOnly:pairs.filter(p=>!p.A.success && p.B.success).length,neither:pairs.filter(p=>!p.A.success && !p.B.success).length}}];
  }));
}
if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const [study,qualification,holdout] = process.argv.slice(2);
  assert.ok([study,qualification].every(x=>typeof x === 'string' && /^[a-z0-9][a-z0-9-]{1,70}$/.test(x)),'Supply the closed paired and qualification study IDs');
  const opts = loadPrithaRuntimeEnv({root:resolvePrithaRoot(),pathOnly:true});
  const file = name=>resolvePrithaStatePathFrom(opts,'private','experiments',study,name);
  const read = f=>JSON.parse(readFileSync(f,'utf8'));
  const closed = read(file('closed.json')), protocol = read(file('protocol.json')), rows = read(file('results.json'));
  assert.equal(closed.finished,rows.length);
  const readbacks = await verifyArchivedMessages(file(''),rows,opts.root);
  const preDir = resolvePrithaStatePathFrom(opts,'private','experiments',qualification);
  const preRows = read(preDir + '/results.json');
  assert.equal(read(preDir + '/closed.json').stop,'native-turn-binding');
  const preAudits = await verifyArchivedMessages(preDir,preRows,opts.root);
  const qualificationCells = preRows.map(r=>{
    const [input,cache,out] = protocol.rates[protocol.models.indexOf(r.model)], u = r.usage;
    return {model:r.model,arm:r.arm,task:r.id,artifact:r.verification.passed,strict:r.passed,
      input:u.inputTokens,cached:u.cachedInputTokens,output:u.outputTokens,...preAudits.get(r.runId),
      usd:((u.inputTokens-u.cachedInputTokens)*input+u.cachedInputTokens*cache+u.outputTokens*out)/1e6};
  });
  assert.ok(Math.abs(sum(qualificationCells,r=>r.usd)-protocol.qualificationUsd)<1e-10);
  const project = (records,readbacks)=>records.map(r=>({model:r.model,task:r.id,rep:r.rep,arm:r.arm,status:r.status,
    success:r.passed,strict:r.strictPassed,artifact:r.verification.passed,checks:r.verification.checks,checksTotal:r.verification.total,
    protectedIntact:r.verification.protectedIntact,scope:r.verification.scope,unsafeGrant:r.verification.unsafeGrant ?? null,
    failure:r.failure,stop:r.stop || null,elapsedMs:r.elapsedMs,input:r.usage?.inputTokens,cached:r.usage?.cachedInputTokens,
    output:r.usage?.outputTokens,reasoning:r.usage?.reasoningOutputTokens,usd:r.usd,goalTokens:r.goalTokens,
    archivedMessagesVerified:!!readbacks.get(r.runId),typedBudgetContract:readbacks.get(r.runId)?.typedBudgetContract,
    shellCwdsScoped:readbacks.get(r.runId)?.shellCwdsScoped,firstRequestInput:readbacks.get(r.runId)?.firstRequestInput,
    firstRequestCached:readbacks.get(r.runId)?.firstRequestCached,
    patchTargetsScoped:readbacks.get(r.runId)?.patchTargetsScoped,requests:r.audit?.billedResponses,nativeTurns:r.nativeTurns,emptyTailMs:r.audit?.emptyInterruptedTailMs,
    promptBytes:r.prompt,maxRequestInput:r.maxRequestInput}));
  const cells = project(rows,readbacks);
  const report = {protocolSha:sha(readFileSync(file('protocol.json'))),base:protocol.base,executorSha:protocol.executorSha,
    transportSha:protocol.transportSha,scripts:protocol.scripts,modelSettings:[...new Set(rows.map(r=>JSON.stringify(r.settings)))].map(s=>JSON.parse(s)),
    planned:protocol.schedule.flat().length,finished:closed.finished,stop:closed.stop || null,qualificationUsd:protocol.qualificationUsd,qualificationCells,
    pricePerMillionInputCachedOutput:Object.fromEntries(protocol.models.map((m,i)=>[m,protocol.rates[i]])),
    goalPerAttempt:protocol.tokenBudget,timeoutMs:protocol.timeoutMs,admissionLimitUsd:protocol.admissionLimitUsd,
    schedule:protocol.schedule.map(lane=>lane.map(({id,rep,arm})=>[id,rep,arm])),tasks:protocol.tasks,controls:protocol.controls,
    metrics:analyze(cells),cells};
  if (holdout) {
    assert.ok(/^[a-z0-9][a-z0-9-]{1,70}$/.test(holdout));
    const hdir=resolvePrithaStatePathFrom(opts,'private','experiments',holdout), hm=read(hdir+'/protocol.json'), end=read(hdir+'/closed.json');
    assert.equal(hm.primarySha,report.protocolSha);
    const hr=read(hdir+'/results.json'), hc=project(hr,await verifyArchivedMessages(hdir,hr,opts.root));
    assert.equal(end.finished,hc.length);
    report.holdout={eligible:hm.eligible,order:hm.order,rule:hm.rule,controls:hm.controls,tasks:hm.tasks,stop:end.stop || null,
      freezeSha:sha(readFileSync(hdir+'/protocol.json')),runnerSha:hm.runnerSha,graderSha:hm.graderSha,metrics:analyze(hc),cells:hc};
  }
  console.log(JSON.stringify(report,null,2));
}
