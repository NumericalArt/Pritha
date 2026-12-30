import { createHash } from 'node:crypto';
import { contextSelection, conversationId, conversationText, isWorkspaceSessionClient, sessionTransport, taskNeeds, workspaceSessionRoute, type Conversation, type SessionTransition, type WorkspaceTransition, type WorkspaceRoute, type TaskSession, type TaskConversations, type TransitionInput, type TransitionPreview } from "../../../../../scripts/lib/task-conversations.mjs";
import {handoffWorkspaceVersion,type TaskWorkspace} from "../../../../../scripts/lib/task-workspace.mjs";
import {inspectBranchFiles,verifyBranchCopy,type BranchFiles,type BranchMode} from "../../../../../scripts/lib/task-branch-workspace.mjs";
import type {BranchAnchor} from "../../../../../scripts/lib/task-conversations.mjs";
import type { ProviderThreadRouting } from "../../../../../scripts/lib/provider-thread-routing.mjs";
import { ChatHistoryError } from "../../../../../scripts/neuraldeep/chat-history-store.mjs";
import { captureSession } from "./conversation-history";
import {CodexChatGatewayError} from './native-gateway';
import type { TaskChatBackend, TaskChatBackendDriver } from "./driver-types";
import type { ChatEventRecord, ThreadDetail, ThreadSummary, TurnPage } from "./types";
import { isProviderConnectorId, isTaskChatTransport, DIRECT_CHAT_TRANSPORT, type ProviderConnectorId } from "../settings/provider-profile";

type Lookup = (connector: ProviderConnectorId) => TaskChatBackendDriver;
type BranchRequest={chatId:string;review:BranchFiles;files:string[];anchor?:BranchAnchor};
const streamUrl = (chat: string) => "/api/codex-chat/v1/threads/" + encodeURIComponent(chat) + "/events";
const reject = (code:string,message:string):never => { throw new ChatHistoryError(code,message); };

