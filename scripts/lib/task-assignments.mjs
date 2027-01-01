import {createHash,randomUUID} from 'node:crypto';
import {ProviderConfigurationError, isTaskChatTransport, supportsVoiceQuestionSandbox, voiceTaskTransports} from './provider-profile.mjs';
import {TEXT_FUNCTIONS, assistantTextRoute, isTextFunction} from './assistant-text-routes.mjs';

export const CONSENT_MODES = Object.freeze(['ask', 'remember', 'automatic', 'deny']);
export const SUMMARY_TRANSPORT = 'chat-completions';
const modelId = /^[A-Za-z0-9][A-Za-z0-9._:/+\-]{0,191}$/;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fingerprint = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const bounded = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
const fields = (obj, allowed) => !!obj && typeof obj === 'object' && !Array.isArray(obj) && Object.keys(obj).every(k => allowed.includes(k));
const fail = (code, message) => { throw new ProviderConfigurationError(code, message); };
const revision = doc => doc.providerSettingsRevision ?? 0;
const reviewAgain = () => fail('context_review_conflict', 'The assignment or consent changed. Review the current destination and limits.');
function compareRevision(doc, expected) {
  if (!bounded(expected, 0, Number.MAX_SAFE_INTEGER) || revision(doc) !== expected) reviewAgain();
}

export function taskAssignment(value) {
  if (value == null) return null;
  if (!fields(value, ['connectorId','transport','modelId']) || !isTaskChatTransport(value.connectorId,value.transport)
      || typeof value.modelId !== 'string' || !modelId.test(value.modelId))
    fail('task_assignment_invalid','Choose an available Task Chat connection, transport and model.');
  return {connectorId:value.connectorId, transport:value.transport, modelId:value.modelId};
}

export function voiceDelegateAssignment(value) {
  if (value == null) return null;
  if (!fields(value, ['connectorId','transport','modelId','questionSandbox']) || !voiceTaskTransports(value.connectorId).includes(value.transport)
      || typeof value.modelId !== 'string' || !modelId.test(value.modelId))
    fail('voice_assignment_invalid', 'Choose a supported Voice Control task provider, transport and model.');
  const route = {connectorId:value.connectorId, transport:value.transport, modelId:value.modelId};
  if (!Object.hasOwn(value, 'questionSandbox')) return route;
  if (value.questionSandbox !== 'read-only' || !supportsVoiceQuestionSandbox(route.connectorId, route.transport))
    fail('voice_assignment_invalid', 'Read-only questions require the native Codex CLI transport.');
  return {...route, questionSandbox:'read-only'};
}

export function summaryAssignment(value) {
  if (value == null) return null;
  if (!fields(value, ['connectorId','transport','modelId','maxInputBytes','maxOutputTokens'])
      || value.connectorId !== 'neuraldeep' || value.transport !== SUMMARY_TRANSPORT
      || typeof value.modelId !== 'string' || !modelId.test(value.modelId)
      || !bounded(value.maxInputBytes, 128, 32768) || !bounded(value.maxOutputTokens, 1, 16384))
    fail('summary_assignment_invalid','Choose a verified text model, an input limit of 128–32768 bytes and an output limit of 1–16384 tokens.');
  return {connectorId:value.connectorId, transport:value.transport, modelId:value.modelId,
    maxInputBytes:value.maxInputBytes, maxOutputTokens:value.maxOutputTokens};
}

