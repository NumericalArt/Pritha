import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, constants, openSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { isWorkspaceSessionClient, ProviderChatRegistry } from './provider-chat-registry.mjs';
import {normalizeChatSubject,normalizeFactoryIntent} from './chat-subject.mjs';
import { ExecutionCoordinator } from './execution-coordinator.mjs';
import { callExecutionChannel, executionChannelView, registerExecutionChannel } from './execution-channel.mjs';
import { assertHandoffTurnSettled, inspectTaskWorkspace, prepareTaskWorkspace, taskWorkspaceResources, verifyHandoffWorkspace, verifyTaskWorkspace } from './task-workspace.mjs';
import {prepareBranchWorkspace} from './task-branch-workspace.mjs';
import { privateStateDirectory, privateStateFile } from './private-state-path.mjs';
import { providerProcessTreesExited } from './provider-process-proof.mjs';
import {directToolSchemas} from '../openai-compatible/direct-tools.mjs';
import {directChatLimits,directToolFramingBytes,MAX_TOOL_STEPS} from '../openai-compatible/direct-chat.mjs';
import { neuralDeepExecutionProfile } from '../neuraldeep/model-execution-profile.mjs';
import { textOnlyTaskProfile } from './task-route-fit.mjs';
import { PROVIDER_HOST_TOOL_DEFINITIONS, settledHandoffTool } from './provider-host-tools.mjs';
import { readAcpTurn } from './acp/client.mjs';
import { ProviderApprovalBroker,answerProviderRequest,pendingProviderRequests,expireProviderRequests } from './provider-approvals.mjs';
import { DIRECT_CHAT_TRANSPORT, DIRECT_AGENT_TRANSPORT, TASK_TRANSPORTS, isLightweightTransport, isTaskChatTransport, normalizeProviderPreset } from './provider-profile.mjs';
import { VoiceTopicBindings } from './voice-topic-bindings.mjs';
import {resolveProviderAgentWorkspace} from './provider-agent-workspace.mjs';
import {voiceFactoryPaths,prepareFactoryBinding,factoryDraftReceipt,readFactoryConversation} from '../agents-mother/voice-factory-state.mjs';
import {factoryControlInput,runFactoryControl} from './provider-factory-control.mjs';
import {FactoryBudget,setBoundFactoryTokenLimit} from '../agents-mother/factory-budget.mjs';

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const stamp=()=>new Date().toISOString();
const validClient=value=>typeof value==='string' && /^[A-Za-z0-9_-]{8,128}$/.test(value);
const activeStates=['dispatching','running','unknown'];
const waitingStates=['queued','dispatching','unknown','blocked'];
const safeCode=error=>/^[a-z][a-z0-9_]{0,79}$/.test(error?.code || '') ? error.code : 'provider_runtime_failed';
// Public model identifiers only; anything else a provider sends is dropped.
const publicModelId=value=>typeof value==='string' && /^[A-Za-z0-9][A-Za-z0-9._:\/+\-]{0,199}$/.test(value)?value:null;
/** Name the identity the provider answered with, so the operator can see
 * whether it is another model or only another spelling of the selected one. */
function identityMismatchMessage(diagnostic){
  const returned=publicModelId(diagnostic?.returned),requested=publicModelId(diagnostic?.requested);
  return 'NeuralDeep returned a different model identity from the selected model'+(returned?': it answered as '+returned+(requested?' for '+requested:''):'')
    +'. The response was stopped. Pritha preserved the attempt; retry this chat or select a model in a new chat.';
}

export class ProviderTaskError extends Error { constructor(code,message='The provider task could not be completed safely.',status=409){super(message);this.code=code;this.status=status;this.retryable=false;} }
const failure=(code,message,status)=>new ProviderTaskError(code,message,status);
const queueKey=(chat,client)=>'provider-queued:'+chat+':'+client;
const turnKey=(chat,client)=>'turn:'+chat+':'+client;
// A queued message whose chat has nothing running waits only for a free task slot.
const CAPACITY_WAIT='capacity';
const channelKey=chat=>'provider-control:'+chat;
const streamUrl=chat=>'/api/codex-chat/v1/threads/'+encodeURIComponent(chat)+'/events';

export function providerTurnView(turn){
  if(!turn)return null;
  const {history,userMessage,...value}=turn;
  const message=userMessage?{...userMessage,...(userMessage.attachments?{attachments:userMessage.attachments.map(({sha256,...view})=>view)}:{})}:userMessage;
  return {...value,...(message?{userMessage:message}:{}),...(history?.itemsCursor ? {history:{itemsRef:history.itemsCursor,itemsState:'not_loaded',sourceMode:'compatibility',...(history.moreDialogue?{moreDialogue:true}:{})}} : {})};
}

export function providerTurnText(input){
  if(!validClient(input?.clientMessageId) || !Array.isArray(input.input) || input.input.length!==1 || input.input[0]?.type!=='text' || typeof input.input[0].text!=='string')throw failure('invalid_request','A valid message identifier and text are required.',400);
  const text=input.input[0].text.trim();
  if(input.attachments!=null && (!Array.isArray(input.attachments) || input.attachments.some(id=>typeof id!=='string')))throw failure('invalid_request','Invalid attachment identifiers.',400);
  if((!text && !input.attachments?.length) || Buffer.byteLength(text)>64000)throw failure('invalid_request','A message needs text or attachments and at most 64,000 UTF-8 text bytes.',400);
  return text;
}

/** Durable host execution, shared with native admission, workspace leases and managed drain.
 * Provider transports never decide whether an uncertain request may run a second time. */
