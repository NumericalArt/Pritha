import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import ts from '../interfaces/control-center/node_modules/typescript/lib/typescript.js';
import * as profile from '../scripts/lib/provider-profile.mjs';
import {ExecutionCoordinator} from '../scripts/lib/execution-coordinator.mjs';
import {ImmutableAttachmentStore} from '../scripts/lib/chat-attachment-store.mjs';
import {VoiceIntakeReceipts,voiceIntakeAttachmentIds} from '../scripts/lib/voice-intake-receipts.mjs';
import {normalizeChatSubject} from '../scripts/lib/chat-subject.mjs';

const file = ts.createSourceFile('runtime.ts', readFileSync('interfaces/control-center/src/lib/realtime/pritha-runtime.ts', 'utf8'), ts.ScriptTarget.Latest, true);
const names = [
  'prepareProviderVoiceTask', 'startProviderVoiceTask', 'runCodexTask', 'voiceFactoryRouteClarification',
  'abortPrithaCodexTask', 'runtimeSettingsForVoiceTask', 'createPrithaVoiceIntakeCodexTask',
  'usesReadOnlyQuestionSandbox', 'codexSandboxForTask', 'existingCodexTaskApproval', 'normalizeCodexTaskApproval', 'codexTaskApprovalReasons', 'codexTaskApprovalFor',
];
const source = file.statements.filter(node => ts.isFunctionDeclaration(node) && names.includes(node.name?.text)).map(node => node.getText(file)).join('\n') + '\nexport {runCodexTask,runtimeSettingsForVoiceTask};';
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;