const supportsTransport = (connector:string,transport:string) => isTaskChatTransport(connector,transport) && transport!==DIRECT_CHAT_TRANSPORT;
const validModel = (id:unknown) => typeof id==='string' && /^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,199}$/.test(id);
const validId = (id:unknown) => typeof id==='string' && /^[A-Za-z0-9_-]{8,128}$/.test(id);
function validWorkspaceChoice(choice:{mode:BranchMode;files:string[]}) {
  return ['shared','clean','selected'].includes(choice.mode) && Array.isArray(choice.files) && (choice.mode==='selected' || !choice.files.length) &&
    choice.files.length<=256 && new Set(choice.files).size===choice.files.length && choice.files.every(f=>typeof f==='string' && f.length>0 && f.length<=1024);
}
const messageKey=(id:unknown)=>typeof id==='string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(id);
function validBranch(input:TransitionInput) {
  const b=input.branch;
  return b===undefined || Boolean(b && !input.recovery && Object.keys(b).every(k=>['turnId','messageId','headerItemId','mode','files'].includes(k))
    && (b.headerItemId===undefined || b.messageId===null && messageKey(b.headerItemId))
    && messageKey(b.turnId) && (b.messageId===null || messageKey(b.messageId)) && validWorkspaceChoice(b));
}
function validRecovery(input:TransitionInput) {
  const choice=input.recovery;
  if(choice===undefined)return true;
  if(!choice || !Number.isSafeInteger(choice.missingRevision) || choice.missingRevision<1 || choice.missingRevision>=input.revision)return false;
  if(choice.action==='replace')return Object.keys(choice).length===2 && input.route.connectorId==='codex';
  return choice.action==='branch' && Object.keys(choice).every(k=>['action','missingRevision','mode','files'].includes(k)) && validWorkspaceChoice(choice);
}
function validReview(input:TransitionInput) {
  if (!input || !validId(input.id) || !Number.isSafeInteger(input.revision) || input.revision<1 || !isProviderConnectorId(input.route?.connectorId) ||
      !supportsTransport(input.route.connectorId,input.route.transport) || !validModel(input.route.modelId) || !input.context ||
      Object.keys(input.route).some(k=>!['connectorId','transport','modelId'].includes(k)) ||
      Object.keys(input).some(k=>!['id','revision','route','context','excluded','needs','recovery','branch'].includes(k)) || !validRecovery(input) || !validBranch(input) ||
      input.excluded!==undefined && (!Array.isArray(input.excluded) || input.excluded.length>2048 || input.context.messages!=='visible' ||
        input.excluded.some(id=>typeof id!=='string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(id))))
    throw new ChatHistoryError('invalid_request','Choose a supported workspace route and context.',400);
  contextSelection(input.context);
  taskNeeds(input.needs);
}
const stale=()=>reject('context_review_conflict','The thread, workspace, destination or context changed. Review the current selection before confirming.');

function workspaceRoute(source:TaskSession, connector:string, transport?:WorkspaceRoute['transport'],modelId?:string):WorkspaceRoute|undefined {
  if (transport !== undefined && !supportsTransport(connector,transport))
    reject('invalid_request','Choose a supported transport for this provider.');
  if (transport && modelId) {
    const sameModel=connector==='deepseek' && source.connectorId===connector && source.modelId===modelId;
    return {transport,modelId,...(sameModel && source.connectionIdentity ? {connectionIdentity:source.connectionIdentity} : {})};
  }
  if (connector === 'cursor') return {transport:'grok-build'};
  if (connector === 'google') return {transport:'antigravity-cli'};
  if (source.connectorId !== 'deepseek' || connector !== 'deepseek')
    return transport === 'deepseek-harness' || transport === 'codex-cli' ? {transport} : undefined;
  const selected = transport === 'deepseek-harness' ? 'deepseek-harness' : 'codex-cli';
  if (!source.nativeId || !source.connectionIdentity || source.transport === (selected === 'deepseek-harness' ? 'acp' : 'exec_resume'))
    reject('conversation_session_mismatch','Choose the other DeepSeek transport from a verified model session.');
  return {transport:selected,modelId:source.modelId,connectionIdentity:source.connectionIdentity};
}

function idle(detail: ThreadDetail, missing=false) {
  if (!missing && detail.history && detail.history.state !== "available") reject("conversation_history_gap","The original history must be available before switching sessions.");
  if (detail.thread.origin !== "chat" || detail.thread.group !== "my_chats" || detail.thread.archived || detail.factoryControl?.available || detail.voiceWorkflow) {
    reject("conversation_scope_unavailable","Choose an open Task Chat with an independent workspace for this session transition.");
  }
  if (detail.activeTurnId || detail.controls || detail.pendingRequests.length || detail.queued?.length || detail.thread.activeFlags.length
      || detail.thread.status === "active" || (!missing && detail.continuationState !== "continuation_enabled")) {
    reject("conversation_session_busy","Resolve the active turn, queued messages and requests before switching sessions.");
  }
}

export function conversationSummary(original: ThreadSummary, live: ThreadSummary): ThreadSummary {
  return {...live,chatId:original.chatId,title:conversationText(original.title),createdAt:original.createdAt,group:original.group,
    origin:original.origin,subject:original.subject,pinned:original.pinned,archived:original.archived,
    status:original.archived ? "archived" : live.status,
    preview:conversationText(live.preview || original.preview),updatedAt:live.updatedAt > original.updatedAt ? live.updatedAt : original.updatedAt,
    historyKind:"mirrored",taskLinks:[...new Map([...original.taskLinks,...live.taskLinks].map(link=>[link.taskId,link])).values()]};
}

export class ConversationRuntime {
  private syncing = new Map<string,Promise<void>>();
  private listeners = new Map<string,Set<{revision:number;reset:()=>void}>>();
  private watchers = new Map<string,() => void>();
  constructor(readonly store:TaskConversations, private routes:ProviderThreadRouting, private driver:Lookup) {}

  legacy(chat: string) {
    const namespace = /^chat_([a-z0-9]+)_[A-Za-z0-9_-]+$/.exec(chat)?.[1];
    if (namespace && isProviderConnectorId(namespace)) return this.driver(namespace);
    if (/^chat_[A-Za-z0-9]+$/.test(chat)) return this.driver("codex");
    throw new ChatHistoryError("thread_not_found","Task Chat was not found.",404);
  }
  state(chat: string) {
    const owner = this.store.owner(chat);
    if (owner && owner !== chat) reject("conversation_session_internal","Open the original Task Chat link to continue this conversation.");
    return owner ? this.store.active(chat) : null;
  }

  private async savedDestination(chat:string,saved:TaskSession,workspace:TaskWorkspace) {
    const backend=this.driver(saved.connectorId).backend;
    this.store.handoffs.assertSettled(saved.chatId);
    // A read failure alone does not establish a lost session. Verify the original
    // account and worktree, then ask the native runtime to resume this exact ID.
    const before=await backend.threadDetail(saved.chatId);
    const verifyResume=before.history?.code==='native_thread_missing' || before.history?.code==='history_format_unsupported';
    if(before.history?.code && !verifyResume)
      throw new ChatHistoryError(before.history.code,'The saved session could not be verified. Reconnect and retry.',503);
    idle(before,verifyResume);
    let ownership:TaskWorkspace;
    try {ownership=await backend.workspaceForHandoff(saved.chatId,saved.connectorId==='codex',{session:saved,workspace},workspace.mode==='read-only');}
    catch(error){
      if(saved.connectorId==='codex' && (error as {code?:string}).code==='native_session_unrestorable')return false;
      throw error;
    }
    if(ownership.id!==workspace.id || ownership.cwd!==workspace.cwd || ownership.branch!==workspace.branch)return stale();
    this.store.verifyDestination(chat,await backend.taskSession(saved.chatId));
    if(before.history?.code)idle(await backend.threadDetail(saved.chatId));
    return true;
  }

  private async inspectSwitch(chat:string,input:TransitionInput,source:TaskSession,workspace:TaskWorkspace,offset=0,sourceId?:string,showPacket=false) {
    this.store.assertRecoverySettled(chat,input.id);
    const active=this.state(chat), revision=active?.revision || 1;
    if (revision!==input.revision || (active?.session.chatId || chat)!==source.chatId) return stale();
    const route=input.route, backend=this.driver(source.connectorId).backend;
    const textOnly=workspace.mode==='read-only';
    if (textOnly && (input.branch || input.recovery || input.context.commandResults || input.context.workspaceObservations))
      reject('workspace_handoff_read_only','This read-only thread can transfer selected dialogue only. Clear command results and workspace observations.');
    if (!input.branch && input.recovery?.action!=='branch' && source.connectorId===route.connectorId && sessionTransport(source)===route.transport && source.modelId===route.modelId)
      reject('conversation_same_session','Choose a different provider, transport or model.');
    const detail=await backend.threadDetail(source.chatId);
    idle(detail);
    this.store.handoffs.assertSettled(source.chatId);
    this.store.beginImport(chat,source,active?.summary || detail.thread);
    await captureSession(this.store,backend,chat,revision,source.chatId,source.connectorId==='codex','seal');
    const sessions=this.store.savedSessions(chat),choice=input.recovery;
    const saved=choice || input.branch?undefined:sessions.find(s=>s.connectorId===route.connectorId && sessionTransport(s)===route.transport && s.modelId===route.modelId);
    if (textOnly && !(route.connectorId==='neuraldeep' && route.transport==='codex-cli' ||
        saved && route.connectorId==='codex' && route.transport==='codex-app-server'))
      reject('provider_scope_unavailable','Choose NeuralDeep over Codex CLI or return to the saved Codex session for a text-only handoff.');
    const targetBackend=this.driver(route.connectorId).backend;
    const targetId=saved?.chatId || workspaceSessionRoute(chat,input.id,route.connectorId,route.transport).chatId;
    if(saved && !await this.savedDestination(chat,saved,workspace)){
      if (textOnly) reject('native_session_unrestorable','The original read-only Codex session could not be restored. You can continue in this thread with NeuralDeep.');
      const segment=this.store.segments(chat).reverse().find(row=>row.session===saved.chatId);
      if(!segment)return stale();
      throw new CodexChatGatewayError('codex_recovery_available','The saved Codex session cannot be restored. Choose how to continue with the verified thread history.',409,false,
        {missingRevision:segment.revision,...this.store.recoveryEvidence(chat,source.chatId)});
    }
    if(choice){
      const segment=this.store.segments(chat).find(s=>s.revision===choice.missingRevision);
      const lost=sessions.find(s=>s.chatId===segment?.session && s.connectorId==='codex');
      if(!lost || !active || lost.chatId===source.chatId ||
         choice.action==='replace' && (lost.modelId!==route.modelId || sessionTransport(lost)!==route.transport) ||
         await this.savedDestination(chat,lost,workspace))return stale();
    }
    const point=input.branch && this.store.branchPoint(chat,input.branch);
    const branchChoice=input.branch || (choice?.action==='branch'?choice:undefined);
    const branch=branchChoice && await inspectBranchFiles(workspace,branchChoice.mode,branchChoice.files);
    const [profile,folder]=await Promise.all([targetBackend.reviewWorkspaceRoute(route,saved?.chatId,textOnly),handoffWorkspaceVersion(workspace)]);
    const inspected=await this.store.handoffs.inspectSelection({chat,id:input.id,revision,target:{...route,chatId:targetId},
      project:source.consentProjectVerified?source.project:null,context:input.context,excluded:input.excluded,offset,sourceId,showPacket,costs:profile,needs:input.needs,resumes:Boolean(saved),point,textOnly});
    const version=createHash('sha256').update(JSON.stringify([chat,input.id,revision,source.chatId,source.modelId,source.nativeId,source.account,source.connectionIdentity,
      saved?.nativeId,saved?.account,saved?.storage,saved?.connectionIdentity,
      route.connectorId,route.transport,route.modelId,targetId,profile,folder.version,inspected.history,inspected.selection,
      inspected.view.direct,inspected.view.policy,inspected.plan?.key,taskNeeds(input.needs),inspected.fit,...(choice?[choice,branch]:[]),...(point?[input.branch,point,branch]:[])])).digest('hex');
    const preview={id:input.id,version,revision,current:{connectorId:source.connectorId,transport:sessionTransport(source),modelId:source.modelId},
      destination:route,resumes:Boolean(saved),...(branch?{branch}:{}),...(point?{branchPoint:{turnId:point.turnId,messageId:point.messageId,role:point.role,preview:point.preview}}:{}),
      workspace:{branch:folder.branch,changedFiles:folder.changedFiles,...(textOnly?{textOnly:true}:{})},permissions:profile.permissions,billing:profile.billing,context:inspected.view,fit:inspected.fit};
    return {preview,profile,selection:inspected.selection,plan:inspected.plan,destination:{...route,...(saved?{chatId:targetId}:{})}};
  }

  private lockedReview(chat:string,input:TransitionInput,offset=0,sourceId?:string,showPacket=false) {
    return this.routes.withBindings(['chat:'+chat],true,async()=>{
      this.store.assertSwitchAdmission(chat,input.id);
      const active=this.state(chat), driver=active?this.driver(active.session.connectorId):this.legacy(chat);
      if (active?.summary.archived) reject('conversation_archived','Unarchive this conversation before switching.');
      const source=await driver.backend.taskSession(active?.session.chatId || chat);
      if (active) this.store.verifyActive(chat,active.revision,source);
      const workspace=await driver.backend.workspaceForHandoff(source.chatId,false,undefined,!input.branch && !input.recovery);
      const release=driver.backend.holdTaskSession(source,workspace);
      try {return await this.inspectSwitch(chat,input,source,workspace,offset,sourceId,showPacket);}
      finally {release();}
    });
  }

  async previewSwitch(chat:string,input:TransitionInput,offset=0,sourceId?:string,showPacket=false):Promise<TransitionPreview> {
    validReview(input);
    if (sourceId!==undefined && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(sourceId)) throw new ChatHistoryError('invalid_request','Choose a message from this preview.',400);
    const {preview,plan,profile}=await this.lockedReview(chat,input,offset,sourceId,showPacket);
    const expires=this.store.handoffs.saveReview(chat,input.id,preview.version,input,plan?.key ?? null,preview.fit,profile);
    return {...preview,expires};
  }
  switchStatus(chat:string,id:string) {
    this.state(chat);
    if (!validId(id)) throw new ChatHistoryError('invalid_request','Invalid switch ID.',400);
    const row=this.store.handoffs.reviewRecord(chat,id);
    if (!row) throw new ChatHistoryError('thread_transition_missing','This switch was not found in this thread.',404);
    const recoveryPending=Boolean(!row.receipt && row.attempt==='preparing' && (row.request.recovery || row.request.branch));
    return {state:row.receipt?'committed':recoveryPending?'reserved':row.expires<=Date.now()?'expired':row.attempt?'reserved':'reviewed',receipt:row.receipt,
      ...(recoveryPending?{recoveryPending:true}:{})};
  }
  private reviewedInput(chat:string,id:string,version:string) {
    if (!validId(id) || typeof version!=='string' || !/^[a-f0-9]{64}$/.test(version)) throw new ChatHistoryError('invalid_request','A reviewed switch and version are required.',400);
    this.state(chat);
    const row=this.store.handoffs.reviewRecord(chat,id);
    if (!row || row.version!==version || !row.receipt && !(row.attempt && (row.request.recovery || row.request.branch)) && row.expires<=Date.now()) return stale();
    return row;
  }
  async prepareSwitchSummary(chat:string,id:string,version:string,approval?:string) {
    const row=this.reviewedInput(chat,id,version);
    if (row.receipt) return stale();
    const {preview,plan}=await this.lockedReview(chat,row.request);
    if (preview.version!==version) return stale();
    if (preview.fit.status==='blocked') reject('task_route_incompatible','Resolve the task compatibility issues before preparing a summary.');
    if (!plan) return stale();
    const current=()=>{
      this.store.assertSwitchAdmission(chat,id);
      const saved=this.reviewedInput(chat,id,version);
      return !saved.receipt && (this.state(chat)?.revision || 1)===row.request.revision && saved.summary===plan.key ? plan.key : undefined;
    };
    try {await this.store.handoffs.prepareReviewedSummary(plan,current,approval);}
    catch(error){if ((error as {code?:string}).code!=='context_confirmation_required') throw error;}
    return this.previewSwitch(chat,row.request);
  }
  async commitSwitch(chat:string,id:string,version:string,acceptLimitations?:string) {
    const row=this.reviewedInput(chat,id,version);
    if (row.receipt) return row.receipt;
    try {
      const checked=await this.lockedReview(chat,row.request);
      if (checked.preview.version!==version) return stale();
      if (checked.preview.fit.status==='blocked')reject('task_route_incompatible','This destination cannot complete a required part of the task. Review the destination or the next step.');
      if (!checked.preview.context.direct && checked.preview.context.summary?.state!=='ready')
        reject('context_confirmation_required','Prepare the reviewed summary or select fewer messages.');
      if (checked.preview.fit.status==='review' && acceptLimitations!==version && !((row.request.recovery || row.request.branch) && row.attempt==='preparing'))
        reject('task_route_review_required','Review and acknowledge the limitations for this destination before switching.');
      const request={transitionId:id,expectedRevision:row.request.revision,destination:checked.destination,context:checked.selection};
      const choice=row.request.recovery;
      const branchChoice=row.request.branch || (choice?.action==='branch'?choice:undefined);
      const branch=branchChoice && checked.preview.branch ? {
        chatId:'chat_branch'+createHash('sha256').update(JSON.stringify([chat,id])).digest('hex').slice(0,32),
        review:checked.preview.branch,files:branchChoice.files,anchor:row.request.branch
      }:undefined;
      return await this.switchSession(chat,request as WorkspaceTransition,async(source,workspace,target)=>{
        this.reviewedInput(chat,id,version);
        const latest=await this.inspectSwitch(chat,row.request,source,workspace);
        if (latest.preview.version!==version) stale();
        if (target && !latest.preview.resumes) {
          const bound=await this.driver(target.connectorId).backend.reviewWorkspaceRoute(row.request.route,target.chatId,workspace.mode==='read-only');
          if (bound.identity!==latest.profile.identity || bound.billing!==latest.profile.billing ||
              JSON.stringify(bound.task)!==JSON.stringify(latest.profile.task) || bound.contextTokens!==latest.profile.contextTokens ||
              bound.outputTokens!==latest.profile.outputTokens) stale();
        }
      },branch);
    } catch(error) {
      const saved=this.store.handoffs.reviewRecord(chat,id);
      if (saved?.version===version && saved.receipt) return saved.receipt;
      throw error;
    }
  }

  async previewWorkspaceHandoff(chat:string, connectorId:string='neuraldeep', transport?:string) {
    if (connectorId !== 'neuraldeep' && connectorId !== 'claude' && connectorId !== 'deepseek' && connectorId !== 'google' && connectorId !== 'cursor')
      throw new ChatHistoryError('invalid_request','Choose a supported destination for this workspace.',400);
    const active = this.state(chat);
    if (active?.summary.archived) reject("conversation_archived","Unarchive the conversation before switching sessions.");
    const driver = active ? this.driver(active.session.connectorId) : this.legacy(chat);
    if (driver.connectorId !== "codex" && !(driver.connectorId === 'deepseek' && connectorId === 'deepseek'))
      reject("conversation_scope_unavailable","Choose a supported source session for this workspace.");
    const id = active?.session.chatId || chat;
    const session = await driver.backend.taskSession(id);
    const route = workspaceRoute(session,connectorId,transport as WorkspaceRoute['transport']);
    if (active) this.store.verifyActive(chat,active.revision,session);
    const workspace = await driver.backend.workspaceForHandoff(id);
    const release = driver.backend.holdTaskSession(session,workspace);
    try { idle(await driver.backend.threadDetail(id)); } finally { release(); }
    const target = this.driver(connectorId).backend;
    if (!target.checkWorkspaceAccess) reject("workspace_handoff_tools_unavailable","This provider cannot verify workspace access.");
    await target.checkWorkspaceAccess!(undefined,route);
    return {available:true,connectorId,revision:active?.revision || 1};
  }

  // Host entry point. An omitted workspace-provider handle prepares an empty session in the
  // original worktree. Only a subsequent admitted turn can send a prompt or use tools.
  async switchSession(chat:string, input:SessionTransition | WorkspaceTransition,
    reviewed?: (source:TaskSession,workspace:TaskWorkspace,target?:TaskSession)=>Promise<void>,branch?:BranchRequest) {
    if (!input || !/^[A-Za-z0-9_-]{8,128}$/.test(input.transitionId) || !Number.isSafeInteger(input.expectedRevision)
        || input.expectedRevision < 1 || !isProviderConnectorId(input.destination?.connectorId)
        || Object.keys(input.destination).some(key=>!['chatId','connectorId','transport','modelId'].includes(key))
        || input.destination.modelId!==undefined && (!validModel(input.destination.modelId) || !input.destination.transport)
        || (input.destination.transport !== undefined && !supportsTransport(input.destination.connectorId,input.destination.transport))
        || Object.keys(input).some(key=>!['destination','transitionId','expectedRevision','context'].includes(key)))
      throw new ChatHistoryError("invalid_request","A transition ID, source revision and destination are required.",400);
    const prepare = input.destination.chatId === undefined && (reviewed || ['neuraldeep','claude','deepseek','google','cursor'].includes(input.destination.connectorId))
      ? workspaceSessionRoute(chat,input.transitionId,input.destination.connectorId,input.destination.transport) : null;
    const targetId = prepare?.chatId ?? input.destination.chatId;
    if (!targetId || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(targetId)) throw new ChatHistoryError("invalid_request","A verified destination session is required.",400);
    const request:SessionTransition = {...input,destination:{...input.destination,chatId:targetId}};
    const replay = this.store.attempt(chat,request);
    if (replay) return replay;
    return this.routes.withBindings(["chat:"+chat,"chat:"+targetId,...(branch?['chat:'+branch.chatId]:[])],true,async () => {
      const confirmed = this.store.attempt(chat,request);
      if (confirmed) return confirmed;
      this.store.assertSwitchAdmission(chat,input.transitionId);
      this.store.assertRecoverySettled(chat,input.transitionId);
      const active = this.state(chat);
      const sourceId = active?.session.chatId || chat;
      if (active?.summary.archived) reject("conversation_archived","Unarchive the conversation before switching sessions.");
      if (sourceId === targetId) reject("conversation_same_session","Choose another session for the transition.");
      if (input.context && !reviewed && !['codex','neuraldeep','claude','deepseek','google','cursor'].includes(input.destination.connectorId)) reject('handoff_recipient_unavailable','This recipient cannot accept a verified dialogue handoff.');
      const owner = this.store.owner(targetId);
      if (owner && owner !== chat) reject("conversation_session_owned","The destination already belongs to another conversation.");
      const sourceDriver = active ? this.driver(active.session.connectorId) : this.legacy(chat);
      const targetDriver = this.driver(request.destination.connectorId);
      if (!reviewed) this.store.reserve(chat,request,Boolean(prepare));
      const source = await sourceDriver.backend.taskSession(sourceId);
      if (source.chatId !== sourceId || source.connectorId !== sourceDriver.connectorId)
        reject("conversation_session_mismatch","The original session could not be verified.");
      if (active) this.store.verifyActive(chat,active.revision,source);
      const sameDeepSeek = source.connectorId === 'deepseek' && request.destination.connectorId === 'deepseek' &&
        (!request.destination.modelId || request.destination.modelId===source.modelId);
      if (prepare && ((!reviewed && source.connectorId !== 'codex' && !sameDeepSeek) || !targetDriver.backend.prepareWorkspaceSession))
        reject("conversation_scope_unavailable","The source and destination must support this workspace handoff.");
      const existing = prepare ? null : await targetDriver.backend.taskSession(targetId);
      const requestedTransport = request.destination.transport;
      if (existing && requestedTransport && sessionTransport(existing)!==requestedTransport)
        reject('conversation_session_mismatch','The saved session uses a different transport.');
      const route = prepare || sameDeepSeek ? workspaceRoute(source,request.destination.connectorId,
        requestedTransport ?? (existing?.transport === 'acp' ? 'deepseek-harness' : undefined),request.destination.modelId) : undefined;
      const needsWorkspace = prepare || request.context || isWorkspaceSessionClient(source.clientThreadId) || isWorkspaceSessionClient(existing?.clientThreadId);
      const workspace = needsWorkspace ? await sourceDriver.backend.workspaceForHandoff(sourceId,false,undefined,Boolean(reviewed) && !branch) : undefined;
      const releaseSource = sourceDriver.backend.holdTaskSession(source,workspace);
      try {
        if (reviewed && workspace) {
          await reviewed(source,workspace);
          this.store.reserve(chat,request,Boolean(prepare));
        }
        const destinationWorkspace=branch && workspace
          ? await sourceDriver.backend.branchWorkspace(workspace,branch.chatId,branch.review,branch.files) : workspace;
        if (prepare && destinationWorkspace) {
          idle(await sourceDriver.backend.threadDetail(sourceId));
          const created = await targetDriver.backend.prepareWorkspaceSession!(prepare.clientId,destinationWorkspace,route);
          if (created !== targetId) reject("conversation_session_mismatch","The provider prepared a different session.");
        }
        const target = existing || await targetDriver.backend.taskSession(targetId);
        if (route && sessionTransport(target)!==route.transport || request.destination.modelId && target.modelId!==request.destination.modelId ||
            sameDeepSeek && (source.modelId !== target.modelId || source.connectionIdentity !== target.connectionIdentity))
          reject('conversation_session_mismatch','Both transports must confirm the same DeepSeek account and exact model.');
        if (target.chatId !== targetId || target.connectorId !== targetDriver.connectorId || target.project !== source.project || (!branch && target.workspace !== source.workspace))
          reject("conversation_session_mismatch","Both sessions must verify their identities and the same working directory.");
        return await this.finishTransition(chat,request,active,source,target,workspace,reviewed,branch,destinationWorkspace);
      } finally { releaseSource(); }
    });
  }

  private finishTransition(chat:string, request:SessionTransition, active:Conversation|null, source:TaskSession, target:TaskSession, workspace?:TaskWorkspace,
    reviewed?: (source:TaskSession,workspace:TaskWorkspace,target?:TaskSession)=>Promise<void>,branch?:BranchRequest,expectedWorkspace=workspace) {
    const from = this.driver(source.connectorId).backend, to = this.driver(target.connectorId).backend;
    const keys = [source,target,...source.aliases || [],...target.aliases || []].filter(row=>row.clientThreadId).map(row=>"create:"+row.clientThreadId);
    return this.routes.withBindings(keys,true,async () => {
      const releaseTarget = to.holdTaskSession(target,expectedWorkspace?.id!==workspace?.id?expectedWorkspace:undefined);
      try {
        const [verifiedSource,verifiedTarget] = await Promise.all([from.taskSession(source.chatId),to.taskSession(target.chatId)]);
        for (const [first,verified] of [[source,verifiedSource],[target,verifiedTarget]]) {
          if (first.nativeId !== verified.nativeId || first.storage !== verified.storage || first.workspace !== verified.workspace ||
              first.project !== verified.project || first.account !== verified.account || first.connectionIdentity !== verified.connectionIdentity || first.modelId !== verified.modelId || first.chatId !== verified.chatId ||
              first.connectorId !== verified.connectorId || first.runtimeId !== verified.runtimeId || first.transport !== verified.transport || first.clientThreadId !== verified.clientThreadId)
            reject("conversation_session_mismatch","The session binding changed while the transition was being reserved.");
        }
        this.store.verifyDestination(chat,verifiedTarget);
        const [before,after] = await Promise.all([from.threadDetail(source.chatId),to.threadDetail(target.chatId)]);
        idle(before); idle(after);
        this.store.handoffs.assertSettled(source.chatId);
        const summary = conversationSummary(active?.summary || before.thread,before.thread);
        this.store.beginImport(chat,verifiedSource,summary);
        await captureSession(this.store,from,chat,request.expectedRevision,source.chatId,source.connectorId==="codex","seal");
        await captureSession(this.store,to,chat,request.expectedRevision,target.chatId,target.connectorId==="codex","destination");
        if (workspace) {
          const destination = await to.workspaceForHandoff(target.chatId,target.connectorId === 'codex',undefined,Boolean(reviewed) && workspace.mode==='read-only');
          if (destination.id !== expectedWorkspace?.id || destination.cwd !== expectedWorkspace.cwd || destination.branch !== expectedWorkspace.branch)
            reject("workspace_handoff_unverified","The destination no longer owns the original worktree.");
          if (target.connectorId!=='codex' && (isWorkspaceSessionClient(target.clientThreadId) || source.connectorId === 'deepseek' && target.connectorId === 'deepseek'))
            await to.checkWorkspaceAccess!(target.chatId);
          if (reviewed) await reviewed(verifiedSource,workspace,verifiedTarget);
          if (branch) await verifyBranchCopy(destination,branch.review,branch.files);
        }
        const next={...summary,runtime:after.thread.runtime};
        if(branch)return this.store.activateBranch(chat,branch.chatId,request,verifiedSource,verifiedTarget,next,branch.anchor);
        const receipt = this.store.activate(chat,request,verifiedSource,verifiedTarget,next);
        this.invalidate(chat);
        return receipt;
      } finally { releaseTarget(); }
    });
  }

  async verify(c:Conversation,backend:TaskChatBackend) {
    this.store.verifyActive(c.chatId,c.revision,await backend.taskSession(c.session.chatId));
  }
  async detail(c:Conversation, backend:TaskChatBackend):Promise<ThreadDetail> {
    let detail:ThreadDetail | undefined;
    try { await this.verify(c,backend); detail = await backend.threadDetail(c.session.chatId); }
    catch (error) { if (!this.unavailable(error)) throw error; }
    const live = detail && (!detail.history || detail.history.state === "available");
    const thread = live ? conversationSummary(c.summary,detail!.thread) : {...c.summary,activeFlags:[],continuationState:"blocked_history_unavailable" as const};
    if (live) this.store.updateSummary(c.chatId,c.revision,thread);
    return {...(live ? detail : {}),thread,streamUrl:streamUrl(c.chatId),continuationState:thread.continuationState,
      activeTurnId:live && detail?.activeTurnId ? this.turnId(c,detail.activeTurnId) : null,
      controls:live && detail?.controls ? {...detail.controls,turnId:this.turnId(c,detail.controls.turnId)} : null,
      pendingRequests:live ? detail!.pendingRequests.map(r=>({...r,chatId:c.chatId,turnId:this.turnId(c,r.turnId),
        itemId:r.itemId ? conversationId("item",c.chatId,c.session.chatId,r.itemId) : null})) : [],
      history:{state:"available",code:live ? null : "conversation_session_offline",recoverable:false},
      conversation:{revision:c.revision,segmentCount:c.revision,connectorId:c.session.connectorId,segments:this.store.routeMarkers(c.chatId),
        parent:this.store.branchParent(c.chatId),pendingRecovery:this.store.pendingRecovery(c.chatId)}};
  }
  unavailable(error:unknown) {
    const code = String((error as {code?:string})?.code || "");
    return /^(runtime_unavailable|provider_runtime_unavailable|native_thread_missing|thread_not_found|history_(unavailable|timeout|recovery_available|format_unsupported|content_missing|content_changed|cursor_expired)|runtime_identity_mismatch|conversation_history_gap|conversation_session_mismatch)$/.test(code);
  }
  turnId(c:Conversation, id:string) { return conversationId("turn",c.chatId,c.session.chatId,id); }
  sync(c:Conversation, backend:TaskChatBackend) {
    const key = c.chatId + ":" + c.revision, previous = this.syncing.get(key);
    if (previous) return previous;
    const pending = this.verify(c,backend).then(()=>captureSession(this.store,backend,c.chatId,c.revision,c.session.chatId,c.session.connectorId==="codex","active"))
      .finally(()=>this.syncing.delete(key));
    this.syncing.set(key,pending);
    return pending;
  }
  async page(c:Conversation,backend:TaskChatBackend,cursor?:string,limit?:number):Promise<TurnPage> {
    let recovery:TurnPage["recovery"];
    if (!cursor) try { await this.sync(c,backend); }
    catch (error) {
      if (!this.unavailable(error)) throw error;
      recovery = {state:"saved",code:(error as {code:string}).code};
    }
    const page = this.store.historyPage(c.chatId,cursor,limit);
    return recovery ? {...page,recovery} : page;
  }

  projectEvent(c:Conversation,record:ChatEventRecord):ChatEventRecord {
    const data = record.data, eventId = c.revision + ":" + data.eventId;
    const simple = ["heartbeat","connection.ready","stream.reset","goal.updated","thread.archived","thread.unarchived","turn.started","turn.completed","turn.failed","turn.interrupted"];
    const event = simple.includes(record.event) || record.event === "message.delta" ? record.event : "history.changed";
    const payload = event === "message.delta" ? {delta:data.payload.delta} : event === "stream.reset" ? {refresh:true} :
      event === "connection.ready" ? {runtime:c.summary.runtime,latestEventId:eventId} : {};
    return {event,data:{apiVersion:"1",eventId,occurredAt:data.occurredAt,chatId:c.chatId,requestId:null,
      turnId:data.turnId ? this.turnId(c,data.turnId) : null,itemId:data.itemId ? conversationId("item",c.chatId,c.session.chatId,data.itemId) : null,payload}};
  }
  subscribe(chat:string,c:Conversation|null,backend:TaskChatBackend,send:(record:ChatEventRecord)=>void,close:(()=>void)|null) {
    const group = this.listeners.get(chat) || new Set<{revision:number;reset:()=>void}>();
    this.listeners.set(chat,group);
    let stop: (()=>void) | undefined, closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true; stop?.(); group.delete(listener);
      if (!group.size) this.listeners.delete(chat);
    };
    const reset = () => {
      if (closed) return;
      cleanup();
      send({event:"stream.reset",data:{apiVersion:"1",eventId:"route_changed",occurredAt:new Date().toISOString(),
        chatId:chat,turnId:null,itemId:null,requestId:null,payload:{reason:"cursor_expired",refresh:true}}});
      close?.();
    };
    const check = () => { if ((this.store.active(chat)?.revision || 1) !== (c?.revision || 1)) reset(); };
    const listener = {revision:c?.revision || 1,reset};
    group.add(listener);
    try {
      stop = backend.subscribe(c?.session.chatId || chat,record=>{
        check();
        if (!closed) send(c ? this.projectEvent(c,record) : record);
      },()=>{cleanup();close?.();});
      if (closed) stop();
    } catch (error) { cleanup(); throw error; }
    return cleanup;
  }
  // Existing browsers also heartbeat when a different server process switched the session.
  checkListeners(chat:string) {
    const group = this.listeners.get(chat);
    if (!group) return;
    const revision = this.store.active(chat)?.revision || 1;
    for (const listener of group) if (listener.revision !== revision) listener.reset();
  }
  watch(c:Conversation,backend:TaskChatBackend,client:string,sourceTurn?:string) {
    const key = c.chatId + ":" + client;
    if (this.watchers.has(key)) return;
    let turn = sourceTurn;
    const finished = () => turn && ["completed","interrupted","failed"].includes(this.store.known(c.session.chatId,turn)?.status || "");
    if (finished()) return;
    const refresh = async (afterTerminal:boolean) => {
      // A read already in flight may have observed the turn before its final event.
      if (afterTerminal) await this.syncing.get(c.chatId + ":" + c.revision)?.catch(()=>{});
      if (!this.watchers.has(key)) return;
      await this.sync(c,backend);
      if (finished()) this.stopWatch(key);
    };
    const onEvent = (record:ChatEventRecord) => {
      if (this.store.active(c.chatId)?.revision !== c.revision) { this.stopWatch(key); return; }
      if (record.event === "history.changed" && record.data.payload.cancelledClientMessageId === client) {
        this.store.observe(c.chatId,c.revision,"cancelled",client,null);
        this.stopWatch(key);
        return;
      }
      const reported = record.data.payload.turn as {clientMessageId?:string} | undefined;
      if (!turn && reported?.clientMessageId === client) turn = record.data.turnId || undefined;
      if (turn && record.data.turnId === turn && ["turn.completed","turn.interrupted","turn.failed"].includes(record.event)) {
        void refresh(true).catch(()=>{});
      }
    };
    try { this.watchers.set(key,backend.subscribe(c.session.chatId,onEvent,()=>this.stopWatch(key))); }
    catch (error) {
      // Delivery is already acknowledged. The next history read can recover its result.
      if (!this.unavailable(error)) throw error;
      return;
    }
    void refresh(false).catch(()=>{});
  }
  private stopWatch(key:string) { this.watchers.get(key)?.(); this.watchers.delete(key); }
  private invalidate(chat:string) {
    for (const key of this.watchers.keys()) if (key.startsWith(chat + ":")) this.stopWatch(key);
    for (const listener of this.listeners.get(chat) || []) listener.reset();
  }
  async close() {
    for (const key of this.watchers.keys()) this.stopWatch(key);
    await Promise.allSettled([...this.syncing.values()]);
    this.store.close();
  }
}