export class ProviderTaskRuntime {
  constructor(options){
    this.options=options;this.connectorId=options.connectorId;
    this.root=realpathSync(options.root);this.stateRoot=path.resolve(options.stateRoot);
    this.privateRoot=path.resolve(options.privateRoot);
    this.active=new Map();this.subscribers=new Map();this.stopped=false;
  }
  get registry(){return this._registry ||= new ProviderChatRegistry({stateRoot:this.stateRoot,privateRoot:this.privateRoot,connectorId:this.connectorId});}
  get execution(){return this._execution ||= new ExecutionCoordinator({stateRoot:this.stateRoot,directory:this.options.executionDirectory});}
  require(chat){return this.registry.require(chat);}
  factoryConversation(slug){
    const saved=readFactoryConversation({root:this.root,stateRoot:this.stateRoot,agentParent:this.options.agentParent,slug});
    if(!saved)return null;
    if(saved.connectorId!==this.connectorId)throw failure('voice_factory_provider_pinned');
    const binding=this.require(saved.chatId);
    if(binding.workspace.factorySlug!==slug || binding.workspace.factoryTarget!==saved.target || binding.subject?.slug!==slug || binding.subject.phase!=='interview' || binding.executionConfig.sandbox!=='read-only')throw failure('factory_binding_changed');
    return binding;
  }
  isTypedFactory(binding){return Boolean(binding.origin==='chat' && binding.group==='my_chats' && binding.workspace.factorySlug && this.factoryConversation(binding.workspace.factorySlug)?.chatId===binding.chatId);}
  get voiceBindings(){return this._voiceBindings ||= new VoiceTopicBindings({coordinator:this.execution,stateRoot:this.stateRoot});}
  voiceTaskChat(taskId){
    const task=this.voiceBindings.task(taskId),topic=task && this.voiceBindings.topic(task.topicId);
    if(!topic?.chatId || topic.connectorId!==this.connectorId)return null;
    const binding=this.require(topic.chatId);
    if(!this.isTypedFactory(binding) && (binding.voiceTopicId!==topic.topicId || binding.voiceTopicGeneration!==topic.scope.generation))throw failure('voice_topic_chat_mismatch');
    return binding.chatId;
  }
  voiceTaskLinks(chat){
    const binding=this.require(chat);
    const typed=this.isTypedFactory(binding);
    if(binding.origin!=='voice' && !typed)return binding.taskLinks;
    const topic=typed?this.voiceBindings.latest({kind:'agent',id:binding.workspace.factorySlug}):this.voiceBindings.topic(binding.voiceTopicId);
    if(typed && !topic?.chatId)return binding.taskLinks;
    if(!topic || topic.chatId!==chat || topic.connectorId!==this.connectorId || !typed && topic.scope.generation!==binding.voiceTopicGeneration)throw failure('voice_topic_chat_mismatch');
    const pending=new Set(this.pendingRequests(chat).map(row=>row.turnId)),active=this.activeIntent(chat);
    const statuses={completed:'complete',failed:'failed',interrupted:'aborted',in_progress:'running',queued:'queued',waiting_for_input:'waiting_for_operator',waiting_for_approval:'waiting_for_operator',waiting_for_provider:'waiting_for_operator'};
    const links=this.voiceBindings.tasksForTopic(topic.topicId).map(task=>{
      const receipt=this.registry.history.receipt(chat,task.clientMessageId);
      const turn=receipt?.kind==='message'?this.registry.history.turnState(chat,receipt.value.turnId):null;
      const queue=this.execution.getIntent(queueKey(chat,task.clientMessageId));
      const status=turn?pending.has(turn.turnId) || active?.turnId===turn.turnId && active.state==='unknown'?'waiting_for_operator':statuses[turn.status] || 'waiting_for_operator'
        :task.state==='cancelled' || queue?.state==='cancelled'?'aborted':queue?.state==='queued'?'queued':'waiting_for_operator';
      return {taskId:task.taskId,shortId:null,label:'Voice · '+topic.scope.label,origin:'voice',mode:'shared_thread',subjectScope:topic.scope,status,linkedAt:task.createdAt};
    });
    // This index contains links only. Transcripts and execution truth stay in
    // their existing stores; readback never dispatches or resumes a task.
    if(JSON.stringify(links)!==JSON.stringify(binding.taskLinks))this.registry.mutate(chat,current=>({...current,taskLinks:links}));
    return links;
  }
  workspaceObservations(chat,turnId) {
    if (!isWorkspaceSessionClient(this.require(chat).clientThreadId)) return {commands:[],recoveredFiles:[]};
    const receipts=this.execution.listIntents({kind:'provider-tool',chatId:chat,turnId,limit:1000});
    if (receipts.length===1000) throw failure('conversation_history_gap','The tool receipts must be reconciled before the history can be sealed.');
    const commands=receipts.filter(row=>row.tool==='run_command' && row.exitConfirmed===true && ['completed','failed'].includes(row.state)
      && row.commandObservation && row.commandObservation.operationId===row.operationId).map(row=>row.commandObservation);
    const recoveredFiles=receipts.filter(row=>row.recoveredFileChange && row.state==='completed' && row.recoveredFileChange.operationId===row.operationId).map(row=>row.recoveredFileChange);
    const observations=receipts.flatMap(row=>{
      if (row.state==='declined' && row.exitConfirmed===true && ['edit_file','write_file','run_command'].includes(row.tool))
        return [{kind:'declined_operation',operationId:row.operationId,tool:row.tool}];
      const change=row.fileObservation ?? row.recoveredFileChange;
      return change && row.state==='completed' && change.operationId===row.operationId ?
        [{kind:'verified_file_change',...change}] : [];
    });
    return {commands,recoveredFiles,observations};
  }
  activeIntent(chat){return this.execution.listIntents({kind:'turn',states:activeStates,limit:1000}).find(row=>row.chatId===chat) || null;}
  async workspacePreview(){return inspectTaskWorkspace(this.root);}
  branchWorkspace(parent,id,review,selected) {
    const directory=privateStateDirectory(this.stateRoot,path.join(this.privateRoot,'workspaces'));
    return prepareBranchWorkspace(this.execution,directory,parent,id,review,selected);
  }
  workspaceForHandoff(chatId,allowTextOnly=false) {
    const binding = this.require(chatId);
    assertHandoffTurnSettled(this.execution, chatId);
    if (binding.origin !== 'chat' || binding.workspacePath !== binding.workspace?.cwd) throw failure('conversation_scope_unavailable');
    const textOnly=allowTextOnly && this.connectorId==='neuraldeep' && isWorkspaceSessionClient(binding.clientThreadId) && binding.executionConfig.textOnly===true;
    return verifyHandoffWorkspace(this.execution, binding.workspace, this.root, binding.executionConfig.sandbox, textOnly);
  }
  checkHandoffTools(capabilities) {
    if (this.options.configuration().sandbox !== 'workspace-write') {
      throw failure('workspace_handoff_read_only', 'The destination needs workspace-write access to edit files in this thread.', 422);
    }
    if (capabilities && (capabilities.tools !== true || capabilities.approvals !== true || capabilities.sandbox !== 'host-enforced')) {
      throw failure('workspace_handoff_tools_unavailable', 'The destination needs host-enforced tools and approval requests for this workspace.', 422);
    }
  }
  async workspaceHandoffProfile(pinned, route, resumes=false, textOnly=pinned?.textOnly===true) {
    if (textOnly && (this.connectorId!=='neuraldeep' || (route?.transport ?? pinned?.transport)!=='codex-cli' ||
        pinned && (!pinned.textOnly || pinned.sandbox!=='read-only')))
      throw failure('provider_scope_unavailable','This route cannot run a text-only handoff.',422);
    if (!textOnly) this.checkHandoffTools();
    if (route && (!isTaskChatTransport(this.connectorId,route.transport) || route.transport===DIRECT_CHAT_TRANSPORT))
      throw failure('provider_transport_unavailable');
    const config = {...this.options.configuration(), ...(route ? {transport:route.transport} : {}), ...(route?.modelId ? {modelId:route.modelId} : {}),
      ...(textOnly ? {sandbox:'read-only',textOnly:true} : {})};
    const executionConfig = pinned || (this.options.resolveConfiguration ? await this.options.resolveConfiguration(config) : config);
    if (Boolean(executionConfig.textOnly)!==textOnly || textOnly && executionConfig.sandbox!=='read-only')
      throw failure('runtime_identity_mismatch','The saved session has a different execution scope.');
    if (route && ((executionConfig.transport ?? TASK_TRANSPORTS[this.connectorId]) !== route.transport ||
        route.modelId && executionConfig.modelId !== route.modelId ||
        route.connectionIdentity && executionConfig.credentialIdentity !== route.connectionIdentity))
      throw failure('runtime_identity_mismatch','The saved provider account or model has changed.');
    const capabilities = await this.options.preflight({connectorId:this.connectorId, modelId:executionConfig.modelId, executionConfig}, {phase:'create'});
    if (!textOnly) this.checkHandoffTools(capabilities || {});
    const budget=this.handoffBudget(executionConfig,capabilities,resumes);
    return {executionConfig,capabilities,budget,task:this.taskCapabilities(executionConfig,capabilities,budget)};
  }
  taskCapabilities(executionConfig,capabilities,budget) {
    if (executionConfig.textOnly) return textOnlyTaskProfile(budget.outputTokens,neuralDeepExecutionProfile(executionConfig.modelId).thinking==='disabled-by-selected-alias');
    const lightweight=executionConfig.transport===DIRECT_AGENT_TRANSPORT;
    const names=lightweight?directToolSchemas(executionConfig.sandbox).map(row=>row.function.name):PROVIDER_HOST_TOOL_DEFINITIONS.map(row=>row.name);
    const model=this.connectorId==='neuraldeep'?neuralDeepExecutionProfile(executionConfig.modelId):null;
    return {capabilities:{read:names.includes('read_file'),edit:executionConfig.sandbox==='workspace-write' && names.includes('edit_file'),
      command:names.includes('run_command'),ask:names.includes('ask_user'),web:lightweight?false:null,external:lightweight?false:null,
      image:lightweight?false:capabilities.attachments?.images ?? null,file:lightweight?false:capabilities.attachments?.files ?? null},
      maxCalls:lightweight?MAX_TOOL_STEPS:null,maxOutput:lightweight || capabilities.outputTokens || model?.declaredContextTokens?budget.outputTokens:null,
      reasoningOff:model?.thinking==='disabled-by-selected-alias'};
  }
  handoffBudget(config,capabilities,resumes) {
    const profile=this.connectorId==='neuraldeep'?neuralDeepExecutionProfile(config.modelId):null;
    const tools=config.transport===DIRECT_AGENT_TRANSPORT?directToolSchemas(config.sandbox):PROVIDER_HOST_TOOL_DEFINITIONS;
    const budget={contextTokens:capabilities.contextTokens || profile?.declaredContextTokens,
      outputTokens:Math.min(capabilities.outputTokens || profile?.applicationOutputCap || 8192,profile?.applicationOutputCap || Infinity),
      toolBytes:config.textOnly || config.transport===DIRECT_CHAT_TRANSPORT?0:Buffer.byteLength(JSON.stringify(tools))+(config.transport===DIRECT_AGENT_TRANSPORT?0:2048)};
    return isLightweightTransport(config.transport)?{...budget,...directChatLimits(capabilities.contextTokens,capabilities.outputTokens),
      framingBytes:config.transport===DIRECT_AGENT_TRANSPORT?directToolFramingBytes(this.connectorId==='local' && resumes):64}:budget;
  }
  /** Host-only destination creation. The ordinary create API always allocates its own workspace. */
  async prepareWorkspaceSession(clientId, workspace, route) {
    if (!isWorkspaceSessionClient(clientId)) throw failure('invalid_request');
    return this.execution.withMutation('provider-create:' + this.connectorId + ':' + clientId, async () => {
      const textOnly=workspace.mode==='read-only';
      await verifyHandoffWorkspace(this.execution, workspace, this.root, textOnly?'read-only':'workspace-write', textOnly);
      const request = {source:'workspace-handoff', workspaceId:workspace.id, ...(route ? {route} : {})};
      const existing = this.registry.findByClient(clientId);
      if (existing && (existing.createHash !== hash(request) || existing.workspacePath !== workspace.cwd)) throw failure('idempotency_conflict');
      const {executionConfig, capabilities} = await this.workspaceHandoffProfile(existing?.executionConfig,route,Boolean(existing?.nativeThreadId),textOnly);
      if (existing) return existing.chatId;
      return this.registry.create({clientThreadId:clientId, request, modelId:executionConfig.modelId,
        effortId:executionConfig.reasoningEffort, timeoutMs:executionConfig.timeoutMs, workspace, workspacePath:workspace.cwd,
        capabilitySnapshot:capabilities, executionConfig}).binding.chatId;
    });
  }
  setFactoryTokenLimit(chat,change){
    return setBoundFactoryTokenLimit({root:this.root,stateRoot:this.stateRoot,connectorId:this.connectorId,coordinator:this.execution,agentParent:this.options.agentParent},this.require(chat),change);
  }
  async create(input,{voice}={}){
    const direct=isLightweightTransport(input?.transport);
    if(input?.transport!==undefined && !isTaskChatTransport(this.connectorId,input.transport))throw failure('provider_transport_unavailable','Choose a supported Task Chat transport.',422);
    if(direct && (voice || input.factoryIntent || input.subject || input.workspace?.agentId || input.workspace?.factorySlug))
      throw failure('provider_scope_unavailable','Use an agent harness for a factory or child workspace.',422);
    const intent=normalizeFactoryIntent(input?.factoryIntent);
    if(intent && (Object.keys(input).some(key=>!['factoryIntent','clientThreadId','source','title','settings','workspace','subject','initialTurn'].includes(key)) || voice || input.subject!=null || input.workspace && (Object.keys(input.workspace).some(key=>key!=='mode') || input.workspace.mode!=='read-only')))
      throw failure('factory_intent_invalid','Create a new agent separately from subject context and workspace settings.',400);
    const subject=intent?normalizeChatSubject({kind:'child',slug:intent.slug,phase:'interview'}):normalizeChatSubject(input?.subject);
    const factorySlug=input?.workspace?.factorySlug;
    if(factorySlug!==undefined && (!voice || subject?.slug!==factorySlug || subject.phase!=='interview' || input.workspace.mode!=='read-only' || input.workspace.agentId || input.workspace.baseRevision))throw failure('voice_factory_subject_binding_required');
    const requestedFactorySlug=intent?.slug || factorySlug;
    if(['google','cursor'].includes(this.connectorId) && (voice || requestedFactorySlug))throw failure('provider_scope_unavailable','This native connection currently supports Task Chat workspaces.',422);
    const child=input?.workspace?.agentId===undefined?null:resolveProviderAgentWorkspace({root:this.root,stateRoot:this.stateRoot,agentParent:this.options.agentParent},input.workspace.agentId);
    if(child && child.agentId!==input.workspace.agentId)throw failure('provider_agent_workspace_identity');
    if(!validClient(input?.clientThreadId) || input.source!=='chat' || (input.workspace?.mode!==undefined && !['isolated','configured','read-only'].includes(input.workspace.mode)))throw failure('invalid_request','A valid chat request is required.',400);
    if(voice && (!/^topic_[a-f0-9]{40}$/.test(voice.topicId) || !Number.isSafeInteger(voice.generation) || voice.generation<1 || voice.generation>999))throw failure('voice_topic_identity_invalid');
    const voicePreset=voice?normalizeProviderPreset(this.connectorId,voice.preset):null;
    if(voicePreset && (!voicePreset.modelId || input.settings?.modelId && input.settings.modelId!==voicePreset.modelId || input.settings?.effortId && input.settings.effortId!==voicePreset.reasoningEffort))throw failure('runtime_identity_mismatch');
    const {initialTurn:ignored,...baseRequest}=input;
    const request={...baseRequest,...(voice?{hostVoice:{topicId:voice.topicId,generation:voice.generation,preset:voicePreset}}:{})};
    const existing=this.registry.findByClient(input.clientThreadId);
    if(existing){if(existing.createHash!==hash(request))throw failure('idempotency_conflict');return {binding:existing,replayed:true};}
    return this.execution.withMutation('provider-create:'+this.connectorId+':'+input.clientThreadId,async()=>{
      const raced=this.registry.findByClient(input.clientThreadId);
      if(raced){if(raced.createHash!==hash(request))throw failure('idempotency_conflict');return {binding:raced,replayed:true};}
      const factory=requestedFactorySlug?prepareFactoryBinding({root:this.root,stateRoot:this.stateRoot,agentParent:this.options.agentParent,slug:requestedFactorySlug}):null;
      const current=this.options.configuration(),config=voicePreset?{...voicePreset,sandbox:current.sandbox}:current;
      if(voice && input.workspace?.mode==='isolated' && config.sandbox!=='workspace-write')throw failure('voice_workspace_write_unavailable');
      const modelId=input.settings?.modelId || config.modelId;
      const sandbox=input.transport===DIRECT_CHAT_TRANSPORT || factory || input.workspace?.mode==='read-only' ? 'read-only' : config.sandbox || 'read-only';
      if(!['read-only','workspace-write'].includes(sandbox))throw failure('provider_sandbox_invalid','This provider requires a bounded workspace sandbox.');
      let executionConfig={...config,...(direct || input.transport==='deepseek-harness'?{transport:input.transport}:{}),modelId,sandbox,reasoningEffort:input.settings?.effortId || config.reasoningEffort};
      if(this.options.resolveConfiguration)executionConfig=await this.options.resolveConfiguration(executionConfig);
      const capabilities=await this.options.preflight({connectorId:this.connectorId,modelId:executionConfig.modelId,executionConfig},{phase:'create'});
      if(factory && (capabilities.approvals!==true || capabilities.tools!==true))throw failure('voice_factory_tools_unavailable');
      if(child && resolveProviderAgentWorkspace({root:this.root,stateRoot:this.stateRoot,agentParent:this.options.agentParent},child.agentId).source!==child.source)throw failure('provider_agent_workspace_identity');
      if(voice && sandbox==='workspace-write' && !(await inspectTaskWorkspace(child?.source || this.root)).git)throw failure('voice_workspace_isolation_required','Voice write tasks require a committed Git project.');
      privateStateDirectory(this.stateRoot,path.join(this.privateRoot,'workspaces'));
      const workspace=await prepareTaskWorkspace({coordinator:this.execution,source:child?.source || this.root,directory:path.join(this.privateRoot,'workspaces'),id:this.connectorId+':'+input.clientThreadId,
        mode:sandbox==='read-only'?'read-only':'worktree',baseRevision:input.workspace?.baseRevision});
      if(child)workspace.agentId=child.agentId;
      if(factory){workspace.factorySlug=factory.slug;workspace.factoryTarget=factory.target;if(intent?.maxTokens)workspace.factoryInitialMaxTokens=intent.maxTokens;}
      const result=this.registry.create({clientThreadId:input.clientThreadId,request,title:input.title,modelId:executionConfig.modelId,effortId:executionConfig.reasoningEffort,timeoutMs:executionConfig.timeoutMs,
        workspacePath:workspace.cwd,workspace,capabilitySnapshot:capabilities,executionConfig,...(subject?{subject}:{}),...(voice?{voice:{topicId:voice.topicId,generation:voice.generation}}:{})});
      this.changed(result.binding.chatId);return {binding:result.binding,replayed:!result.created};
    });
  }
  voiceReceipt(chat,clientMessageId){
    const binding=this.require(chat);
    if(binding.origin!=='voice' && !this.isTypedFactory(binding) || !validClient(clientMessageId))throw failure('voice_topic_chat_mismatch');
    const common={chatId:chat,clientMessageId,sessionId:binding.nativeThreadId || null};
    const receipt=this.registry.history.receipt(chat,clientMessageId);
    if(receipt?.kind==='message'){
      const turn=this.registry.turn(chat,receipt.value.turnId);
      if(!turn || turn.clientMessageId!==clientMessageId)throw failure('history_receipt_incomplete');
      // Voice reads authored answers, not the last page of tool activity. A
      // long transcript can otherwise hide the final answer from its receipt.
      let resultText='',resultTruncated=false;
      try{resultText=this.registry.history.originalAssistantText(chat,turn.turnId,128000);}
      catch(error){
        if(error?.code!=='creation_context_too_large')throw error;
        resultText=this.registry.history.turn(chat,turn.turnId,{compact:true})?.items[0]?.message?.markdown || '';
        resultTruncated=true;
      }
      resultTruncated ||= resultText.length>16000;
      const factory=binding.workspace.factorySlug && turn.status==='completed'
        ? turn.factoryDraftReceipt || {draftCreated:false,errorCode:'factory_draft_evidence_missing'} : undefined;
      return {...common,kind:'turn',turnId:turn.turnId,turn:providerTurnView(turn),resultText:resultText.slice(0,16000),resultTruncated,...(factory?{factoryDraftReceipt:factory}:{})};
    }
    const queued=this.execution.getIntent(queueKey(chat,clientMessageId));
    if(!queued)return null;
    if(queued.chatId!==chat || queued.input?.clientMessageId!==clientMessageId)throw failure('voice_task_receipt_mismatch');
    if(queued.state==='cancelled')return {...common,kind:'cancelled',queueId:queued.id};
    if(!waitingStates.includes(queued.state))throw failure('voice_task_receipt_unconfirmed');
    return {...common,kind:'queue',queueId:queued.id,revision:queued.revision,status:queued.state,reason:queued.reason || null};
  }
  validateTurn(binding,input){
    if (binding.executionConfig.textOnly && input?.attachments?.length)
      throw failure('provider_scope_unavailable','This session accepts text messages only.',422);
    if(input && ['subject','factoryIntent','workspace'].some(key=>Object.hasOwn(input,key)))throw failure('runtime_identity_mismatch','This chat retains its original subject and factory phase.');
    if(input?.transport!==undefined || input?.settings?.transport!==undefined)throw failure('runtime_identity_mismatch','Transport is bound when this chat is created.');
    if(isLightweightTransport(binding.executionConfig.transport) && input?.attachments?.length)throw failure('provider_attachments_unverified','Paste attachment text into this chat or use a file in its workspace.',422);
    const text=providerTurnText(input);
    factoryControlInput(binding,input);
    if(binding.archived)throw failure('chat_archived','Restore this chat before sending a message.');
    if(input.settings?.modelId && input.settings.modelId!==binding.modelId || input.settings?.effortId && input.settings.effortId!==binding.effortId || input.settings?.serviceTierId)throw failure('runtime_identity_mismatch','This chat retains its original provider, model and execution settings.');
    this.options.validateText?.(text);
    return text;
  }
  async attachmentInput(binding,input,{phase,expected,retain=false}={}){
    const ids=input.attachments || [],historicalImages=this.registry.history.attachmentInSession(binding.chatId),historicalAttachments=this.registry.hasAttachments(binding.chatId);
    if(!ids.length && !historicalAttachments)return {files:[],receipt:{version:1,originals:[]}};
    const store=this.options.attachmentStore,transport=this.options.attachmentTransport;
    if(!store || !transport)throw failure('provider_attachments_unverified','Attachment transport is not verified for this provider. Your originals are preserved.',422);
    const files=await store.prepare(ids);
    const receipt={version:1,originals:files.map(({view,sha256})=>({...view,sha256}))};
    if(expected && JSON.stringify(expected)!==JSON.stringify(receipt))throw failure('attachment_integrity_failed','The accepted attachment references changed. Your message and originals have been kept.');
    await transport.validate({binding,files,historicalImages,historicalAttachments,path:binding.nativeThreadId?'resume':'initial',phase});
    if(retain && ids.length)await store.retain(ids);
    return {files,receipt,promptBytes:phase==='turn' && transport.prompt ? Buffer.byteLength(transport.prompt(files,historicalImages)) : 0};
  }
  async start(chat,input,{fromQueue}={}){
    return this.execution.withMutation('provider-admission:'+chat,async()=>{
      if(this.stopped)throw failure('execution_draining');
      const binding=this.require(chat),text=this.validateTurn(binding,input),key=turnKey(chat,input.clientMessageId),requestHash=hash(input);
      const prior=this.registry.history.receipt(chat,input.clientMessageId);
      if(prior){if(prior.kind!=='message' || prior.value.requestHash!==requestHash)throw failure('idempotency_conflict');const turn=this.registry.turn(chat,prior.value.turnId);if(!turn)throw failure('history_receipt_incomplete');return {accepted:{turn:providerTurnView(turn),streamUrl:streamUrl(chat)},replayed:true};}
      if(this.activeIntent(chat))throw failure('turn_active','This chat already owns an active or unconfirmed turn.');
      if(!fromQueue && this.queuedRows(chat).some(row=>row.input.clientMessageId!==input.clientMessageId))throw failure('queue_waiting','Send this draft to the queue or cancel the queued messages first.');
      const queue=fromQueue?this.execution.getIntent(fromQueue):null;
      if(fromQueue && (!queue || queue.kind!=='provider-queued-message' || queue.chatId!==chat || queue.hash!==requestHash || queue.state!=='dispatching'
        || input.attachments?.length && !queue.attachmentReceipt))throw failure('queue_dispatch_identity_changed');
      let intent=this.execution.reserveIntent(key,requestHash,{kind:'turn',connectorId:this.connectorId,chatId:chat,clientMessageId:input.clientMessageId}).intent;
      if(!['reserved','not_dispatched'].includes(intent.state))throw failure('fallback_confirmation_required','The original dispatch is unconfirmed and will not be repeated.');
      if(queue?.attachmentReceipt && intent.attachmentReceipt && JSON.stringify(queue.attachmentReceipt)!==JSON.stringify(intent.attachmentReceipt))throw failure('attachment_integrity_failed');
      const handedOff = isWorkspaceSessionClient(binding.clientThreadId);
      if (handedOff) await this.workspaceForHandoff(chat,binding.executionConfig.textOnly===true);
      else await verifyTaskWorkspace(binding.workspace);
      if(binding.workspace.agentId){
        const child=resolveProviderAgentWorkspace({root:this.root,stateRoot:this.stateRoot,agentParent:this.options.agentParent},binding.workspace.agentId);
        if(child.agentId!==binding.workspace.agentId || child.source!==binding.workspace.source)throw failure('provider_agent_workspace_identity');
      }
      const capabilities=await this.options.preflight(binding,{phase:'turn'});
      const budget=this.handoffBudget(binding.executionConfig,capabilities,Boolean(binding.nativeThreadId));
      const guard=this.handoffs?.pendingTaskGuard(chat);
      if(guard)this.handoffs.verifyTaskGuard(guard,this.taskCapabilities(binding.executionConfig,capabilities,budget));
      if (handedOff && !binding.executionConfig.textOnly) this.checkHandoffTools(capabilities || {});
      if(binding.workspace.factorySlug && (capabilities.approvals!==true || capabilities.tools!==true))throw failure('voice_factory_tools_unavailable');
      const attachments=await this.attachmentInput(binding,input,{phase:'turn',expected:queue?.attachmentReceipt || intent.attachmentReceipt,retain:true});
      const contextCosts={...budget,inputBytes:Buffer.byteLength(text),
        attachmentBytes:attachments.files.reduce((sum,file)=>sum+file.view.size,0)};
      const manifestBytes=attachments.promptBytes || 0;
      await this.handoffs?.preflight(chat,input.clientMessageId,{...contextCosts,inputBytes:contextCosts.inputBytes+manifestBytes+(manifestBytes ? 4 : 2)});
      if(attachments.files.length && !intent.attachmentReceipt)intent=this.execution.updateIntent(key,{attachmentReceipt:attachments.receipt},intent.revision);
      const lease=this.execution.claim(['provider-thread:'+this.registry.scope+':'+chat,'chat-binding:'+chat],key,{kind:'turn',capacity:this.execution.admission().capacity,detail:{chatId:chat,connectorId:this.connectorId,intentKey:key}});
      // All slots taken is a wait, not a conflict: the caller queues the message for a free slot.
      if(!lease)throw this.execution.capacityFull()?failure('capacity_full','All task slots are busy. This message waits for a free slot.'):failure('turn_active','Execution capacity or this task is already reserved.');
      let accepted=false;
      try{
        const policy=taskWorkspaceResources(binding.workspace,binding.executionConfig.sandbox);
        if(!this.execution.extend(lease.owner,lease.generation,policy.resources,{mode:policy.mode}) || !this.execution.extend(lease.owner,lease.generation,['execution-ambient-effects'],{mode:'read'}))throw failure('workspace_busy','Another task owns this workspace.');
        if(binding.workspace.factorySlug){
          const factory=voiceFactoryPaths({root:this.root,stateRoot:this.stateRoot,agentParent:this.options.agentParent,slug:binding.workspace.factorySlug});
          if(factory.target!==binding.workspace.factoryTarget || !this.execution.extend(lease.owner,lease.generation,['workspace:'+factory.target]))throw failure('workspace_busy','Another task owns this factory target.');
        }
        if(capabilities.parallelLimit!==undefined){
          const limit=capabilities.parallelLimit;
          if(!Number.isSafeInteger(limit) || limit<1 || limit>64)throw failure('provider_limits_unknown');
          let slot=false;
          for(let i=0;i<limit && !slot;i++)slot=this.execution.extend(lease.owner,lease.generation,['provider-slot:'+this.connectorId+':'+i]);
          // A full provider slot is a wait like a full task capacity, not an upstream rate limit.
          if(!slot)throw failure('provider_slots_full','This provider runs a limited number of tasks at a time; this message waits for its slot.');
        }
        lease.assertOwned();
        const {turn,created}=this.registry.reserveTurn(chat,{clientMessageId:input.clientMessageId,text,request:input,attachments:attachments.receipt.originals});
        if(!created){lease.release();return {accepted:{turn:providerTurnView(turn),streamUrl:streamUrl(chat)},replayed:true};}
        this.execution.updateIntent(key,{state:'dispatching',turnId:turn.turnId,owner:lease.owner,generation:lease.generation},intent.revision);
        const active={chat,turnId:turn.turnId,clientMessageId:input.clientMessageId,key,lease,capabilities,contextCosts,controller:new AbortController(),run:null,identity:null,started:false,stopping:false,finished:false};
        this.active.set(chat,active);
        if(capabilities.approvals===true && !binding.executionConfig.textOnly)active.approvals=new ProviderApprovalBroker({coordinator:this.execution,chatId:chat,turnId:turn.turnId,lease,signal:active.controller.signal,emit:()=>this.emit(chat,'history.changed',{})});
        active.cleanup=registerExecutionChannel(this.execution,channelKey(chat),{view:()=>active.finished?null:{turnId:active.turnId,steer:capabilities.steer===true,interrupt:true},call:request=>this.controlOwned(active,request)});
        this.registry.updateTurn(chat,turn.turnId,row=>({...row,status:'in_progress'}));
        this.registry.mutate(chat,row=>({...row,lastStatus:'active',updatedAt:stamp()}));
        this.emit(chat,'turn.started',{turn:providerTurnView(this.registry.turn(chat,turn.turnId))},{turnId:turn.turnId});
        accepted=true;
        active.completion=(input.factoryAction?runFactoryControl(this,binding,active,input):this.launch(binding,active,text,{...attachments,input})).catch(()=>{/* State is fenced; a storage failure never releases its claim. */});
        return {accepted:{turn:providerTurnView(this.registry.turn(chat,turn.turnId)),streamUrl:streamUrl(chat)},replayed:false};
      }finally{if(!accepted)lease.release();}
    });
  }
  async launch(binding,active,text,attachments){
    const textOnly=binding.executionConfig.textOnly===true;
    const verifyWorkspaceAccess = isWorkspaceSessionClient(binding.clientThreadId) ? async () => {
      if (!textOnly) this.checkHandoffTools(active.capabilities);
      await verifyHandoffWorkspace(this.execution,binding.workspace,this.root,binding.executionConfig.sandbox,textOnly);
      active.lease.assertOwned();
    } : undefined;
    let journal,delivery,completedResult;
    try{
      const factoryBudget=binding.workspace.factorySlug?new FactoryBudget({root:this.root,stateRoot:this.stateRoot,agentParent:this.options.agentParent,
        slug:binding.workspace.factorySlug,target:binding.workspace.factoryTarget,initialMaxTokens:binding.workspace.factoryInitialMaxTokens,chatId:binding.chatId,connectorId:this.connectorId}):null;
      if(factoryBudget){
        await factoryBudget.ensure({coordinator:this.execution});
        for(const row of this.execution.listIntents({kind:'turn',chatId:binding.chatId,limit:1000})){
          if(row.turnId===active.turnId || row.factoryBudgetRecorded || !row.turnId)continue;
          const savedUsage=row.providerUsage || this.registry.turn(binding.chatId,row.turnId)?.usage;
          const tokens=savedUsage?.totalTokens;
          if(Number.isSafeInteger(tokens) && tokens>=0)await factoryBudget.observe('legacy:'+row.turnId,'preparation',{
            observedTokens:tokens,chargedTokens:tokens,activeMs:0,usageKnown:row.providerUsageKnown===true || !row.providerUsage && row.state==='completed',source:'legacy-observation'});
        }
        factoryBudget.check();
        this.execution.updateIntent(active.key,{factoryBudgetRecorded:true});
      }
      const reservedAccounting=Boolean(factoryBudget && !(this.connectorId==='claude' && binding.executionConfig.authMode==='local-cli-session'));
      let nativeClock=Date.now(),hostCalls=0;
      const nativeUsage=async (value,admit=true)=>{const now=Date.now(),delta=hostCalls?0:now-nativeClock;nativeClock=now;
        if(!factoryBudget || reservedAccounting)return;
        const tokens=value?.usage?.totalTokens;
        await factoryBudget.native(active.turnId,'preparation',Number.isSafeInteger(tokens)?tokens:undefined,delta);if(admit)factoryBudget.check();};
      const toolActivity=async phase=>{if(phase==='start'){await nativeUsage();hostCalls++;}else{hostCalls--;nativeClock=Date.now();}};
      const file=privateStateFile(this.stateRoot,path.join(this.privateRoot,this.connectorId,'attempts',active.turnId+'.jsonl'));
      journal=openSync(file,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
      const checked=await this.attachmentInput(binding,attachments.input,{phase:'dispatch',expected:attachments.receipt});
      const check=()=>{active.lease.assertOwned();if(active.controller.signal.aborted)throw failure('operator_cancel');};
      delivery=this.options.attachmentTransport && (checked.files.length || this.registry.hasAttachments(binding.chatId))
        ?await this.options.attachmentTransport.prepare({binding,files:checked.files,receipt:checked.receipt,turnId:active.turnId,store:this.options.attachmentStore,registry:this.registry,check}):{prompt:'',images:[]};
      if(delivery.receipt)this.execution.updateIntent(active.key,{attachmentDelivery:delivery.receipt,attachmentCleanup:'pending'});
      active.lease.assertOwned();
      if(active.controller.signal.aborted)throw failure('operator_cancel');
      const deadline=Date.now()+binding.timeoutMs;
      const portSelection=this.connectorId==='local' && binding.origin==='chat' && binding.workspace.factorySlug
        ?{readRequestedFactoryPort:()=>this.registry.requestedFactoryPort(binding,active.turnId)}:{};
      const handoff=this.handoffs?.prepare(active.chat,active.clientMessageId,{...active.contextCosts,
        inputBytes:active.contextCosts.inputBytes+Buffer.byteLength(delivery.prompt || '')+(delivery.prompt ? 4 : 2)});
      active.handoff=Boolean(handoff);
      const localResume=this.connectorId==='local' && binding.executionConfig.transport===DIRECT_AGENT_TRANSPORT && Boolean(binding.nativeThreadId);
      const providerRoot=path.join(this.privateRoot,this.connectorId);
      const privateRoot=textOnly?privateStateDirectory(this.stateRoot,path.join(providerRoot,'text-sessions',hash(binding.chatId))):providerRoot;
      const cwd=textOnly?privateStateDirectory(this.stateRoot,path.join(privateRoot,'empty-workspace')):binding.workspacePath;
      let recovery=0,result;
      for(;;){
      const attempt=recovery;
      const accountingId=recovery?active.turnId+':empty-recovery:'+recovery:active.turnId;
      completedResult=undefined;
      active.run=await this.options.launch({...binding.executionConfig,root:this.root,stateRoot:this.stateRoot,privateRoot,cwd,
        ...(reservedAccounting?{tokenBudget:factoryBudget.check().remainingTokens,onBudgetCheckpoint:snapshot=>factoryBudget.checkpoint(accountingId,'preparation',snapshot)}:{}),
        ...(!reservedAccounting && factoryBudget?{onNativeUsage:nativeUsage}:{}),
        ...(isLightweightTransport(binding.executionConfig.transport)?{chatId:binding.chatId,loadHistory:budget=>this.registry.history.directChatHistory(binding.chatId,active.turnId,budget)}:{}),
        modelContextTokens:active.capabilities.contextTokens,maxOutputTokens:active.capabilities.outputTokens,
        reasoningControl:active.capabilities.reasoningControl,
        model:binding.modelId,effort:binding.effortId,timeoutMs:recovery?Math.max(1,deadline-Date.now()):binding.timeoutMs,resume:(recovery?this.require(active.chat).nativeThreadId:binding.nativeThreadId) || undefined,prompt:recovery
          ?'Pritha host continuation: '+(result?.errorCode==='provider_tool_identity_mismatch'
            ?'the last completed response requested an undeclared tool. The host rejected that call without executing it and recorded the response usage. Use only tools actually declared in this session; do not invent tool names or namespaces. '
            :'the last completed provider response contained no usable answer or tool call. ')
            +'Continue the saved factory in this same session. Read factory status first, keep the original brief and selected child model, and take the next valid step. Copy explicit requested port, child model and response limits into the proposal. Before scaffold, correct Pritha-owned preparation with factory_propose when status.proposalRevision.available is true; the host retains prior versions and usage. Preserve user-reviewed documents, completed operations and protected evidence; do not restart creation.'
          :[localResume ? null : handoff?.text,text,delivery.prompt,binding.workspace.factorySlug?'Use factory_step for this exact child. Read status first and resume the saved phase; never restart or ask again to approve an accepted document. Read workflowBudget and recommendedBuildBudget from status. Size the build to the work and the available shared allowance. When the host needs an operator decision, end the turn. Progress is available in Task Chat without another model request. For a new local API agent use factory_propose with a complete brief, proposed build limits and product examples; each example.functions lists one-based brief.coreFunctions indexes. The host records Contract and Outcome as Pritha decisions under this creation request; no extra user votes for the standard local proposal. Legacy/custom workflows retain their existing decisions. Use factory_continue for a saved structured proposal. Custom non-API workflows retain init and the low-level tools. Review the saved memory research, call research_decide with your implementation rationale, then scaffold, build and repair. External source checks are optional for the supported local profile: consult primary documentation when it resolves a concrete uncertainty, not a mandatory topic checklist. For a deterministic local HTTP/CLI product set childModelProvider and childModelId to none with no repository adoption. The host supplies operation IDs. Consult continued results before selecting the next step. If you choose external research, read its relevant pages and cite actual passages; never claim an unavailable source was verified. A failed optional source does not prevent research_decide and implementation. Give the verified directory, first-use command and observed output. General workspace tools cannot write factory state. Final operator acceptance remains separate.':''].filter(Boolean).join('\n\n'),
        ...(localResume && handoff?{handoffContext:handoff.text}:{}),
        // The host pins the Voice search intent in this turn's hashed request,
        // including queued/resumed delivery. Never infer it from an assembled prompt.
        searchUserText:binding.origin==='voice'?(typeof attachments.input.voiceSearchText==='string'?attachments.input.voiceSearchText.slice(0,16000):'Do not browse.'):text,
        ...(binding.subject?{factorySubject:binding.subject}:{}),
        images:delivery.images || [],...(delivery.attachmentManifest?{attachmentManifest:delivery.attachmentManifest}:{}),signal:active.controller.signal,
        ...(delivery.hostAttachments?{hostAttachments:delivery.hostAttachments}:{}),
        ...(active.approvals?{hostExecutionContext:{coordinator:this.execution,chatId:active.chat,turnId:active.turnId,lease:active.lease,verifyWorkspaceAccess,...portSelection,...(!reservedAccounting && factoryBudget?{onToolActivity:toolActivity}:{}),...(binding.workspace.factorySlug?{factory:{creationMode:'model-led',slug:binding.workspace.factorySlug,target:binding.workspace.factoryTarget,agentParent:this.options.agentParent,preset:binding.executionConfig,model:binding.modelId,effort:binding.effortId}}:{})},approve:request=>active.approvals.ask(request),cancelPendingApprovals:()=>active.approvals.close()}:{}),
        beforeStart:async proof=>{
          if (verifyWorkspaceAccess) await verifyWorkspaceAccess();
          active.lease.assertOwned();
          if(binding.profileIdentity && binding.profileIdentity!==proof.identity || recovery && active.identity!==proof.identity)throw failure('runtime_identity_mismatch');
          active.identity=proof.identity;
          this.execution.updateIntent(active.key,{processProof:proof.evidence,profileIdentity:proof.identity});
          active.started=true;
        },
        onEvidence:evidence=>this.execution.updateIntent(active.key,{processProof:evidence}),
        onRawChunk:chunk=>appendFileSync(journal,chunk),
        onEvent:event=>this.handleEvent(binding,active,event,attempt),
        beforeRequest:()=>{active.lease.assertOwned();if(active.controller.signal.aborted)throw failure('operator_cancel');factoryBudget?.check();return this.options.beforeRequest?.(binding,active);},
        onProviderRequest:event=>{
          if(event.method==='POST' && (event.path==='/v1/responses' || isLightweightTransport(binding.executionConfig.transport) && event.path==='/v1/chat/completions' || binding.executionConfig.transport==='deepseek-harness' && event.path==='/v1/messages')){
            const row=this.execution.getIntent(active.key),count=(row.providerRequests || 0)+1;
            const observed=event.upstreamAttempted===false || event.usage && event.usageKnown!==false && Number.isSafeInteger(event.usage.inputTokens) && Number.isSafeInteger(event.usage.outputTokens);
            const total={...(row.providerUsage || {inputTokens:0,outputTokens:0,cachedInputTokens:0,reasoningTokens:0,totalTokens:0})};
            if(observed)for(const field of Object.keys(total))total[field]+=Number.isSafeInteger(event.usage?.[field])?event.usage[field]:0;
            this.execution.updateIntent(active.key,{providerRequests:count,providerUsage:total,providerUsageKnown:row.providerUsageKnown!==false && Boolean(observed),
              lastProviderRequest:{status:event.status,upstreamAttempted:event.upstreamAttempted===true,durationMs:event.durationMs,errorCode:event.error?.code || null,
                emptyOutputRetrySafe:event.responseSummary?.emptyOutputRetrySafe===true,rejectedToolRetrySafe:event.responseSummary?.rejectedToolRetrySafe===true,...(event.toolDiagnostic?{toolDiagnostic:event.toolDiagnostic}:{}),
                ...(event.modelDiagnostic?{modelDiagnostic:{requested:publicModelId(event.modelDiagnostic.requested),returned:publicModelId(event.modelDiagnostic.returned)}}:{})}});
          }
          this.options.onProviderRequest?.(binding,active,event);
        },
      });
      if(active.stopping)active.run.stop();
      result=completedResult=await active.run.completion;
      const row=this.connectorId==='neuraldeep' && binding.workspace.factorySlug && !result.ok && ['neuraldeep_empty_response','provider_tool_identity_mismatch'].includes(result.errorCode)
        ?this.execution.getIntent(active.key):null;
      const resumable=row && result.processTreeExited===true
        && result.sessionId && result.sessionId===this.require(active.chat).nativeThreadId
        && result.budget?.usageKnown===true && row.providerUsageKnown===true
        && row.lastProviderRequest?.errorCode===result.errorCode
        && (result.errorCode==='neuraldeep_empty_response'?row.lastProviderRequest.emptyOutputRetrySafe===true:row.lastProviderRequest.rejectedToolRetrySafe===true)
        && !active.stopping && !active.controller.signal.aborted && !this.pendingRequests(active.chat).length
        && recovery<2 && deadline-Date.now()>1000;
      if(!resumable)break;
      active.lease.assertOwned();factoryBudget.check();
      recovery++;
      const recoveries=[...(row.providerRecoveries || []),{attempt:recovery,reason:result.errorCode,at:stamp(),processProof:row.processProof,processTreeExited:true,providerRequests:row.providerRequests}];
      this.execution.updateIntent(active.key,{state:'dispatching',providerRecoveries:recoveries});
      const item=this.registry.putItem(active.chat,active.turnId,{id:'provider_recovery_'+active.turnId+'_'+recovery,kind:'notice',tone:'info',status:'completed',startedAt:stamp(),completedAt:stamp(),
        text:(result.errorCode==='provider_tool_identity_mismatch'?'The model requested an unavailable tool. Pritha blocked that call and is asking the model to use the available tools. ':'The model returned an empty response. ')
          +'Pritha is continuing from the saved step (automatic continuation '+recovery+' of 2).'});
      this.emit(active.chat,'item.completed',{item},{turnId:active.turnId,itemId:item.id});
      appendFileSync(journal,JSON.stringify({type:'pritha.provider_continuation',attempt:recovery,reason:result.errorCode})+'\n');
      active.approvals?.close();
      if(active.capabilities.approvals===true)active.approvals=new ProviderApprovalBroker({coordinator:this.execution,chatId:active.chat,turnId:active.turnId,lease:active.lease,signal:active.controller.signal,emit:()=>this.emit(active.chat,'history.changed',{})});
      active.run=null;active.started=false;
      }
      if(recovery)result={...result,usage:this.execution.getIntent(active.key).providerUsage};
      if(factoryBudget && !reservedAccounting)await nativeUsage(result,false);
      try{await this.options.recordUsage?.(binding,active,result);}catch{this.execution.updateIntent(active.key,{usageRecording:'failed'});}
      await delivery.hostAttachments?.close();await this.cleanupAttachmentDelivery(active.key,result.processTreeExited===true);
      this.finish(active,result);
    }catch(error){
      const exited=completedResult?.processTreeExited===true || error?.processTreeExited===true || (error?.processTreeExited!==false && !active.started && !active.run);
      await delivery?.hostAttachments?.close();await this.cleanupAttachmentDelivery(active.key,exited);
      if (active.handoff && exited && (!active.started && !active.run ||
          ['deepseek-harness','antigravity-cli','grok-build'].includes(binding.executionConfig?.transport) && error.promptNotSent===true)) this.handoffs.notSent(active.chat,active.clientMessageId);
      this.finish(active,{ok:false,errorCode:safeCode(error),processTreeExited:exited});
    }finally{if(journal!==undefined)closeSync(journal);}
  }
  async cleanupAttachmentDelivery(key,exited){
    const row=this.execution.getIntent(key);if(!row?.attachmentDelivery || row.attachmentCleanup==='complete')return;
    let status='preserved';
    if(exited && this.options.attachmentTransport?.cleanup){
      try{status=await this.options.attachmentTransport.cleanup({receipt:row.attachmentDelivery,store:this.options.attachmentStore});}catch{status='recovery_required';}
    }
    this.execution.updateIntent(key,{attachmentCleanup:status});
  }
  handleEvent(binding,active,event,recovery=0){
    if(active.finished)return;
    active.lease.assertOwned();
    if(event.type==='thread.started'){
      if(!active.identity)throw failure('runtime_identity_mismatch');
      this.registry.pinSession(active.chat,event.thread_id,active.identity);
      this.execution.updateIntent(active.key,{state:'running',nativeThreadId:event.thread_id});
    }
    if (active.handoff && this.require(active.chat).nativeThreadId && ['item.started','item.completed'].includes(event.type)
        && ['agent_message','mcp_tool_call'].includes(event.item?.type)) this.handoffs.confirm(active.chat,active.clientMessageId);
    if(['item.started','item.updated','item.completed'].includes(event.type)){
      const normalized=this.options.normalizeEvent?.(active,event,binding);
      if(normalized){
        // The CLI reports a rejected MCP request as a failed tool call. Use the
        // host decision for the exact operation when displaying this handoff.
        const call = event.item;
        if (isWorkspaceSessionClient(binding.clientThreadId) && event.type === 'item.completed' && normalized.item.kind === 'tool'
            && call.server === 'pritha' && validClient(call.arguments?.operation_id)) {
          const receipt = this.execution.getIntent('provider-tool:'+active.turnId+':'+call.arguments.operation_id);
          if (receipt?.chatId === active.chat && receipt.tool === call.tool && receipt.state === 'declined' && receipt.hash === hash([call.tool,call.arguments])) {
            normalized.item = {...normalized.item,status:'declined',summary:'Declined by the operator.'};
            normalized.originalText = 'The operator declined this action.';
          }
        }
        // Native CLI item numbers may restart at zero when the same session is
        // resumed. Keep earlier output instead of overwriting its history item.
        if(recovery){const id='continuation_'+recovery+'_'+normalized.item.id;
          normalized.item={...normalized.item,id,...(normalized.item.message?{message:{...normalized.item.message,id}}:{})};}
        const item=this.registry.putItem(active.chat,active.turnId,normalized.item,normalized.originalText);
        this.emit(active.chat,event.type==='item.updated'?'item.started':event.type,{item},{turnId:active.turnId,itemId:item.id});
        if(event.type==='item.completed' && item.kind==='assistant_message')this.emit(active.chat,'message.completed',{message:item.message},{turnId:active.turnId,itemId:item.id});
      }
    }
  }
  finish(active,result){
    if(active.finished)return;
    active.finished=true;
    const exited=result.processTreeExited===true;
    if (active.handoff && exited && result.sessionId && result.sessionId===this.require(active.chat).nativeThreadId) {
      if (result.ok) this.handoffs.confirm(active.chat,active.clientMessageId);
      else if (['deepseek-harness','antigravity-cli','grok-build'].includes(this.require(active.chat).executionConfig?.transport) && result.promptNotSent===true)
        this.handoffs.notSent(active.chat,active.clientMessageId);
      else if (this.connectorId==='deepseek') {
        // Settle only a single attempt with a matching durable host receipt.
        // A timeout, broken stream or ambiguous process still needs reconciliation.
        const row=this.execution.getIntent(active.key),receipt=row.lastProviderRequest;
        if (row.providerRequests===1 && receipt?.errorCode===result.errorCode) {
          if (receipt.upstreamAttempted===false) this.handoffs.notSent(active.chat,active.clientMessageId);
          else if (['provider_model_identity_mismatch','provider_pending_auth','provider_billing_required','provider_rate_limited'].includes(receipt.errorCode))
            this.handoffs.rejectDelivery(active.chat,active.clientMessageId);
        }
      }
    }
    const status=!exited?'failed':active.stopping || result.errorCode==='operator_cancel'?'interrupted':result.ok?'completed':'failed';
    const code=exited ? result.errorCode || 'provider_runtime_failed' : 'provider_process_exit_unconfirmed';
    // A turn that used up its time is not a provider error (2026-11-16).
    const timeLimit='This turn reached its time limit (Task timeout in Settings) and stopped before its next model request. Everything done so far is saved, including completed factory steps. Send a message in this chat to continue from where it stopped.';
    const factoryMessages={
      provider_input_limit:'This request exceeds the available model context. Use a smaller message or a shorter file window.',
      provider_tool_call_limit:'This turn reached its workspace tool limit. Review its results and send another message to continue.',
      provider_tool_duplicate_call:'The model repeated a tool call ID. The host stopped the turn to keep its operations distinct.',
      provider_response_incomplete:'The model stream ended before it confirmed a complete answer. The received text is saved.',
      provider_output_limit:'The model reached its response limit. The received text is saved.',
      acp_reconciliation_required:'The harness did not confirm the end of this turn. Its history and host tool receipts are available for reconciliation.',
      acp_handoff_required:'The saved harness session could not be restored. Return to the previous session or start a new segment with selected context.',
      provider_iteration_deadline:timeLimit,iteration_deadline:timeLimit,job_deadline:timeLimit,
      factory_attempt_active:'An earlier creation attempt is still running or awaiting reconciliation. Open its chat and stop or finish that attempt before continuing here.',
      factory_attempt_moved:'This unfinished creation has continued in a newer chat. Open that chat to continue; its history and total usage are preserved.',
      factory_attempt_recovery_required:'This name already has saved creation work. Continue in the original agent chat, or choose a new name for a separate agent.',
      factory_budget_identity:'The saved creation belongs to another chat. Pritha preserved it. Continue in that chat or choose a new agent name; this is not a provider outage or an exhausted token budget.',
      factory_token_budget_exhausted:'The shared creation budget has been used. Saved work is preserved; extend the task budget to continue.',
      factory_time_budget_exhausted:'The agreed active creation time has been used. Saved work is preserved; extend the task time to continue.',
      provider_usage_unconfirmed:'The request ended before its token usage could be confirmed. Pritha preserved the chat and its completed steps; automatic requests are paused until the usage record is reconciled. This is not an exhausted token budget.',
      provider_tool_identity_mismatch:'The model requested a tool that is not available in this session. Pritha blocked that call without executing it. '
        +(this.execution.getIntent(active.key).providerRecoveries?.length===2?'Two automatic continuations did not resolve the problem. ':'')
        +'The saved factory and document approvals are preserved. Continue here to retry with the declared tools.',
      neuraldeep_empty_response:'The model completed a request without a usable answer or tool call. '
        +(code==='neuraldeep_empty_response' && this.execution.getIntent(active.key).providerRecoveries?.length===2?'Two automatic continuations also returned empty output. ':'')
        +'Pritha preserved this chat and its completed steps. Continue here to retry, or choose a stronger model for a new agent.',
    };
    const error=status==='failed'?{code,message:exited?(factoryMessages[code] || (code==='provider_native_login_required'?'Claude Code needs you to sign in again. Open Settings → Providers → Claude Code → Local CLI session, complete sign-in, then continue this chat.':code==='neuraldeep_model_identity_mismatch'?identityMismatchMessage(this.execution.getIntent(active.key).lastProviderRequest?.modelDiagnostic):'The provider task stopped with an error. Its history has been saved.')):'Process exit is unconfirmed. This workspace remains reserved; the request will not repeat automatically.'}:null;
    const binding=this.require(active.chat);
    const factory=status==='completed' && binding.workspace.factorySlug
      ? factoryDraftReceipt({root:this.root,stateRoot:this.stateRoot,agentParent:this.options.agentParent,slug:binding.workspace.factorySlug,chatId:binding.chatId,connectorId:this.connectorId}) : undefined;
    this.registry.updateTurn(active.chat,active.turnId,row=>({...row,status,error,completedAt:stamp(),usage:result.usage || null,...(factory?{factoryDraftReceipt:factory}:{})}));
    const settled=exited && !result.deliveryUnconfirmed;
    this.registry.mutate(active.chat,row=>({...row,lastStatus:settled?'idle':'system_error',updatedAt:stamp()}));
    this.execution.updateIntent(active.key,{state:settled?status:'unknown',exitConfirmed:exited,errorCode:error?.code || null,
      ...(result.deliveryUnconfirmed?{acpTurnUnconfirmed:true}:{})});
    active.approvals?.close();active.cleanup?.();this.active.delete(active.chat);
    if(exited)active.lease.release();
    this.emit(active.chat,'turn.'+status,{turn:providerTurnView(this.registry.turn(active.chat,active.turnId))},{turnId:active.turnId});
    this.scheduleQueues();
  }
  controlOwned(active,input){
    if(active.finished || input.expectedTurnId!==active.turnId)throw failure('control_turn_changed');
    if(input.action!=='interrupt')throw failure('control_unsupported','This transport cannot steer an active turn.',422);
    active.stopping=true;active.controller.abort();active.run?.stop();
    return {status:'requested',action:input.action};
  }
  async control(chat,input){
    this.require(chat);
    if(!validClient(input.clientMessageId) || !['steer','interrupt'].includes(input.action) || !input.expectedTurnId)throw failure('invalid_request','Exact turn and control identifiers are required.',400);
    const key='provider-control:'+chat+':'+input.clientMessageId;
    this.execution.reserveIntent(key,hash(input),{kind:input.action,chatId:chat,connectorId:this.connectorId});
    return this.execution.withMutation('provider-controls:'+chat,async()=>{
      const row=this.execution.getIntent(key);
      if(row.state==='confirmed')return {status:'requested',action:input.action,replayed:true};
      if(!['reserved','not_dispatched'].includes(row.state))throw failure('control_delivery_unknown');
      const view=executionChannelView(this.execution,channelKey(chat));
      if(!view || view.turnId!==input.expectedTurnId)throw failure('control_turn_changed','The selected turn ended or its owner is unavailable.');
      if(input.action==='steer' && !view.steer)throw failure('control_unsupported','This transport cannot steer an active turn. Queue the draft or stop this turn first.',422);
      this.execution.updateIntent(key,{state:'dispatching'},row.revision);
      try{await callExecutionChannel(this.execution,channelKey(chat),input);this.execution.updateIntent(key,{state:'confirmed'});return {status:'requested',action:input.action,replayed:false};}
      catch(error){this.execution.updateIntent(key,{state:'unknown'});throw failure('control_delivery_unknown','The owner did not confirm this control. It will not be repeated.');}
    });
  }
  reconcileHandoffTools(chat) {
    if (!isWorkspaceSessionClient(this.require(chat).clientThreadId)) return;
    const rows=this.execution.listIntents({kind:'provider-tool',chatId:chat,states:['unknown','running'],limit:1000});
    for (const row of rows) {
      const [parent]=this.execution.listIntents({kind:'turn',chatId:chat,turnId:row.turnId,states:['completed','interrupted','failed'],limit:1});
      if (parent?.exitConfirmed!==true) continue;
      const receipt=settledHandoffTool({stateRoot:this.stateRoot,privateRoot:path.join(this.privateRoot,this.connectorId),connectorId:this.connectorId,cwd:this.require(chat).workspacePath},row);
      if (receipt) {
        this.execution.updateIntent('provider-tool:'+row.turnId+':'+row.operationId,receipt,row.revision);
        this.handoffs?.confirm(chat,parent.clientMessageId);
      }
    }
  }
  async reconcile(chat){
    this.require(chat);if(this.active.has(chat))return;
    return this.execution.withMutation('provider-reconcile:'+chat,async()=>{
    const row=this.activeIntent(chat);if(!row){this.reconcileHandoffTools(chat);return;}
    let exited=false;
    try{exited=Boolean(row.processProof && (this.options.proveExit || providerProcessTreesExited)(row.processProof));}catch{/* Unknown coverage cannot release resources. */}
    if(!exited){
      if(!executionChannelView(this.execution,channelKey(chat)) && Date.now()-Date.parse(row.updatedAt)>5000){expireProviderRequests(this.execution,chat,row.turnId);if(row.state!=='unknown')this.execution.updateIntent(turnKey(chat,row.clientMessageId),{state:'unknown'});}
      return;
    }
    const acpTransport=this.require(chat).executionConfig?.transport;
    if(['deepseek-harness','antigravity-cli','grok-build'].includes(acpTransport)) {
      if(row.acpTurnUnconfirmed && row.exitConfirmed) { this.execution.reconcileRelease(row.owner,row.generation); return; }
      const saved=readAcpTurn({root:this.root,stateRoot:this.stateRoot,chatId:chat,segmentId:acpTransport,turnId:row.turnId});
      if(row.acpTurnUnconfirmed || saved?.state==='awaiting_receipt'){
        expireProviderRequests(this.execution,chat,row.turnId);
        this.registry.updateTurn(chat,row.turnId,turn=>({...turn,status:'failed',completedAt:stamp(),
          error:{code:'acp_reconciliation_required',message:'The harness ended before its turn receipt was confirmed.'}}));
        this.registry.mutate(chat,binding=>({...binding,lastStatus:'system_error',updatedAt:stamp()}));
        this.execution.updateIntent(turnKey(chat,row.clientMessageId),{state:'unknown',acpTurnUnconfirmed:true,exitConfirmed:true});
        this.execution.reconcileRelease(row.owner,row.generation);
        return;
      }
    }
    await this.cleanupAttachmentDelivery(turnKey(chat,row.clientMessageId),true);
    expireProviderRequests(this.execution,chat,row.turnId);
    this.registry.updateTurn(chat,row.turnId,turn=>({...turn,status:'interrupted',completedAt:stamp(),error:{code:'provider_owner_restarted',message:'The previous execution owner ended. Its output is preserved; continue explicitly when ready.'}}));
    this.registry.mutate(chat,binding=>({...binding,lastStatus:'idle',updatedAt:stamp()}));
    this.execution.updateIntent(turnKey(chat,row.clientMessageId),{state:'interrupted',exitConfirmed:true,recoveredAt:stamp()});
    this.execution.reconcileRelease(row.owner,row.generation);
    this.reconcileHandoffTools(chat);
    this.emit(chat,'turn.interrupted',{turn:providerTurnView(this.registry.turn(chat,row.turnId))},{turnId:row.turnId});
    });
  }
  queuedRows(chat){return this.execution.listIntents({kind:'provider-queued-message',states:waitingStates,limit:1000}).filter(row=>row.chatId===chat);}
  async queued(chat){
    this.require(chat);
    return Promise.all(this.queuedRows(chat).map(async row=>{
      const ids=row.input.attachments || [],saved=row.attachmentReceipt?.version===1?row.attachmentReceipt.originals:null;
      const files=await Promise.all(ids.map(async(id,index)=>{
        try{
          if(!this.options.attachmentStore || !saved || saved.length!==ids.length)return null;
          const {view,sha256}=await this.options.attachmentStore.resolve(id);
          return JSON.stringify({...view,sha256})===JSON.stringify(saved[index])?view:null;
        }catch{return null;}
      }));
      return {id:row.id,revision:row.revision,state:row.state,text:row.input.input[0].text,clientMessageId:row.input.clientMessageId,createdAt:row.createdAt,reason:row.reason || (row.predecessorKey===CAPACITY_WAIT?'waiting_for_capacity':null),
        attachments:files.filter(Boolean),attachmentsUnavailable:files.some(file=>!file)};
    }));
  }
  async enqueue(chat,input,{waitForCapacity=false}={}){
    if(Object.hasOwn(input || {},'factoryAction'))throw failure('factory_control_queue_denied','Run an agent action after the current turn completes.',400);
    return this.execution.withMutation('provider-admission:'+chat,async()=>{
      const binding=this.require(chat);this.validateTurn(binding,input);
      const key=queueKey(chat,input.clientMessageId),prior=this.execution.getIntent(key);
      if(!prior){
        const tail=this.queuedRows(chat).at(-1),direct=this.activeIntent(chat);
        if(!tail && !direct && !waitForCapacity)throw failure('queue_target_ended','The preceding task ended. Send this draft as a new turn.');
        // With nothing to follow in this chat, the message waits only for a free task slot.
        const predecessorKey=tail?turnKey(chat,tail.input.clientMessageId):direct?turnKey(chat,direct.clientMessageId):CAPACITY_WAIT;
        const attachments=await this.attachmentInput(binding,input,{phase:'queue',retain:true});
        this.execution.reserveIntent(key,hash(input),{kind:'provider-queued-message',connectorId:this.connectorId,chatId:chat,input,predecessorKey,...(attachments.files.length?{attachmentReceipt:attachments.receipt}:{})},{initialState:'queued',limit:{max:128,scopeField:'chatId',scopeMax:16,states:waitingStates}});
      }else if(prior.hash!==hash(input))throw failure('idempotency_conflict');
      this.changed(chat);this.scheduleQueues();return this.queued(chat);
    });
  }
  async cancelQueued(chat,id,revision){
    this.require(chat);const row=this.execution.getIntentById(id);
    if(!row || row.kind!=='provider-queued-message' || row.chatId!==chat)throw failure('queue_not_found','Queued message was not found.',404);
    if(row.state!=='cancelled'){
      if(!['queued','blocked'].includes(row.state))throw failure('queue_already_dispatching','This message has reached dispatch. Stop its exact turn instead.');
      this.execution.updateIntent(queueKey(chat,row.input.clientMessageId),{state:'cancelled'},revision);
      this.emit(chat,'history.changed',{cancelledClientMessageId:row.input.clientMessageId});
    }
    return this.queued(chat);
  }
  scheduleQueues(){
    if(this.stopped || this.queueTimer)return;
    this.queueTimer=setTimeout(async()=>{
      this.queueTimer=null;
      try{
        const rows=this.execution.listIntents({kind:'provider-queued-message',states:['queued'],limit:1000}).filter(row=>row.connectorId===this.connectorId);
        for(const chat of [...new Set(rows.map(row=>row.chatId))].slice(0,8))await this.drainQueue(chat);
        if(rows.length)this.scheduleQueues();
      }catch{this.scheduleQueues();}
    },500);this.queueTimer.unref?.();
  }
  async drainQueue(chat){
    return this.execution.withMutation('provider-queue-drain:'+chat,async()=>{
      const row=this.queuedRows(chat).find(item=>item.state==='queued');if(!row)return;
      let key=row.predecessorKey,predecessor=key===CAPACITY_WAIT?null:this.execution.getIntent(key);
      for(let depth=0;key!==CAPACITY_WAIT && !predecessor && depth<32;depth++){
        const cancelled=this.execution.getIntent('provider-queued:'+key.slice(5));
        if(cancelled?.state!=='cancelled')break;
        key=cancelled.predecessorKey;predecessor=key===CAPACITY_WAIT?null:this.execution.getIntent(key);
      }
      const waitsForCapacity=key===CAPACITY_WAIT;
      if((!waitsForCapacity && predecessor?.state!=='completed') || this.require(chat).archived)return;
      if(waitsForCapacity && this.execution.capacityFull())return;
      const queuedKey=queueKey(chat,row.input.clientMessageId);
      this.execution.updateIntent(queuedKey,{state:'dispatching'},row.revision);
      try{await this.start(chat,row.input,{fromQueue:queuedKey});this.execution.updateIntent(queuedKey,{state:'delivered'});}
      catch(error){const code=safeCode(error);this.execution.updateIntent(queuedKey,{state:['turn_active','capacity_full','provider_slots_full','workspace_busy','execution_draining','execution_metadata_busy'].includes(code)?'queued':code==='fallback_confirmation_required'?'unknown':'blocked',reason:code});}
      this.changed(chat);
    });
  }
  changed(chat){this.execution.appendEvent({chatId:chat,connectorId:this.connectorId});}
  pendingRequests(chat){this.require(chat);return pendingProviderRequests(this.execution,chat);}
  async answerRequest(chat,input){
    this.require(chat);const result=await answerProviderRequest(this.execution,chat,input);
    if(result.resumeRequired){
      const continuation={clientMessageId:'document_'+input.requestId,input:[{type:'text',text:'Continue this agent factory after the recorded document approval. Read factory status, apply the exact saved decision, and continue within the accepted Contract and Outcome. Do not ask again for an unchanged approved document.'}]};
      try{await this.start(chat,continuation);}catch(error){
        if(error.code==='turn_active' || error.code==='queue_waiting')await this.enqueue(chat,continuation);else if(['capacity_full','provider_slots_full'].includes(error.code))await this.enqueue(chat,continuation,{waitForCapacity:true});else throw error;
      }
    }
    return result;
  }
  emit(chat,event,payload={},refs={}){const record=this.registry.appendEvent(chat,event,payload,refs);this.changed(chat);return record;}
  subscribe(chat,send,close=null){
    this.require(chat);let cursor=this.registry.latestEventId(chat) || this.emit(chat,'connection.ready',{}).data.eventId,closed=false;
    const timer=setInterval(()=>{
      if(closed)return;
      try{
        const page=this.registry.eventsAfter(chat,cursor);
        if(page.reset){const reset=this.emit(chat,'stream.reset',{reason:'cursor_expired',refresh:true});cursor=reset.data.eventId;send(reset);return;}
        for(const event of page.events){cursor=event.data.eventId;send(event);}
      }catch{cleanup();close?.();}
    },250);timer.unref?.();
    const cleanup=()=>{closed=true;clearInterval(timer);this.subscribers.delete(cleanup);};this.subscribers.set(cleanup,close);return cleanup;
  }
  async dispose(){
    this.stopped=true;clearTimeout(this.queueTimer);
    for(const [cleanup,close] of this.subscribers){cleanup();close?.();}
    const active=[...this.active.values()];
    for(const item of active){item.stopping=true;item.controller.abort();item.run?.stop();}
    await Promise.all(active.map(item=>item.completion));
    this._registry?.close();this._execution?.close();
  }
}