function fixture(t, options = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pritha-voice-entry-')), privateRoot = path.join(root, 'private');
  const coordinator=new ExecutionCoordinator({stateRoot:root}),attachments=new ImmutableAttachmentStore({stateRoot:root,privateRoot:path.join(privateRoot,'chat')});
  t.after(async() => {coordinator.close();await attachments.close();rmSync(root, { recursive: true, force: true });});
  const calls = [], reservations = [], settings = { activeConnectorId: options.connector || 'neuraldeep', providerPresets: Object.fromEntries(profile.PROVIDER_CONNECTOR_IDS.map(id => [id, { ...profile.defaultProviderPreset(id), modelId: id + '-model' }])) };
  const locks = new Set();
  const runtimeSettings={deepTaskPrimaryTransport:'codex-cli',codexAppThreadRoutingMode:'subject_scoped',codexModel:'default-native',codexReasoningEffort:'medium',codexTimeoutMs:90000,codexServiceTier:'standard',codexNetworkAccess:true,codexExecutionMode:'auto'};
  const json = async file => JSON.parse(await readFile(file, 'utf8').catch(() => 'null'));
  const dependencies = {
    path, randomUUID, existsSync, mkdir, writeFile, readJsonFile: json,VoiceIntakeReceipts,voiceIntakeAttachmentIds,
    VOICE_INTAKE_MAX_FILES:8,VOICE_INTAKE_MAX_FILE_BYTES:10*1024*1024,VOICE_INTAKE_MAX_TOTAL_BYTES:25*1024*1024,VOICE_INTAKE_STAGING_TTL_MS:7200000,
    purgeOldVoiceIntakeStaging:async()=>{calls.push('purge');},compactText:(value,limit)=>String(value || '').trim().slice(0,limit),extractUrls:()=>[],
    normalizeVoiceIntakeConfirmation:value=>value || {},voiceIntakeRoot:()=>path.join(privateRoot,'intake'),voiceIntakeTaskText:({text})=>text,
    safeOriginalFilename:value=>path.basename(value),safeStagedExtension:()=>'.txt',formatBytes:String,
    resolvePrithaRoot: () => root, resolvePrithaStateRoot: () => root, privateRoot: () => privateRoot, resolvePrithaAgentParent: () => root,
    rootRelative: (root, file) => path.relative(root, file),
    getPrithaRuntimeSettings: () => runtimeSettings, codexMode: () => options.mode || 'exec',
    normalizeProviderPreset:profile.normalizeProviderPreset,normalizeCodexReasoningEffort:value=>value,normalizeCodexServiceTier:(value,fallback)=>['standard','fast'].includes(value)?value:fallback,
    codexAvailable: async () => { calls.push('native-probe'); return { available: true }; }, codexAppAvailable: async () => { calls.push('native-app-probe'); return { available: false }; },
    normalizeCodexTaskType: value => value || 'analysis', normalizeCodexWriteMode: value => value || 'read_only',
    normalizeThreadScopeKind: value => value, normalizeThreadScopeId: value => value, normalizeThreadScopeLabel: value => value,
    boolValue: value => Boolean(value), codexTaskLooksLikeAgentDevelopment: () => false,
    agentCreationResearchGatePayload: () => ({}), agentDevelopmentResearchGatePayload: () => ({}),
    deriveCodexThreadScope: args => ({ kind: args.subject_kind || 'pritha', id: 'fixture', label: 'Fixture', generation: 1 }),
    continuationThreadScopeFromUnknown: value => value, codexTaskHandoffConfirmationResult: () => options.handoff || null,
    resolveContinuationForTask: async () => options.continuation ? ({action:'selected',selected:{taskId:options.continuation},historyContext:{}}) : ({ action: 'none' }), normalizeCodexTaskRef: value => String(value || ''),
    applyContinuationToTask: (task,selected) => { task.parent_task_id=selected.taskId; },
    resolveCodexTaskIdRef: async value => value && existsSync(path.join(privateRoot, 'codex-tasks', String(value), 'request.json')) ? String(value) : null,
    ensureCodexTaskShortId: async () => 'ABC', isProviderConnectorId: profile.isProviderConnectorId,
    codexWorkspaceWriteAllowed: () => true, codexLegacyWriteEnabled: () => false,
    codexTaskProgressPath: dir => path.join(dir, 'progress.jsonl'), codexTaskPlanPath: dir => path.join(dir, 'plan.json'), codexTaskVoiceFeedbackPath: dir => path.join(dir, 'voice.jsonl'),
    appendCodexTaskProgress: async () => {}, logPrivateEvent: async () => {},
    buildCodexPrompt: task => 'Operator task: ' + task.task, codexOutboundTransports: () => [], applyCodexOutboundPromptBudget: async () => { calls.push('native-budget'); },
    nativeExecutionCoordinator: () => coordinator, codexTaskIsAborted: async () => false,
    getPrithaCodexTask: async id => ({ok:true,...await json(path.join(privateRoot,'codex-tasks',id,'status.json'))}),
    startAdmittedVoiceTask: async transport => { calls.push('native-start'); return { status: 'running', transport }; },
    atomicWritePrivateJson: async ({ filePath, value }) => writeFile(filePath, JSON.stringify(value)),
    require: id => {
      if(id.endsWith('/chat-subject.mjs'))return {normalizeChatSubject};
      if(id.endsWith('/provider-agent-workspace.mjs'))return {resolveProviderAgentWorkspace:()=>{throw Object.assign(new Error('Missing child'),{code:'provider_agent_workspace_unavailable'});}};
      if (id === '../settings/provider-settings-server') return { getProviderSettings: () => settings };
      if (id === '../settings/provider-profile') return profile;
      if (id === '../codex-chat/gateway') return {getCodexChatGateway:()=>({attachments})};
      if (id === '../voice/task-router') return {
        reserveProviderVoiceTask: input => {
          if (options.preparationError) throw Object.assign(new Error('preparation failure'), { code: options.preparationError });
          reservations.push(input); return { topic: { topicId: 'topic_fixture', scope: { ...input.scope, generation: 1 } } };
        },
        dispatchProviderVoiceTask: async (id, request) => { calls.push('provider-start'); return { status: { status: 'running', connector_id: settings.activeConnectorId, chat_id: 'chat_fixture' } }; },
        providerVoiceTaskBinding: () => ({task:{revision:1},topic:{scope:{generation:1}}}),
        stopProviderVoiceTask: async id => { assert.equal(locks.has('voice-control:'+id),true); calls.push('provider-stop'); return options.stopError?{ok:false,error:options.stopError}:{ok:true}; },
      };
      throw new Error('Unexpected runtime dependency: ' + id);
    },
  };
  const mutate=coordinator.withMutation.bind(coordinator);coordinator.withMutation=(key,action,options)=>mutate(key,async()=>{locks.add(key);try{return await action();}finally{locks.delete(key);}},options);
  // Exercise the real resolver and template in the intake regression. A fresh
  // standalone upload must never consult unrelated task history.
  if (options.intakeHistory) {
    const helpers = ['voiceIntakeTaskText', 'resolveContinuationForTask', 'normalizeCodexContinuationMode', 'extractUrls'];
    const functions = file.statements.filter(node => ts.isFunctionDeclaration(node) && helpers.includes(node.name?.text))
      .map(node => node.getText(file)).join('\n');
    const js = ts.transpileModule(functions + '\nexport {voiceIntakeTaskText,resolveContinuationForTask,extractUrls};',
      {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
    const bindings = {};
    new Function('exports','recentCodexContinuationCandidates','formatBytes','isVideoOrTranscriptUrl',js)(
      bindings, () => assert.fail('Intake must not score the template against history'), String, () => false);
    Object.assign(dependencies, bindings);
  }
  const exports = {};
  new Function(...Object.keys(dependencies), 'exports', compiled)(...Object.values(dependencies), exports);
  return { run: exports.runCodexTask, intake:exports.createPrithaVoiceIntakeCodexTask, abort: exports.abortPrithaCodexTask, taskSettings:exports.runtimeSettingsForVoiceTask, runtimeSettings, root, privateRoot, calls, reservations, settings, json,attachments,coordinator };
}
for (const connector of ['neuraldeep', 'claude', 'openrouter', 'local']) {
  test(`${connector}: public voice task preparation selects its provider without native probes or fallback`, async t => {
    const f = fixture(t, { connector }), result = await f.run({ task: 'Inspect the current project.' }, { reservedTaskId: 'voice-fixture-one' });
    assert.equal(result.ok, true); assert.equal(result.effective_transport, 'task-chat'); assert.equal(result.connector_id, connector);
    assert.equal(result.mode, 'exec'); assert.equal(result.fallback_transport, null);
    assert.deepEqual(f.calls, ['provider-start']); assert.equal(f.reservations[0].preset.modelId, connector + '-model');
    const stored = await f.json(path.join(f.privateRoot, 'codex-tasks', result.task_id, 'request.json'));
    assert.equal(stored.task_chat_connector, connector); assert.equal(stored.task_chat_request.turn.input[0].text, 'Operator task: Inspect the current project.');
  });
}
test('a write task retains the existing UI approval gate and does not dispatch at capture time', async t => {
  const f = fixture(t), result = await f.run({ task: 'Implement a focused change.', write_mode: 'workspace_write', operator_confirmation: 'Confirmed brief' });
  assert.equal(result.status, 'decision_required'); assert.equal(result.mode, 'approval'); assert.deepEqual(f.calls, []);
  assert.deepEqual(f.reservations[0].workspace, { mode: 'isolated' });
});
for (const connector of ['codex', 'neuraldeep']) {
  test(`${connector}: a release smoke check dispatches one read-only arithmetic task`, async t => {
    const f = fixture(t, { connector });
    const result = await f.run({
      task: 'This is the release smoke check. Calculate 37 + 46.',
      expected_result: 'A number for the release check.',
      operator_confirmation: 'The release smoke check is ready to run.',
      task_type: 'analysis', write_mode: 'read_only', continuation_mode: 'force_new',
    });
    assert.equal(result.status, 'running');
    assert.equal(result.approval, null);
    assert.deepEqual(f.calls.filter(call => call.endsWith('-start')), [connector === 'codex' ? 'native-start' : 'provider-start']);
  });
}
test('assigned Codex CLI questions run read-only while publication and write requests still need a decision', async t => {
  const f=fixture(t,{connector:'codex'});
  f.runtimeSettings.codexSandbox='danger-full-access';
  f.settings.voiceDelegate={connectorId:'codex',transport:'codex-cli',modelId:'gpt-6-astra',questionSandbox:'read-only'};
  const question=await f.run({task:'release smoke check: 37 + 46'});
  assert.equal(question.status,'running');
  assert.equal(question.approval,null);
  const saved=await f.json(path.join(f.privateRoot,'codex-tasks',question.task_id,'request.json'));
  assert.equal(saved.native_question_sandbox,'read-only');
  assert.equal(saved.native_task_preset.modelId,'gpt-6-astra');
  for (const [args,reason] of [
    [{task:'Опубликуй релиз'},'external_publish_or_deployment'],
    [{task:'Update the fixture',task_type:'implementation',write_mode:'workspace_write'},'danger_full_access_sandbox'],
    [{task:'Inspect the fixture',task_type:'analysis',write_mode:'workspace_write'},'danger_full_access_sandbox'],
  ]) {
    const result=await f.run(args);
    assert.equal(result.status,'decision_required');
    assert.deepEqual(result.approval.reasons,[reason]);
  }
  delete f.settings.voiceDelegate;
  const legacy=await f.run({task:'How much is 37 + 46?',native_question_sandbox:'read-only'});
  assert.deepEqual(legacy.approval.reasons,['danger_full_access_sandbox']);
  assert.deepEqual(f.calls.filter(call=>call.endsWith('-start')),['native-start']);
});

test('continuations keep the saved question policy when the current Voice assignment changes', async t => {
  const route={connectorId:'codex',transport:'codex-cli',modelId:'model-a'};
  for (const parentReadOnly of [false,true]) {
    const f=fixture(t,{connector:'codex',continuation:'parent'}),dir=path.join(f.privateRoot,'codex-tasks','parent');
    f.runtimeSettings.codexSandbox='danger-full-access';
    await mkdir(dir,{recursive:true});
    await writeFile(path.join(dir,'request.json'),JSON.stringify({
      effective_transport:'codex-cli',native_task_preset:{modelId:'original-model'},
      ...(parentReadOnly ? {native_question_sandbox:'read-only'} : {}),
    }));
    f.settings.voiceDelegate=parentReadOnly ? route : {...route,questionSandbox:'read-only'};
    const result=await f.run({task:'Continue this question'});
    const saved=await f.json(path.join(f.privateRoot,'codex-tasks',result.task_id,'request.json'));
    assert.equal(saved.native_task_preset.modelId,'original-model');
    assert.equal(saved.native_question_sandbox,parentReadOnly ? 'read-only' : undefined);
    assert.equal(result.status,parentReadOnly ? 'running' : 'decision_required');
  }
});

test('a read-only question pinned to the CLI cannot be handed off to a queue', async t => {
  const f=fixture(t,{connector:'codex',mode:'queue'});
  f.settings.voiceDelegate={connectorId:'codex',transport:'codex-cli',modelId:'model-a',questionSandbox:'read-only'};
  const result=await f.run({task:'What is the sum?'});
  assert.equal(result.error,'voice_transport_unavailable');
  assert.ok(!f.calls.includes('native-start'));
  assert.equal(existsSync(path.join(f.privateRoot,'codex-tasks')),false);
});

test('release actions in any part of the Voice brief persist a pending decision before dispatch', async t => {
  const f = fixture(t);
  for (const change of [
    { task: 'Publish the release.' },
    { task: 'Опубликуй релиз.' },
    { task: 'Выпусти новую версию.' },
    { task: 'Release the build.' },
    { task: 'Please release test.' },
    { task: 'Release test builds to production.' },
    { task: 'Ship the release smoke test.' },
    { task: 'Run npm run release-check.' },
    { task: 'Run gh release create v1.2.' },
    { task: 'Calculate 37 + 46 for the release smoke check, then release it.' },
    { expected_result: 'Deploy this build.' },
    { operator_confirmation: 'Calculate the total and git push.' },
  ]) {
    const result = await f.run({
      task: 'For the release smoke check, calculate 37 + 46.',
      task_type: 'analysis', write_mode: 'read_only', continuation_mode: 'force_new', ...change,
    });
    assert.equal(result.status, 'decision_required', JSON.stringify(change));
    const saved = await f.json(path.join(f.privateRoot, 'codex-tasks', result.task_id, 'request.json'));
    assert.equal(saved.approval.status, 'pending');
    assert.deepEqual(saved.approval.reasons, ['external_publish_or_deployment']);
  }
  assert.deepEqual(f.calls, []);
});
test('descriptive release labels do not waive independent approval reasons', async t => {
  const f = fixture(t);
  for (const task of [
    'Release smoke check: what is 19 + 23?',
    'For this release, calculate 19 + 23.',
    'Сколько будет 19 + 23? Ответь числом с меткой «release».',
  ]) {
    const allowed = await f.run({ task, write_mode: 'read_only' });
    assert.equal(allowed.approval, null, task);
    const write = await f.run({ task, write_mode: 'workspace_write' });
    assert.deepEqual(write.approval.reasons, ['workspace_write_requested'], task);
  }
  assert.deepEqual(f.calls, Array(3).fill('provider-start'));
});
test('Voice pins original task search permission outside the assembled executor prompt',async t=>{
  for(const requires_internet of [true,false]){
    const f=fixture(t,{connector:'claude'}),result=await f.run({task:'Find the weather for Berlin.',task_type:'research',requires_internet});
    assert.equal(result.ok,true);
    const stored=await f.json(path.join(f.privateRoot,'codex-tasks',result.task_id,'request.json'));
    assert.equal(stored.task_chat_request.turn.voiceSearchText,(requires_internet?'Search public sources for this operator task:\n':'Do not browse.\n')+'Find the weather for Berlin.');
  }
});
test('a new CLI Contract/Outcome brief cannot silently become an edit to its parent project',async t=>{
  const f=fixture(t,{connector:'claude'}),args={task:'Создать локальный CLI для подсчёта слов. Сначала подготовить черновики Contract и Outcome Spec. Без реализации до отдельных одобрений.',task_type:'implementation',write_mode:'workspace_write',subject_kind:'task',subject_id:'word-counter',operator_confirmation:'Confirmed: a separate new agent; drafts only.'};
  const blocked=await f.run(args,{reservedTaskId:'factory-classification'});
  assert.equal(blocked.error,'factory_route_required');assert.deepEqual(f.calls,[]);assert.equal(f.reservations.length,0);assert.equal(existsSync(path.join(f.privateRoot,'codex-tasks')),false);
  const corrected=await f.run({...args,task_type:'agent_creation',subject_kind:'agent'},{reservedTaskId:'factory-classification'});
  assert.equal(corrected.ok,true);assert.deepEqual(f.calls,['provider-start']);assert.deepEqual(f.reservations[0].workspace,{mode:'read-only',factorySlug:'word-counter'});
  const stored=await f.json(path.join(f.privateRoot,'codex-tasks',corrected.task_id,'request.json'));
  assert.equal(stored.task,args.task);assert.equal(stored.task_type,'agent_creation');
});
test('handoff and preparation failures make no task directory and never start a native fallback', async t => {
  for (const options of [{ handoff: { ok: false, error: 'confirmation_required' } }, { preparationError: 'provider_model_invalid' }]) {
    const f = fixture(t, options), result = await f.run({ task: 'Inspect fixture' });
    assert.equal(result.ok, false); assert.deepEqual(f.calls, []);
    assert.equal(existsSync(path.join(f.privateRoot, 'codex-tasks')), false);
  }
});
test('unverified child workspaces, read-only factory requests and file delivery fail before a provider call', async t => {
  for (const [args,error] of [
    [{ subject_kind: 'agent' },'provider_agent_workspace_unavailable'],
    [{ task_type: 'agent_creation' },'factory_write_mode_required'],
    [{ intake: { files: [{ id: 'file-one' }] } },'provider_attachments_unverified'],
  ]) {
    const f = fixture(t), result = await f.run({ task: 'Inspect fixture', ...args });
    assert.equal(result.ok, false); assert.equal(result.error,error);
    assert.deepEqual(f.calls, []); assert.equal(existsSync(path.join(f.privateRoot, 'codex-tasks')), false);
  }
});
for(const connector of ['neuraldeep','claude','openrouter','local'])test(`${connector}: a confirmed factory brief pins the new child without granting general workspace writes`,async t=>{
  const f=fixture(t,{connector}),result=await f.run({task:'Create a small offline notes agent.',task_type:'agent_creation',write_mode:'workspace_write',subject_kind:'agent',subject_id:'notes-fixture',operator_confirmation:'Create the proposed notes agent.'});
  assert.equal(result.ok,true);assert.equal(result.connector_id,connector);assert.deepEqual(f.calls,['provider-start']);
  assert.deepEqual(f.reservations[0].workspace,{mode:'read-only',factorySlug:'notes-fixture'});
  const stored=await f.json(path.join(f.privateRoot,'codex-tasks',result.task_id,'request.json'));
  assert.deepEqual(stored.task_chat_request.chat.subject,{kind:'child',slug:'notes-fixture',phase:'interview'});
  assert.match(stored.task_chat_request.turn.input[0].text,/Never treat the spoken brief confirmation as either artifact approval/);
});
test('an explicit native task keeps its original backend after changing the default connector', async t => {
  const f = fixture(t), dir = path.join(f.privateRoot, 'codex-tasks', 'native-parent'); await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'request.json'), JSON.stringify({ task: 'Original native task' }));
  const result = await f.run({ task: 'Continue native work.', continue_task_id: 'native-parent' });
  assert.equal(result.connector_id, 'codex'); assert.equal(result.effective_transport, 'codex-cli');
  assert.ok(f.calls.includes('native-start')); assert.equal(f.calls.includes('provider-start'), false);
});
test('stop shares the approval lock and only rejects a pending task after confirmed cancellation', async t => {
  for(const stopError of [null,'voice_task_context_changed']) {
    const f=fixture(t,{stopError}),created=await f.run({task:'Write fixture',write_mode:'workspace_write'});
    const stopped=await f.abort(created.task_id);
    const saved=await f.json(path.join(f.privateRoot,'codex-tasks',created.task_id,'request.json'));
    assert.equal(stopped.ok,!stopError);assert.equal(saved.approval.status,stopError?'pending':'rejected');
    assert.deepEqual(f.calls,['provider-stop']);
  }
});
test('a host voice session pins the selected provider and preset after the global default changes',async t=>{
  const f=fixture(t,{connector:'claude'}),selection={contextId:'fixture-context',connectorId:'neuraldeep',preset:{modelId:'session-pinned',reasoningEffort:'high',timeoutMs:30000},serviceTier:'standard'};
  const result=await f.run({task:'Inspect fixture'},{taskSelection:selection});
  assert.equal(result.connector_id,'neuraldeep');assert.equal(f.reservations[0].preset.modelId,'session-pinned');assert.equal(f.calls.includes('native-start'),false);
});
test('a configured Voice executor owns the task on both public entry paths',async t=>{
  const f=fixture(t,{connector:'claude'});
  const route={connectorId:'deepseek',modelId:'deepseek-flash',transport:'deepseek-harness'};
  f.settings.voiceDelegate=route;
  for(const host of [{},{taskSelection:{contextId:'voice-test',...profile.newVoiceTaskSelection(f.settings)}}]){
    const result=await f.run({task:'Report the sum',continuation_mode:'force_new'},host);
    assert.equal(result.connector_id,route.connectorId);assert.equal(result.requested_transport,route.transport);
    const reserved=f.reservations.at(-1);
    assert.equal(reserved.preset.modelId,route.modelId);assert.equal(reserved.transport,route.transport);
  }
});
test('an explicit unavailable native transport cannot send the task to the other sidecar',async t=>{
  const f=fixture(t,{connector:'codex'});
  f.settings.voiceDelegate={connectorId:'codex',modelId:'fixed',transport:'codex-app'};
  const result=await f.run({task:'Report the sum'});
  assert.equal(result.error,'voice_transport_unavailable');assert.equal(f.calls.includes('native-start'),false);
});
test('native tasks persist session model settings across approval while retaining current security policy',async t=>{
  const f=fixture(t),selection={contextId:'fixture-context',connectorId:'codex',preset:{modelId:'native-pinned',reasoningEffort:'ultra',timeoutMs:30000},serviceTier:'fast'};
  const result=await f.run({task:'Implement fixture',task_type:'implementation',write_mode:'workspace_write'},{taskSelection:selection});
  assert.equal(result.connector_id,'codex');assert.equal(result.status,'decision_required');
  const saved=await f.json(path.join(f.privateRoot,'codex-tasks',result.task_id,'request.json'));
  f.runtimeSettings.codexModel='changed-native';f.runtimeSettings.codexNetworkAccess=false;
  const actual=f.taskSettings(saved);assert.equal(actual.codexModel,'native-pinned');assert.equal(actual.codexReasoningEffort,'ultra');assert.equal(actual.codexTimeoutMs,30000);assert.equal(actual.codexServiceTier,'fast');
  assert.equal(actual.codexExecutionMode,'inline_only');assert.equal(actual.codexNetworkAccess,false);
});
test('automatic native continuation inherits its original task preset rather than a new session default',async t=>{
  const f=fixture(t,{connector:'codex',continuation:'native-parent'}),dir=path.join(f.privateRoot,'codex-tasks','native-parent');
  await mkdir(dir,{recursive:true});
  await writeFile(path.join(dir,'request.json'),JSON.stringify({native_task_preset:{modelId:'original-model',reasoningEffort:'high',timeoutMs:180000},native_service_tier:'fast'}));
  const result=await f.run({task:'Continue fixture',task_type:'implementation',write_mode:'workspace_write'},{taskSelection:{connectorId:'codex',preset:{modelId:'new-session-model',reasoningEffort:'low',timeoutMs:30000},serviceTier:'standard'}});
  const saved=await f.json(path.join(f.privateRoot,'codex-tasks',result.task_id,'request.json'));
  assert.equal(saved.parent_task_id,'native-parent');assert.equal(saved.native_task_preset.modelId,'original-model');
  assert.equal(saved.native_task_preset.reasoningEffort,'high');assert.equal(saved.native_task_preset.timeoutMs,180000);assert.equal(saved.native_service_tier,'fast');
});

