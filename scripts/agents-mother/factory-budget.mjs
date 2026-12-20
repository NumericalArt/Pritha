import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {atomicWriteFile,withFileLock} from '../lib/atomic-file.mjs';
import {privateStateFile} from '../lib/private-state-path.mjs';
import {voiceFactoryPaths,factoryRead,readFactoryConversation} from './voice-factory-state.mjs';
import {resolvePrithaRoot,resolvePrithaStateRoot} from '../lib/paths.mjs';

// Stability profile: shared by preparation, implementation and subsequent work
// in the same factory conversation. Explicit, accepted smaller build limits
// remain binding; these defaults never rewrite an accepted document.
export const FACTORY_STABILITY_BUDGET=Object.freeze({maxTokens:10_000_000,maxActiveMs:7_200_000,buildIterations:24,buildElapsedMs:7_200_000});
const count=value=>Number.isSafeInteger(value) && value>=0;
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const messages={
  factory_token_budget_exhausted:'The shared factory token allowance is exhausted. Review the preparation and build budget to continue.',
  factory_time_budget_exhausted:'The shared factory active-time allowance is exhausted.',
  factory_budget_input_headroom:'The remaining factory allowance is smaller than the estimated next preparation request. Review the shared token limit to continue.',
  factory_budget_limit_invalid:'Choose a positive whole token limit and a valid request identifier.',
  factory_budget_limit_changed:'The factory limit changed. Refresh its budget before submitting a new amount.',
  factory_budget_turn_active:'Wait for the active factory operation to finish or stop it before setting a new limit.',
  factory_budget_read_only:'Open the original editable factory chat to change its shared token limit.',
  factory_budget_below_charges:'The shared token limit must cover measured usage and outstanding reservations.',
  factory_budget_receipt_conflict:'The budget request conflicts with an existing receipt.',
};
export class FactoryBudgetError extends Error {
  constructor(code){super(messages[code] || 'The factory could not verify the shared budget for this operation.');this.code=code;this.status=this.statusCode=code==='factory_budget_limit_invalid'?400:409;}
}
const fail=code=>new FactoryBudgetError(code);
const elapsed=(start,end)=>Math.max(0,Date.parse(end)-Date.parse(start)) || 0;
const validThreadProof=p=>p && count(p.goalTokens) && count(p.cachedInputTokens) && count(p.totalTokens)
  && p.totalTokens-p.cachedInputTokens===p.goalTokens && /^[a-f0-9]{64}$/.test(p.archiveSha256);
