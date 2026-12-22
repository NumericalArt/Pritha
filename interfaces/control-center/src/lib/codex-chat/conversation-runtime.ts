import { conversationId, conversationText, isWorkspaceSessionClient, workspaceSessionRoute, type Conversation, type SessionTransition, type WorkspaceTransition, type WorkspaceRoute, type TaskSession, type TaskConversations } from "../../../../../scripts/lib/task-conversations.mjs";
import type { TaskWorkspace } from "../../../../../scripts/lib/task-workspace.mjs";
import type { ProviderThreadRouting } from "../../../../../scripts/lib/provider-thread-routing.mjs";
import { ChatHistoryError } from "../../../../../scripts/neuraldeep/chat-history-store.mjs";
import { captureSession } from "./conversation-history";
import type { TaskChatBackend, TaskChatBackendDriver } from "./driver-types";
import type { ChatEventRecord, ThreadDetail, ThreadSummary, TurnPage } from "./types";
import { isProviderConnectorId, type ProviderConnectorId } from "../settings/provider-profile";

type Lookup = (connector: ProviderConnectorId) => TaskChatBackendDriver;
const streamUrl = (chat: string) => "/api/codex-chat/v1/threads/" + encodeURIComponent(chat) + "/events";
const reject = (code:string,message:string):never => { throw new ChatHistoryError(code,message); };

const supportsTransport = (connector:string,transport:string) => connector==='deepseek' && ['codex-cli','deepseek-harness'].includes(transport) || connector==='google' && transport==='antigravity-cli';
const transportProtocol = (transport:string) => transport==='codex-cli'?'exec_resume':'acp';

function workspaceRoute(source:TaskSession, connector:string, transport?:string):WorkspaceRoute|undefined {
  if (transport !== undefined && !supportsTransport(connector,transport))
    reject('invalid_request','Choose a supported transport for this provider.');
  if (connector === 'google') return {transport:'antigravity-cli'};
  if (source.connectorId !== 'deepseek' || connector !== 'deepseek')
    return transport === 'deepseek-harness' || transport === 'codex-cli' ? {transport} : undefined;
  const selected = transport === 'deepseek-harness' ? 'deepseek-harness' : 'codex-cli';
  if (!source.nativeId || !source.connectionIdentity || source.transport === (selected === 'deepseek-harness' ? 'acp' : 'exec_resume'))
    reject('conversation_session_mismatch','Choose the other DeepSeek transport from a verified model session.');
  return {transport:selected,modelId:source.modelId,connectionIdentity:source.connectionIdentity};
}