test('intake forwards the immutable host task selection through the real public task preparation',async t=>{
  const f=fixture(t,{connector:'claude'}),taskSelection={contextId:'vctx_'+'a'.repeat(32),connectorId:'neuraldeep',preset:{modelId:'intake-pinned',reasoningEffort:'high',timeoutMs:30000},serviceTier:'standard'};
  const input={text:'Inspect fixture',confirmation:{source_intake_id:'voice-intake-fixture',instruction:'Inspect fixture'}};
  const result=await f.intake(input,{taskSelection});
  assert.equal(result.connector_id,'neuraldeep');assert.equal(f.reservations[0].preset.modelId,'intake-pinned');
  const replay=await f.intake({...input,confirmation:{...input.confirmation,timestamp:new Date().toISOString()}},{taskSelection});
  assert.equal(replay.task_id,result.task_id);assert.equal(replay.replayed,true);assert.deepEqual(f.calls,['provider-start']);
});
test('malformed intake byte counts create no originals, staging or task',async t=>{
  const f=fixture(t),bytes=new Uint8Array([42]);
  const result=await f.intake({files:[{name:'fixture.txt',size:2,bytes}],confirmation:{instruction:'Inspect fixture'}},{taskSelection:{connectorId:'neuraldeep'}});
  assert.equal(result.ok,false);assert.equal(result.error,'invalid_file_size');
  assert.deepEqual(f.calls,[]);assert.equal(existsSync(f.privateRoot),false);assert.deepEqual([...bytes],[42]);
});