function context(options){
  const p=voiceFactoryPaths({...options,agentParent:options.agentParent ?? options.parent});
  if(options.initialMaxTokens!==undefined && (!count(options.initialMaxTokens) || options.initialMaxTokens<1))throw fail('factory_budget_limit_invalid');
  if(options.target && options.target!==p.target || !/^chat_[A-Za-z0-9_-]{1,160}$/.test(options.chatId || '')
    || !['codex','claude','neuraldeep','openrouter','local'].includes(options.connectorId))throw fail('factory_budget_identity');
  return {...p,initialLimits:{...FACTORY_STABILITY_BUDGET,maxTokens:options.initialMaxTokens ?? FACTORY_STABILITY_BUDGET.maxTokens},
    identity:{chatId:options.chatId,connectorId:options.connectorId,slug:p.slug,target:p.target,stateRoot:p.stateRoot},file:path.join(p.directory,'workflow-budget.json')};
}
function read(p){
  if(!fs.existsSync(p.file))return null;
  const value=JSON.parse(factoryRead(p.file,p.directory,8_000_000));
  if(value.version!==1 || digest(value.identity)!==digest(p.identity) || !count(value.limits?.maxTokens) || value.limits.maxTokens<1
    || !count(value.limits?.maxActiveMs) || value.limits.maxActiveMs<1 || !value.attempts || Array.isArray(value.attempts))throw fail('factory_budget_identity');
  for(const row of Object.values(value.attempts))if(!['preparation','build'].includes(row.phase) || !count(row.observedTokens) || !count(row.chargedTokens)
    || row.chargedTokens<row.observedTokens || !count(row.activeMs)
    || row.verifiedThreadUsage && (row.phase!=='build' || row.source!=='native-counter' || !validThreadProof(row.verifiedThreadUsage)))throw fail('factory_budget_receipt_invalid');
  if(value.handoffs!==undefined && (!Array.isArray(value.handoffs) || value.handoffs.some(row=>!row?.from?.chatId || !row?.to?.chatId || !Array.isArray(row.turns))))throw fail('factory_budget_receipt_invalid');
  return value;
}
function view(value,initialLimits=FACTORY_STABILITY_BUDGET){
  const rows=Object.values(value?.attempts || {}).map(row=>row.verifiedThreadUsage?{...row,
    observedTokens:Math.max(row.observedTokens,row.verifiedThreadUsage.totalTokens),chargedTokens:Math.max(row.chargedTokens,row.verifiedThreadUsage.totalTokens)}:row);
  const limits=value?.limits || initialLimits;
  const sum=key=>rows.reduce((n,row)=>n+row[key],0);
  const observedTokens=sum('observedTokens'),chargedTokens=sum('chargedTokens'),activeMs=sum('activeMs');
  const since=value?.progress || {tokens:0,activeMs:0};
  const parentKey=digest(value?.handoffs?.length?value.identity.chatId+':native-parent':'native-parent');
  return {version:1,maxTokens:limits.maxTokens,maxActiveMs:limits.maxActiveMs,observedTokens,chargedTokens,
    lastPreparationRequestTokens:value?.attempts[parentKey]?.lastRequestTokens ?? null,
    remainingTokens:Math.max(0,limits.maxTokens-chargedTokens),activeMs,remainingActiveMs:Math.max(0,limits.maxActiveMs-activeMs),
    preparationTokens:rows.filter(row=>row.phase==='preparation').reduce((n,row)=>n+row.observedTokens,0),
    buildTokens:rows.filter(row=>row.phase==='build').reduce((n,row)=>n+row.observedTokens,0),
    usageKnown:rows.every(row=>row.usageKnown),uncertainAttempts:rows.filter(row=>!row.usageKnown).length,
    reservationTokens:chargedTokens-observedTokens,elapsedMs:value?elapsed(value.createdAt,value.updatedAt):0,
    progressReview:chargedTokens-since.tokens>=1_000_000 && activeMs-since.activeMs>=600_000,
    warning:chargedTokens>=limits.maxTokens*0.8 || activeMs>=limits.maxActiveMs*0.8,
    accounting:'provider requests; approval waiting excluded; uncertain charges retain their reservation'};
}
export function readFactoryBudget(options){const p=context(options);return view(read(p),p.initialLimits);}

export function factoryBuildHeadroom(budget,withParent){
  return Math.max(0,budget.remainingTokens-(withParent?budget.lastPreparationRequestTokens ?? 0:0));
}

// A CLI or Task Chat delivery resume does not carry the original factory
// worker's options. Recover the budget from the host-owned run identity.
export function factoryBudgetForRun(state,options){
  const saved=state.factory_budget;
  const target=state.source_project;
  // The host binds the factory to a child folder before the product is named.
  const targetSlug=target && path.basename(target);
  let slug=targetSlug;
  if(!saved){
    const match=/^voice-(.+)-[a-f0-9]{8}$/.exec(state.run_id);
    if(!match || (match[1]!==targetSlug && match[1]!==state.agent_slug))return undefined;
    slug=match[1];
  }
  if(!target)throw fail('factory_budget_identity');
  const root=options.root || resolvePrithaRoot();
  const scope={root,stateRoot:resolvePrithaStateRoot({...options,root}),agentParent:options.agentParent,slug,target};
  const owner=saved ?? readFactoryConversation(scope);
  if(!owner || !saved && owner.runId!==state.run_id)return undefined;
  const budget={...scope,chatId:owner.chatId,connectorId:owner.connectorId};
  if(!read(context(budget)))throw fail('factory_budget_identity');
  return budget;
}

/** Only the operator control calls this entry point. The target and connector
 * come from the saved binding. It shares the workspace lease with model work. */