function idle(detail: ThreadDetail) {
  if (detail.history && detail.history.state !== "available") reject("conversation_history_gap","The original history must be available before switching sessions.");
  if (detail.thread.origin !== "chat" || detail.thread.group !== "my_chats" || detail.thread.archived || detail.factoryControl?.available || detail.voiceWorkflow) {
    reject("conversation_scope_unavailable","Choose an open Task Chat with an independent workspace for this session transition.");
  }
  if (detail.activeTurnId || detail.controls || detail.pendingRequests.length || detail.queued?.length || detail.thread.activeFlags.length
      || detail.thread.status === "active" || detail.continuationState !== "continuation_enabled") {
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

  async previewWorkspaceHandoff(chat:string, connectorId:string='neuraldeep', transport?:string) {
    if (connectorId !== 'neuraldeep' && connectorId !== 'claude' && connectorId !== 'deepseek' && connectorId !== 'google')
      throw new ChatHistoryError('invalid_request','Choose a supported destination for this workspace.',400);
    const active = this.state(chat);
    if (active?.summary.archived) reject("conversation_archived","Unarchive the conversation before switching sessions.");
    const driver = active ? this.driver(active.session.connectorId) : this.legacy(chat);
    if (driver.connectorId !== "codex" && !(driver.connectorId === 'deepseek' && connectorId === 'deepseek'))
      reject("conversation_scope_unavailable","Choose a supported source session for this workspace.");
    const id = active?.session.chatId || chat;
    const session = await driver.backend.taskSession(id);
    const route = workspaceRoute(session,connectorId,transport);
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
  async switchSession(chat:string, input:SessionTransition | WorkspaceTransition) {
    if (!input || !/^[A-Za-z0-9_-]{8,128}$/.test(input.transitionId) || !Number.isSafeInteger(input.expectedRevision)
        || input.expectedRevision < 1 || !isProviderConnectorId(input.destination?.connectorId)
        || Object.keys(input.destination).some(key=>!['chatId','connectorId','transport'].includes(key))
        || (input.destination.transport !== undefined && !supportsTransport(input.destination.connectorId,input.destination.transport))
        || Object.keys(input).some(key=>!['destination','transitionId','expectedRevision','context'].includes(key)))
      throw new ChatHistoryError("invalid_request","A transition ID, source revision and destination are required.",400);
    const prepare = input.destination.chatId === undefined && ['neuraldeep','claude','deepseek','google'].includes(input.destination.connectorId)
      ? workspaceSessionRoute(chat,input.transitionId,input.destination.connectorId,input.destination.transport) : null;
    const targetId = prepare?.chatId ?? input.destination.chatId;
    if (!targetId || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(targetId)) throw new ChatHistoryError("invalid_request","A verified destination session is required.",400);
    const request:SessionTransition = {...input,destination:{...input.destination,chatId:targetId}};
    const replay = this.store.attempt(chat,request);
    if (replay) return replay;
    return this.routes.withBindings(["chat:"+chat,"chat:"+targetId],true,async () => {
      const confirmed = this.store.attempt(chat,request);
      if (confirmed) return confirmed;
      const active = this.state(chat);
      const sourceId = active?.session.chatId || chat;
      if (active?.summary.archived) reject("conversation_archived","Unarchive the conversation before switching sessions.");
      if (sourceId === targetId) reject("conversation_same_session","Choose another session for the transition.");
      if (input.context && !['codex','neuraldeep','claude','deepseek','google'].includes(input.destination.connectorId)) reject('handoff_recipient_unavailable','This recipient cannot accept a verified dialogue handoff.');
      const owner = this.store.owner(targetId);
      if (owner && owner !== chat) reject("conversation_session_owned","The destination already belongs to another conversation.");
      const sourceDriver = active ? this.driver(active.session.connectorId) : this.legacy(chat);
      const targetDriver = this.driver(request.destination.connectorId);
      this.store.reserve(chat,request,Boolean(prepare));
      const source = await sourceDriver.backend.taskSession(sourceId);
      if (source.chatId !== sourceId || source.connectorId !== sourceDriver.connectorId)
        reject("conversation_session_mismatch","The original session could not be verified.");
      if (active) this.store.verifyActive(chat,active.revision,source);
      const sameDeepSeek = source.connectorId === 'deepseek' && request.destination.connectorId === 'deepseek';
      if (prepare && ((source.connectorId !== 'codex' && !sameDeepSeek) || !targetDriver.backend.prepareWorkspaceSession))
        reject("conversation_scope_unavailable","The source and destination must support this workspace handoff.");
      const existing = prepare ? null : await targetDriver.backend.taskSession(targetId);
      const requestedTransport = request.destination.transport;
      if (existing && requestedTransport && existing.transport !== transportProtocol(requestedTransport))
        reject('conversation_session_mismatch','The saved session uses a different transport.');
      const route = prepare || sameDeepSeek ? workspaceRoute(source,request.destination.connectorId,
        requestedTransport ?? (existing?.transport === 'acp' ? 'deepseek-harness' : undefined)) : undefined;
      const needsWorkspace = prepare || request.context || isWorkspaceSessionClient(source.clientThreadId) || isWorkspaceSessionClient(existing?.clientThreadId);
      const workspace = needsWorkspace ? await sourceDriver.backend.workspaceForHandoff(sourceId) : undefined;
      const releaseSource = sourceDriver.backend.holdTaskSession(source,workspace);
      try {
        if (prepare && workspace) {
          idle(await sourceDriver.backend.threadDetail(sourceId));
          const created = await targetDriver.backend.prepareWorkspaceSession!(prepare.clientId,workspace,route);
          if (created !== targetId) reject("conversation_session_mismatch","The provider prepared a different session.");
        }
        const target = existing || await targetDriver.backend.taskSession(targetId);
        if (route && target.transport !== transportProtocol(route.transport) ||
            sameDeepSeek && (source.modelId !== target.modelId || source.connectionIdentity !== target.connectionIdentity))
          reject('conversation_session_mismatch','Both transports must confirm the same DeepSeek account and exact model.');
        if (target.chatId !== targetId || target.connectorId !== targetDriver.connectorId || target.project !== source.project || target.workspace !== source.workspace)
          reject("conversation_session_mismatch","Both sessions must verify their identities and the same working directory.");
        return await this.finishTransition(chat,request,active,source,target,workspace);
      } finally { releaseSource(); }
    });
  }

  private finishTransition(chat:string, request:SessionTransition, active:Conversation|null, source:TaskSession, target:TaskSession, workspace?:TaskWorkspace) {
    const from = this.driver(source.connectorId).backend, to = this.driver(target.connectorId).backend;
    const keys = [source,target,...source.aliases || [],...target.aliases || []].filter(row=>row.clientThreadId).map(row=>"create:"+row.clientThreadId);
    return this.routes.withBindings(keys,true,async () => {
      const releaseTarget = to.holdTaskSession(target);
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
          const destination = await to.workspaceForHandoff(target.chatId,target.connectorId === 'codex');
          if (destination.id !== workspace.id || destination.cwd !== workspace.cwd || destination.branch !== workspace.branch)
            reject("workspace_handoff_unverified","The destination no longer owns the original worktree.");
          if (isWorkspaceSessionClient(target.clientThreadId) || source.connectorId === 'deepseek' && target.connectorId === 'deepseek')
            await to.checkWorkspaceAccess!(target.chatId);
        }
        const receipt = this.store.activate(chat,request,verifiedSource,verifiedTarget,{...summary,runtime:after.thread.runtime});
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
      conversation:{revision:c.revision,segmentCount:c.revision,connectorId:c.session.connectorId}};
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