for(const connectorId of ['neuraldeep','claude','openrouter'])test(`${connectorId}: confirmed voice files use shared originals and replay one exact task`,async t=>{
  const f=fixture(t,{connector:connectorId}),taskSelection={contextId:'vctx_'+'b'.repeat(32),connectorId,preset:{modelId:'file-pinned',reasoningEffort:'high',timeoutMs:30000},serviceTier:'standard'};
  const bytes=Buffer.from('private voice fixture'),input={text:'Inspect the file',sessionId:'voice-session',files:[{name:'fixture.txt',size:bytes.length,bytes}],confirmation:{source_intake_id:'confirmed-file',instruction:'Read fixture',timestamp:'first'}};
  const first=await f.intake(input,{taskSelection}),replay=await f.intake({...input,confirmation:{...input.confirmation,timestamp:'retry'}},{taskSelection});
  assert.equal(first.ok,true);assert.equal(replay.task_id,first.task_id);assert.deepEqual(f.calls,['provider-start']);
  const saved=await f.json(path.join(f.privateRoot,'codex-tasks',first.task_id,'request.json')),ids=saved.task_chat_request.turn.attachments;
  assert.equal(ids.length,1);assert.deepEqual(readFileSync((await f.attachments.resolve(ids[0])).filePath),bytes);
  assert.equal(saved.intake.retention,'private-chat-originals');assert.equal(saved.intake.files[0].relative_path,'attachment:'+ids[0]);assert.equal(existsSync(path.join(f.privateRoot,'intake')),false);
  await assert.rejects(f.intake({...input,files:[{...input.files[0],bytes:Buffer.alloc(bytes.length,1)}]},{taskSelection}),{code:'voice_intake_idempotency_conflict'});
  assert.deepEqual(f.calls,['provider-start']);assert.equal(f.reservations[0].preset.modelId,'file-pinned');
});