// The project and logical chat come from verified host bindings. Clients never supply these keys.
function scopeKeys(scope) {
  if (!fingerprint(scope?.actor)) fail('context_identity_unknown','The operator identity could not be verified.');
  const project = fingerprint(scope.project) ? digest([scope.actor,scope.project]) : null;
  return {global:'global', project, thread:project && scope.chat ? digest([project,scope.chat]) : null};
}
const defaultRule = {mode:'ask',version:0};
function checkedRule(rule) {
  if (!rule) return null;
  if (!CONSENT_MODES.includes(rule.mode) || !bounded(rule.version,0,Number.MAX_SAFE_INTEGER)
      || (rule.mode==='automatic' && !fingerprint(rule.target))) fail('context_consent_corrupt','The stored consent rule needs recovery.');
  return rule;
}
function consentState(doc, scope) {
  const keys=scopeKeys(scope), rules=doc.contextConsentRules ?? {};
  const levels=['global','project','thread'].map(level => [level,keys[level] ? checkedRule(rules[keys[level]]) : null]);
  levels[0][1] ||= defaultRule;
  const [source,effective] = levels.find(([,rule])=>rule?.mode==='deny') ?? levels.findLast(([,rule])=>rule);
  const grantKey=keys.project && digest([keys.project,source,keys[source]]);
  const basis=digest([scope.actor,keys.project,levels.filter(([,rule])=>rule).map(([level,rule])=>[level,rule.version]),doc.contextSummary?.identity,doc.contextSummary?.version]);
  return {keys, levels:Object.fromEntries(levels), source, effective, grantKey, basis,
    remembered:Boolean(grantKey && doc.contextConsentGrants?.[grantKey]===basis)};
}
export function savedAssistantRoute(doc, functionId) {
  const descriptor=TEXT_FUNCTIONS[functionId], saved=doc[descriptor.field];
  if (saved == null) return null;
  const {id,route,credential}=saved;
  const uuid=value=>typeof value==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
  if (!uuid(id) || !(credential==='settings' || uuid(credential)) || !route)
    fail(descriptor.errorPrefix+'_assignment_corrupt','The stored '+descriptor.label+' assignment needs recovery.');
  return {id,route:assistantTextRoute(functionId,route),credential};
}
export function assignmentView(doc, scope) {
  const policy=consentState(doc,scope);
  const summary=summaryAssignment(doc.contextSummary?.route);
  if (summary && (!fingerprint(doc.contextSummary.identity) || !Number.isSafeInteger(doc.contextSummary.version))) fail('summary_assignment_corrupt','The summary destination needs recovery.');
  return {revision:revision(doc),taskChat:taskAssignment(doc.taskChatRoute),voiceDelegate:voiceDelegateAssignment(doc.voiceDelegateRoute),summary,
    helpPage:savedAssistantRoute(doc,'help.page')?.route ?? null, textDirect:savedAssistantRoute(doc,'text.direct')?.route ?? null,
    projectVerified:Boolean(policy.keys.project),threadVerified:Boolean(policy.keys.thread),
    rules:Object.fromEntries(Object.entries(policy.levels).map(([level,rule])=>[level,rule?.mode ?? 'inherit'])),
    effective:{mode:policy.effective.mode,source:policy.source,version:policy.effective.version},
    remembered:policy.remembered, destinationApproved:Boolean(summary && policy.effective.mode==='automatic' && policy.effective.target===summaryTarget(doc))};
}
function summaryTarget(doc) { return digest([doc.contextSummary?.identity,doc.contextSummary?.version]); }
function targetIdentity(route, evidence) {
  if (!fingerprint(evidence?.identity)) fail('summary_model_unavailable','Verify the summary connection and model in Settings or shorten the selection manually.');
  return digest([route,evidence.identity]);
}
export function saveAssignment(store, scope, patch, evidence) {
  if (!fields(patch,['expectedRevision','function','route']) || !Object.hasOwn(patch,'route') || (!['task.chat','voice.delegate','context.summary'].includes(patch.function) && !isTextFunction(patch.function)))
    fail('task_assignment_invalid','Choose a function and its route.');
  const descriptor=TEXT_FUNCTIONS[patch.function];
  const route=descriptor ? assistantTextRoute(patch.function,patch.route)
    : ({'task.chat':taskAssignment,'voice.delegate':voiceDelegateAssignment,'context.summary':summaryAssignment})[patch.function](patch.route);
  const doc=store.mutate(current=>{
    compareRevision(current,patch.expectedRevision);
    if (patch.function==='task.chat') current.taskChatRoute=route;
    else if (patch.function==='voice.delegate') current.voiceDelegateRoute=route;
    else if (patch.function==='context.summary') current.contextSummary=route ? {route,identity:targetIdentity(route,evidence),version:revision(current)+1} : null;
    else {
      if (route && (!evidence?.models?.some(model=>model.id===route.modelId) || !evidence.credential))
        fail(descriptor.errorPrefix+'_model_unavailable','Choose a model from the current '+descriptor.label+' provider catalog.');
      const previous=savedAssistantRoute(current,patch.function);
      const same=route && previous?.credential===evidence.credential && previous.route.connectorId===route.connectorId
        && previous.route.transport===route.transport && previous.route.modelId===route.modelId;
      current[descriptor.field]=route ? {route,credential:evidence.credential,id:same ? previous.id : randomUUID()} : null;
      savedAssistantRoute(current,patch.function);
    }
    return current;
  },{expectedRevision:patch.expectedRevision});
  return assignmentView(doc,scope);
}
export function saveConsent(store, scope, patch, evidence) {
  if (!fields(patch,['expectedRevision','level','mode']) || !['global','project','thread'].includes(patch.level)
      || !(CONSENT_MODES.includes(patch.mode) || patch.mode==='inherit' && patch.level!=='global')) fail('context_consent_invalid','Choose a valid consent rule.');
  const key=scopeKeys(scope)[patch.level];
  if (!key) fail('context_project_unknown','Open a Task Chat with a verified project before changing this rule.');
  const doc=store.mutate(current=>{
    compareRevision(current,patch.expectedRevision);
    const rules={...current.contextConsentRules};
    if (patch.mode==='inherit') delete rules[key];
    else {
      const rule={mode:patch.mode,version:revision(current)+1};
      if (rule.mode==='automatic') {
        const route=summaryAssignment(current.contextSummary?.route);
        if (!route || targetIdentity(route,evidence)!==current.contextSummary.identity) reviewAgain();
        rule.target=summaryTarget(current);
      }
      rules[key]=rule;
    }
    return {...current,contextConsentRules:rules};
  },{expectedRevision:patch.expectedRevision});
  return assignmentView(doc,scope);
}