export async function setBoundFactoryTokenLimit(context,binding,change){
  const workspace=binding.workspace;
  if(!workspace?.factorySlug || !workspace.factoryTarget || binding.archived || (binding.origin==='voice' && !binding.continuationEnabled))throw fail('factory_budget_read_only');
  if(!change || typeof change!=='object' || Object.keys(change).some(key=>!['requestId','maxTokens','expectedMaxTokens'].includes(key)))throw fail('factory_budget_limit_invalid');
  const budget=new FactoryBudget({...context,chatId:binding.chatId,slug:workspace.factorySlug,target:workspace.factoryTarget,initialMaxTokens:workspace.factoryInitialMaxTokens});
  const lease=context.coordinator.claim(['workspace:'+workspace.factoryTarget],'factory-limit:'+randomUUID(),{kind:'metadata',detail:{chatId:binding.chatId}});
  if(!lease)throw fail('factory_budget_turn_active');
  try{return await budget.setTokenLimit(change);}finally{lease.release();}
}

/** One host-owned ledger for both sides of a factory. A checkpoint replaces
 * one attempt's cumulative observation; retries and resumed turns never add
 * the same usage twice. No prompts, credentials or model reasoning are stored. */
export class FactoryBudget {
  constructor(options){this.p=context(options);this.options=options;}
  view(){return view(read(this.p),this.p.initialLimits);}
  async change(update){
    privateStateFile(this.p.stateRoot,this.p.file);
    const until=Date.now()+5000;
    for(;;){
      try{return withFileLock(this.p.file,()=>{
        const prior=read(this.p),now=new Date().toISOString();
        const value=prior || {version:1,identity:this.p.identity,limits:{...this.p.initialLimits},attempts:{},createdAt:now,updatedAt:now};
        const result=update(value);value.updatedAt=now;
        atomicWriteFile(this.p.file,JSON.stringify(value)+'\n');return result ?? view(value);
      });}catch(error){
        if(!String(error.message).startsWith('File is locked by another operation:') || Date.now()>=until)throw error;
        await new Promise(resolve=>setTimeout(resolve,15));
      }
    }
  }
  async ensure({coordinator}={}){
    if(!coordinator)return this.change(()=>{});
    privateStateFile(this.p.stateRoot,this.p.file);
    return withFileLock(this.p.file,()=>{
      if(!fs.existsSync(this.p.file)){
        const now=new Date().toISOString(),value={version:1,identity:this.p.identity,limits:{...this.p.initialLimits},attempts:{},createdAt:now,updatedAt:now};
        atomicWriteFile(this.p.file,JSON.stringify(value)+'\n');return view(value);
      }
      const raw=JSON.parse(factoryRead(this.p.file,this.p.directory,8_000_000));
      if(digest(raw.identity)===digest(this.p.identity))return view(read(this.p));
      const prior=raw.identity;
      if(!prior || !/^chat_[A-Za-z0-9_-]{1,160}$/.test(prior.chatId || '') || !['codex','claude','neuraldeep','openrouter','local'].includes(prior.connectorId)
        || ['slug','target','stateRoot'].some(key=>prior[key]!==this.p.identity[key]) || Object.keys(prior).length!==5)throw fail('factory_budget_identity');
      // Only an explicitly selected new factory chat may recover preparation
      // that ended before init. Accepted documents and active/unknown work are
      // never adopted. Keep every prior charge and prevent an old chat stealing
      // the attempt back after a handoff.
      const value=read({...this.p,identity:prior});
      if(this.options.initialMaxTokens!==undefined && value.limits.maxTokens!==this.options.initialMaxTokens)throw fail('factory_budget_limit_changed');
      if(value.handoffs?.some(row=>row.from.chatId===this.p.identity.chatId))throw fail('factory_attempt_moved');
      if(prior.chatId===this.p.identity.chatId || fs.existsSync(path.join(this.p.directory,'session.json')) || fs.existsSync(this.p.target)
        || Object.values(value.attempts).some(row=>row.phase!=='preparation'))throw fail('factory_attempt_recovery_required');
      const turns=coordinator.listIntents({kind:'turn',chatId:prior.chatId,limit:1000});
      if(coordinator.claims().some(row=>row.detail?.chatId===prior.chatId)
        || turns.some(row=>!['failed','interrupted','completed','cancelled','not_dispatched'].includes(row.state)))throw fail('factory_attempt_active');
      if(!turns.length || turns.some(row=>row.exitConfirmed!==true && row.state!=='not_dispatched' && !(prior.connectorId==='codex' && row.state==='completed')))
        throw fail('factory_attempt_recovery_required');
      const at=new Date().toISOString();
      value.handoffs=[...(value.handoffs || []),{from:prior,to:this.p.identity,at,reason:'confirmed-pre-init-exit',turns:turns.map(row=>row.turnId || row.id)}];
      value.identity=this.p.identity;value.updatedAt=at;
      atomicWriteFile(this.p.file,JSON.stringify(value)+'\n');return view(value);
    });
  }
  check(){const value=this.view();if(!value.remainingTokens)throw fail('factory_token_budget_exhausted');if(!value.remainingActiveMs)throw fail('factory_time_budget_exhausted');return value;}
  async observe(id,phase,data,{admission=false,preserveParentHeadroom=false}={}){
    if(typeof id!=='string' || id.length>300 || !['preparation','build'].includes(phase))throw fail('factory_budget_receipt_invalid');
    return this.change(value=>{
      const key=digest(id),previous=value.attempts[key];
      if(!count(data.observedTokens) || !count(data.chargedTokens) || data.chargedTokens<data.observedTokens || !count(data.activeMs))throw fail('factory_budget_receipt_invalid');
      // The factory checkpoint precedes the delivery receipt. A recovered native
      // build may therefore have an older elapsed-time observation for the same charge.
      const replay = phase === 'build' && previous?.source === 'native-counter' && data.source === 'native-counter'
        && data.usageKnown === true && (!previous.usageKnown || previous.observedTokens === data.observedTokens);
      const activeMs = replay ? Math.max(previous.activeMs, data.activeMs) : data.activeMs;
      if(previous && (previous.phase!==phase || data.observedTokens<previous.observedTokens || activeMs<previous.activeMs))throw fail('factory_budget_receipt_conflict');
      value.attempts[key]={phase,observedTokens:data.observedTokens,chargedTokens:data.chargedTokens,activeMs,usageKnown:data.usageKnown===true,
        ...(previous?.verifiedThreadUsage?{verifiedThreadUsage:previous.verifiedThreadUsage}:{}),
        source:data.source==='native-counter'?'native-counter':data.source==='legacy-observation'?'legacy-observation':'request-receipts'};
      const next=view(value);
      if(admission){
        const keep=preserveParentHeadroom?next.lastPreparationRequestTokens ?? 0:0;
        if(next.chargedTokens>next.maxTokens-keep)throw fail('factory_token_budget_exhausted');
        if(next.activeMs>=next.maxActiveMs)throw fail('factory_time_budget_exhausted');
      }
    });
  }
  // Host reconciliation of legacy Goal receipts. Keep the original reading
  // and archive digest. A later inclusive counter can never double-charge it.
  async reconcileBuildUsage(id,proof){
    if(typeof id!=='string' || !id.startsWith('codex-build:') || id.length>300 || !validThreadProof(proof))throw fail('factory_budget_receipt_invalid');
    const {goalTokens,cachedInputTokens,totalTokens,archiveSha256}=proof;
    return this.change(value=>{
      const row=value.attempts[digest(id)],verified={goalTokens,cachedInputTokens,totalTokens,archiveSha256};
      if(!row || row.phase!=='build' || row.source!=='native-counter' || !row.usageKnown
        || row.verifiedThreadUsage && digest(row.verifiedThreadUsage)!==digest(verified)
        || !row.verifiedThreadUsage && (row.observedTokens!==goalTokens || row.chargedTokens!==goalTokens))throw fail('factory_budget_receipt_conflict');
      row.verifiedThreadUsage=verified;
    });
  }
  async checkpoint(id,phase,snapshot){
    if(!Array.isArray(snapshot.requests))throw fail('factory_budget_receipt_invalid');
    let observedTokens=0,chargedTokens=0,activeMs=0,usageKnown=true,admission=false;
    for(const row of snapshot.requests){
      const measured=row.status==='measured' && count(row.usage?.totalTokens);
      if(measured)observedTokens+=row.usage.totalTokens;
      const charge=measured?row.usage.totalTokens:row.reservedTokens;
      if(!count(charge))throw fail('factory_budget_receipt_invalid');
      chargedTokens+=charge;usageKnown &&=measured;admission ||=row.status==='reserved';
      activeMs+=elapsed(row.createdAt,row.finishedAt || new Date().toISOString());
    }
    return this.observe(id,phase,{observedTokens,chargedTokens,activeMs,usageKnown},{admission});
  }
  async native(id,phase,total,activeDeltaMs=0,lastRequestTokens){
    if(!['preparation','build'].includes(phase) || typeof id!=='string' || id.length>300 || total!==undefined && !count(total) || !count(activeDeltaMs)
      || lastRequestTokens!==undefined && (!count(lastRequestTokens) || !count(total) || lastRequestTokens>total))throw fail('factory_budget_receipt_invalid');
    return this.change(value=>{const key=digest(value.handoffs?.length?this.p.identity.chatId+':'+id:id),prior=value.attempts[key];
      if(prior && prior.phase!==phase)throw fail('factory_budget_receipt_conflict');
      if(total!==undefined && total<(prior?.observedTokens || 0)){
        // Codex can deliver the previous turn's notification after the next
        // turn. Its cumulative counter and last request size are already stale.
        if(id!=='native-parent' || phase!=='preparation' || this.p.identity.connectorId!=='codex')throw fail('factory_budget_receipt_conflict');
        prior.activeMs+=activeDeltaMs;
        return;
      }
      const tokens=total ?? prior?.observedTokens ?? 0;
      value.attempts[key]={...prior,phase,observedTokens:tokens,chargedTokens:tokens,activeMs:(prior?.activeMs || 0)+activeDeltaMs,
        ...(lastRequestTokens?{lastRequestTokens}:{}),
        usageKnown:total!==undefined || prior?.usageKnown===true,source:'native-counter'};
    });
  }
  async setTokenLimit({requestId,expectedMaxTokens,maxTokens}){
    if(!/^[A-Za-z0-9_-]{8,128}$/.test(requestId || '') || !count(maxTokens) || maxTokens<1 || !count(expectedMaxTokens) || expectedMaxTokens<1)throw fail('factory_budget_limit_invalid');
    return this.change(value=>{
      const key=digest(requestId),change={expectedMaxTokens,maxTokens};value.extensions ||= {};
      if(value.extensions[key]){
        if(digest(value.extensions[key])!==digest(change))throw fail('factory_budget_receipt_conflict');
        return;
      }
      if(value.limits.maxTokens!==expectedMaxTokens)throw fail('factory_budget_limit_changed');
      if(maxTokens<view(value).chargedTokens)throw fail('factory_budget_below_charges');
      value.limits.maxTokens=maxTokens;
      value.extensions[key]=change;
    });
  }
  async extend(operationId,{tokens=0,activeMs=0}){
    if(!/^[A-Za-z0-9_-]{8,128}$/.test(operationId || '') || !count(tokens) || tokens>10_000_000 || !count(activeMs) || activeMs>86_400_000)throw fail('factory_budget_receipt_invalid');
    return this.change(value=>{
      const key=digest(operationId),addition={tokens,activeMs};value.extensions ||= {};
      if(value.extensions[key]){if(digest(value.extensions[key])!==digest(addition))throw fail('factory_budget_receipt_conflict');return;}
      if(!Number.isSafeInteger(value.limits.maxTokens+tokens) || !Number.isSafeInteger(value.limits.maxActiveMs+activeMs))throw fail('factory_budget_receipt_invalid');
      value.limits.maxTokens+=tokens;value.limits.maxActiveMs+=activeMs;value.extensions[key]=addition;
    });
  }
  async progress(evidence){
    if(typeof evidence!=='string' || evidence.length>1000)throw fail('factory_budget_receipt_invalid');
    return this.change(value=>{const key=digest(evidence);if(value.progress?.key===key)return;const current=view(value);value.progress={key,tokens:current.chargedTokens,activeMs:current.activeMs};});
  }
}