test('a lost intake receipt after dispatch recovers the existing card without a second provider task',async t=>{
  const f=fixture(t),taskSelection={contextId:'vctx_'+'c'.repeat(32),connectorId:'neuraldeep',preset:{modelId:'pinned',reasoningEffort:'high',timeoutMs:30000},serviceTier:'standard'};
  const input={text:'Inspect the fixture',confirmation:{source_intake_id:'lost-intake',instruction:'Inspect fixture'}};
  const update=f.coordinator.updateIntent.bind(f.coordinator);let lost=false;
  f.coordinator.updateIntent=(key,patch,...rest)=>{if(key.startsWith('voice-intake:') && patch.state==='completed' && !lost){lost=true;throw new Error('lost acknowledgement');}return update(key,patch,...rest);};
  await assert.rejects(f.intake(input,{taskSelection}));
  const recovered=await f.intake(input,{taskSelection});assert.equal(recovered.ok,true);assert.equal(recovered.recovered,true);assert.equal(recovered.replayed,true);
  assert.deepEqual(f.calls,['provider-start']);assert.equal(readdirSync(path.join(f.privateRoot,'codex-tasks')).length,1);
});

test('closing the context after originals are prepared prevents task creation and retains the bytes',async t=>{
  const f=fixture(t),taskSelection={contextId:'vctx_'+'d'.repeat(32),connectorId:'neuraldeep',preset:{modelId:'pinned',reasoningEffort:'high',timeoutMs:30000},serviceTier:'standard'};
  const input={text:'Inspect fixture',files:[{name:'fixture.txt',size:1,bytes:Buffer.from('x')}],confirmation:{source_intake_id:'closed-intake',instruction:'Inspect fixture'}};
  let checks=0;await assert.rejects(f.intake(input,{taskSelection,check:()=>{if(++checks===3)throw Object.assign(new Error('closed'),{code:'voice_context_unavailable'});}}),{code:'voice_context_unavailable'});
  assert.deepEqual(f.calls,[]);assert.equal(existsSync(path.join(f.privateRoot,'codex-tasks')),false);
  const receipt=f.coordinator.listIntents({kind:'voice-intake'})[0];assert.equal((await f.attachments.resolve(receipt.attachmentIds[0])).view.size,1);
});