// Stage 6 supplies only the selected, redacted dialogue. The review binds the exact UTF-8 input to the operator and recipient.
export function checkSummaryInput(doc, scope, text) {
  const state=consentState(doc,scope), route=summaryAssignment(doc.contextSummary?.route);
  if (!state.keys.thread) fail('context_project_unknown','The original project must be verified before sending dialogue.');
  if (state.effective.mode==='deny') fail('context_transfer_denied','The consent rule prohibits sending dialogue for a summary.');
  if (!route) fail('summary_assignment_missing','Configure Context Handoff in Settings or shorten the selection manually.');
  if (typeof text!=='string' || !text.trim() || Buffer.byteLength(text)>route.maxInputBytes)
    fail('summary_input_limit','Shorten the selected text to the configured summary input limit.');
  return route;
}
export function reviewSummary(doc, scope, text, evidence) {
  const route=checkSummaryInput(doc,scope,text), state=consentState(doc,scope);
  if (targetIdentity(route,evidence)!==doc.contextSummary.identity) reviewAgain();
  const automatic=state.effective.mode==='automatic' && state.effective.target===summaryTarget(doc);
  return {revision:revision(doc),route,reviewId:digest([state.keys.thread,state.basis,revision(doc),text]),
    requiresConfirmation:!(automatic || state.effective.mode==='remember' && state.remembered)};
}

// The network callback is invoked synchronously under the same lock as consent changes.
// Return the promise in an object so file-lock lifetime is independent of the remote response.
export function dispatchReviewedSummary(store, scope, text, evidence, approval, dispatch) {
  let expected=approval?.revision;
  function verify(doc) {
    compareRevision(doc,expected);
    const review=reviewSummary(doc,scope,text,evidence);
    if (review.reviewId!==approval.reviewId) reviewAgain();
    if (review.requiresConfirmation && approval.confirm!==true) fail('context_confirmation_required','Confirm the selected dialogue and summary destination.');
    return review;
  }
  const doc=store.read(), review=verify(doc), policy=consentState(doc,scope);
  if (review.requiresConfirmation) {
    // Consuming this revision makes an explicit approval single-use, even for the same text.
    const saved=store.mutate(current=>{
      verify(current);
      if (policy.effective.mode==='remember')
        current.contextConsentGrants={...current.contextConsentGrants,[policy.grantKey]:policy.basis};
      return current;
    },{expectedRevision:expected});
    expected=revision(saved);
  }
  return store.inspectLocked(current=>{
    compareRevision(current,expected);
    const latest=reviewSummary(current,scope,text,evidence);
    if (latest.requiresConfirmation && approval.confirm!==true) reviewAgain();
    return {result:dispatch(latest.route)};
  }).result;
}