for (const connector of ['codex', 'neuraldeep']) test(`${connector}: confirmed uploads start isolated analyses and replay exactly once`, async t => {
  const f = fixture(t, { connector, intakeHistory: true });
  const taskSelection = { contextId:'vctx_'+'a'.repeat(32), connectorId:connector, preset:f.settings.providerPresets[connector], serviceTier:'standard' };
  const seen = new Set();
  for (const [name, type, text, instruction] of [
    ['sample.pdf', 'application/pdf', 'Объясни файл', 'Кратко опиши документ.'],
    ['sample.jpg', 'image/jpeg', 'Что на картинке?', 'Опиши изображение.'],
    [null, null, 'https://example.test/continue', 'Summarize this link.'],
  ]) {
    const bytes = Buffer.from('mock attachment');
    const input = { text, sessionId:'session-test', files:name ? [{name,type,size:bytes.length,bytes}] : [],
      confirmation:{source_intake_id:'voice-intake-'+seen.size, instruction, original_text_role:'instruction', intent:'summarize'} };
    if (name) {
      const blank = await f.intake({...input, confirmation:{...input.confirmation, instruction:''}}, {taskSelection});
      assert.equal(blank.error, 'voice_confirmation_required');
    }
    const result = await f.intake(input, {taskSelection});
    assert.equal(result.ok, true);
    assert.ok(!seen.has(result.task_id)); seen.add(result.task_id);
    const saved = await f.json(path.join(f.privateRoot, 'codex-tasks', result.task_id, 'request.json'));
    assert.equal(saved.independent_execution, true);
    assert.equal(saved.thread_reset, true);
    assert.equal(saved.parent_task_id, undefined);
    assert.equal(saved.thread_scope.id, result.task_id);
    assert.equal(saved.write_mode, 'read_only');
    assert.ok(saved.task.includes(text) && saved.task.includes(instruction));
    if (name) {
      const file = saved.intake.files[0];
      assert.equal(file.original_name, name);
      const original = connector === 'codex' ? path.resolve(f.root, file.relative_path) : (await f.attachments.resolve(file.id)).filePath;
      assert.deepEqual(await readFile(original), bytes);
    }
    const replay = await f.intake(input, {taskSelection});
    assert.equal(replay.replayed, true);assert.equal(replay.task_id, result.task_id);
    await assert.rejects(f.intake({...input,confirmation:{...input.confirmation,instruction:'Different instruction'}},{taskSelection}),
      {code:'voice_intake_idempotency_conflict'});
  }
  assert.equal(f.calls.filter(call => call === (connector === 'codex' ? 'native-start' : 'provider-start')).length, 3);
});
