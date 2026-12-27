import { rememberAccepted } from "./conversation-history";
import { ConversationRuntime } from "./conversation-runtime";
import { TaskConversations, sourceTurnId, type Conversation, type SessionTransition, type WorkspaceTransition } from "../../../../../scripts/lib/task-conversations.mjs";
import type { ChatEventRecord } from "./types";
import { CodexAppServerDriver } from "./drivers/codex-app-server-driver";
import {normalizeChatSubject,normalizeFactoryIntent} from '../../../../../scripts/lib/chat-subject.mjs';
import { NeuralDeepDriver } from "./drivers/neuraldeep-driver";
import { ClaudeDriver } from "./drivers/claude-driver";
import { NativeAcpDriver } from "./drivers/native-acp-driver";
import { GoogleDriver } from "./drivers/google-driver";
import { CompatibleDriver } from "./drivers/compatible-driver";
import { CodexChatGatewayError } from "./native-gateway";
import type { CreateThreadInput, CreateThreadWithFirstTurnInput } from "./native-gateway";
import type { TaskChatBackendDriver, TaskChatBackend, TaskProviderHealth } from "./driver-types";
import { PROVIDER_CONNECTOR_IDS, ProviderConfigurationError, isProviderConnectorId, isTaskChatTransport, isLightweightTransport, normalizeProviderPreset, type ProviderConnectorId } from "../settings/provider-profile";
import { getProviderSettings } from "../settings/provider-settings-server";
import { providerThreadPage } from "./provider-thread-pages";
import { ProviderActivity } from "./provider-activity";
import { ProviderThreadRouting, ProviderRouteError } from "../../../../../scripts/lib/provider-thread-routing.mjs";
import { resolvePrithaStatePath, resolvePrithaStateRoot } from "../pritha-paths";
export { CodexChatGatewayError } from "./native-gateway";
export type { CreateThreadInput, StartTurnInput, CreateThreadWithFirstTurnInput } from "./native-gateway";

type Create = CreateThreadInput & { connectorId?: ProviderConnectorId };
type CreateWithTurn = CreateThreadWithFirstTurnInput & { connectorId?: ProviderConnectorId };
export type RuntimePreviewSelection={connectorId?:ProviderConnectorId;transport?:string;modelId?:string;effortId?:string;serviceTierId?:string};
function defaultDrivers():TaskChatBackendDriver[] {
  const native=new CodexAppServerDriver(), attachments=native.backend.attachments;
  const drivers:Record<ProviderConnectorId,TaskChatBackendDriver>={
    codex:native,neuraldeep:new NeuralDeepDriver(attachments),claude:new ClaudeDriver(attachments),
    openrouter:new CompatibleDriver('openrouter',attachments),local:new CompatibleDriver('local',attachments),
    deepseek:new CompatibleDriver('deepseek',attachments),google:new GoogleDriver(attachments),
    cursor:new NativeAcpDriver('cursor',attachments),
  };
  return PROVIDER_CONNECTOR_IDS.map(id=>drivers[id]);
}

/** HTTP/UI facade. Execution, native history and provider credentials live in drivers. */
export class CodexChatGateway {
  private readonly drivers = new Map<ProviderConnectorId, TaskChatBackendDriver>();
  private readonly activityMux: ProviderActivity;
  private readonly routes: ProviderThreadRouting;
  private readonly conversations: ConversationRuntime;
  readonly attachments: TaskChatBackend["attachments"];
  constructor(drivers: TaskChatBackendDriver[] = defaultDrivers(), private readonly selection?: () => ProviderConnectorId, routes?: ProviderThreadRouting, store?: TaskConversations) {
    for (const driver of drivers) {
      if (!isProviderConnectorId(driver.connectorId) || this.drivers.has(driver.connectorId)) throw new CodexChatGatewayError("provider_registry_invalid", "The task provider registry needs repair.", 503);
      this.drivers.set(driver.connectorId, driver);
    }
    this.attachments = this.driver("codex").backend.attachments;
    this.activityMux = new ProviderActivity(drivers);
    this.routes = routes || new ProviderThreadRouting({ stateRoot: resolvePrithaStateRoot(), directory: resolvePrithaStatePath("private", "task-chat", "routing") });
    this.conversations = new ConversationRuntime(store || new TaskConversations({stateRoot:resolvePrithaStateRoot(),
      file:resolvePrithaStatePath("private","task-chat","conversations","history.sqlite")}),this.routes,id=>this.driver(id));
    if (!store) this.conversations.store.handoffs.configureSummary(async()=> (await import('../settings/task-assignments-server')).summaryRuntime());
    for (const driver of drivers) driver.backend.handoffs = this.conversations.store.handoffs;
  }
  private driver(connectorId: ProviderConnectorId) {
    const driver = this.drivers.get(connectorId);
    if (!driver) throw new CodexChatGatewayError("provider_runtime_unavailable", "This provider runtime is unavailable. Review its settings before starting a task.", 503);
    return driver;
  }
  private selected(explicit?: ProviderConnectorId, saved?:ReturnType<typeof getProviderSettings>) {
    try {
      let id = explicit;
      if (id===undefined && this.selection) id=this.selection();
      else if (id===undefined) {
        const settings=saved ?? getProviderSettings();
        id=settings.taskChat?.connectorId ?? settings.activeConnectorId;
      }
      if (!isProviderConnectorId(id)) throw new CodexChatGatewayError("provider_profile_invalid", "Choose one of the configured task providers.", 400);
      return this.driver(id);
    } catch (error) {
      if (error instanceof ProviderConfigurationError) throw new CodexChatGatewayError(error.code, error.message, 503);
      throw error;
    }
  }
  private read<T>(chat:string, work:(backend:TaskChatBackend,session:string,conversation:Conversation|null)=>T) {
    const current = this.conversations.state(chat);
    const driver = current ? this.driver(current.session.connectorId) : this.conversations.legacy(chat);
    return work(driver.backend,current?.session.chatId || chat,current);
  }
  private write<T>(chat:string,work:(backend:TaskChatBackend,session:string,conversation:Conversation|null)=>Promise<T>,verify=true) {
    return this.routes.withBindings(["chat:"+chat],false,()=>this.read(chat,(backend,id,c)=>
      c && verify ? this.conversations.verify(c,backend).then(()=>work(backend,id,c)) : work(backend,id,c)));

  }
  switchSession(chat:string,request:SessionTransition|WorkspaceTransition) { return this.conversations.switchSession(chat,request); }
  previewSwitch(...args:Parameters<ConversationRuntime['previewSwitch']>) {return this.conversations.previewSwitch(...args);}
  prepareSwitchSummary(...args:Parameters<ConversationRuntime['prepareSwitchSummary']>) {return this.conversations.prepareSwitchSummary(...args);}
  commitSwitch(...args:Parameters<ConversationRuntime['commitSwitch']>) {return this.conversations.commitSwitch(...args);}
  switchStatus(chat:string,id:string) {return this.conversations.switchStatus(chat,id);}
  handoffSummary(chat:string,offset=0) { return this.conversations.store.handoffs.summaryView(chat,offset); }
  handoffSource(chat:string,id:string) { return this.conversations.store.handoffs.sourceText(chat,id); }
  updateHandoffSummary(chat:string,input:unknown) {
    return this.write(chat,async()=>this.conversations.store.handoffs.updateSummary(chat,input));
  }
  contextConsentProject(chat:string) {
    return this.routes.withBindings(["chat:"+chat],false,()=>this.read(chat,async(backend,id,current)=>{
      const session=await backend.taskSession(id);
      if (current) this.conversations.store.verifyActive(chat,current.revision,session);
      return session.consentProjectVerified ? session.project : null;
    }));
  }
  previewWorkspaceHandoff(chat:string, connectorId?:string,transport?:string) { return this.conversations.previewWorkspaceHandoff(chat,connectorId,transport); }
  async runtimeStatus(chatId?: string,selection?:RuntimePreviewSelection) {
    if(chatId){if(selection && Object.values(selection).some(value=>value!==undefined))throw new CodexChatGatewayError('runtime_identity_mismatch','Existing chats retain their original provider and model.',409);return this.read(chatId,(backend,id)=>backend.runtimeStatus(id));}
    const saved=getProviderSettings();
    if (saved.taskChat && (selection?.connectorId===undefined || selection.connectorId===saved.taskChat.connectorId)) {
      selection={connectorId:saved.taskChat.connectorId,modelId:saved.taskChat.modelId,transport:saved.taskChat.transport,...selection};
    }
    const driver=this.selected(selection?.connectorId,saved),connectorId=driver.connectorId;
    if(selection?.transport!==undefined && !isTaskChatTransport(connectorId,selection.transport))throw new CodexChatGatewayError('provider_transport_unavailable','Choose a supported transport for this connection.',422);
    if(driver.previewRuntime){
      if(selection?.serviceTierId)throw new CodexChatGatewayError('provider_tier_unavailable','This provider does not expose native service tiers.',422);
      const preset=normalizeProviderPreset(connectorId,{...(selection?.modelId!==undefined?{modelId:selection.modelId}:{}),...(selection?.effortId!==undefined?{reasoningEffort:selection.effortId}:{})},getProviderSettings().providerPresets[connectorId]);
      const transport=selection?.transport;
      return driver.previewRuntime(isLightweightTransport(transport) || transport==='deepseek-harness'?{...preset,transport}:preset);
    }
    const status=await driver.backend.runtimeStatus();
    if(!selection)return {...status,connectorId};
    const preset=normalizeProviderPreset(connectorId,{...(selection.modelId!==undefined?{modelId:selection.modelId}:{}),...(selection.effortId!==undefined?{reasoningEffort:selection.effortId}:{})},getProviderSettings().providerPresets[connectorId]);
    const model=status.models.find(row=>row.id===preset.modelId),tier=selection.serviceTierId ?? status.selected.serviceTierId;
    const valid=Boolean(model && model.effortIds.includes(preset.reasoningEffort) && (!tier || model.serviceTierIds.includes(tier)));
    return {...status,connectorId,availability:valid?status.availability:'degraded' as const,selected:{...status.selected,modelId:preset.modelId,effortId:preset.reasoningEffort,serviceTierId:tier},providers:status.providers.map(row=>valid?row:{...row,warning:'Choose an available model, reasoning effort and service tier for this new chat.'})};
  }
  async desktopCodexLogin() {
    const backend = this.driver("codex").backend;
    if (!backend.desktopLogin) throw new CodexChatGatewayError("runtime_unavailable", "Codex sign-in is unavailable.", 503);
    return backend.desktopLogin();
  }
  providerSettingsSnapshot(connectorId:ProviderConnectorId) {const driver=this.driver(connectorId);return driver.getSettingsSnapshot?.() || driver.getRuntimeHealth();}
  verifyProviderAttachments(connectorId:ProviderConnectorId,modelId:string,signal?:AbortSignal){
    const driver=this.driver(connectorId);
    if(!driver.verifyAttachments)throw new CodexChatGatewayError('provider_capability_unavailable','This provider does not offer local image verification.',422);
    return driver.verifyAttachments(modelId,{signal});
  }
  voiceTaskBackend(connectorId:ProviderConnectorId) {
    const backend=this.driver(connectorId).backend.voiceTaskBackend;
    if(!backend)throw new CodexChatGatewayError('provider_capability_unavailable','This provider uses its existing native voice task workflow.',422);
    return backend();
  }
  async providerHealth(): Promise<TaskProviderHealth[]> {
    return Promise.all(PROVIDER_CONNECTOR_IDS.map(async connectorId => {
      const driver = this.drivers.get(connectorId);
      if (driver) try {return await driver.getRuntimeHealth();} catch { /* A failed provider must not hide healthy siblings. */ }
      return { connectorId, status: "unavailable", version: null, checkedAt: new Date().toISOString(), error: { code: "provider_runtime_unavailable", message: "This provider runtime is not connected." }, capabilities: { steer: false, interrupt: false, approvals: false, tools: false, attachments: { files: false, images: false }, usage: "unavailable", resume: false, sandbox: "unavailable", offline: false } };
    }));
  }
  listThreads(input: Parameters<TaskChatBackend["listThreads"]>[0] = {}) {
    const store = this.conversations.store;
    if (store.hasConversations()) {
      return providerThreadPage([...this.drivers.values(),{connectorId:"conversations",listThreads:async(query={})=>store.list(query)}],
        input,(source,row)=>source === "conversations" || !store.owner(row.chatId),error=>this.conversations.unavailable(error));
    }
    if (this.drivers.size === 1) return this.driver("codex").listThreads(input);
    return providerThreadPage([...this.drivers.values()], input);
  }
  private creationRoute(input: Create) {
    try {
      return this.routes.resolve({ clientThreadId: input.clientThreadId, connectorId: input.connectorId, modelId: input.settings?.modelId, transport:input.transport }, () => {
        const saved=getProviderSettings();
        const connectorId = this.selected(input.connectorId,saved).connectorId;
        return { connectorId, transport:saved.taskChat?.connectorId===connectorId?saved.taskChat.transport:undefined, modelId: saved.taskChat?.connectorId===connectorId ? saved.taskChat.modelId : saved.providerPresets[connectorId].modelId || null };
      });
    } catch (error) {
      if (error instanceof ProviderRouteError) throw new CodexChatGatewayError(error.code, error.message, error.status);
      throw error;
    }
  }
  private validatePublicFactoryRequest(input:Create) {
    if(['voice','hostVoice'].some(key=>Object.hasOwn(input,key)) || input.workspace && ['factorySlug','factoryTarget'].some(key=>Object.hasOwn(input.workspace!,key)))
      throw new CodexChatGatewayError('factory_intent_invalid','Use Create new agent instead of supplying host workspace bindings.',400);
    return normalizeFactoryIntent(input.factoryIntent);
  }
  createThread(input: Create) {
    normalizeChatSubject(input.subject);
    this.validatePublicFactoryRequest(input);
    const route = this.creationRoute(input), { connectorId: _connectorId, transport:_transport, ...request } = input;
    return this.routes.withBindings(["create:"+input.clientThreadId],false,()=>{
      const owner = this.conversations.store.creationOwner(input.clientThreadId);
      const created = this.driver(route.connectorId).backend.createThread({ ...request, ...(route.transport?{transport:route.transport}:{}), settings: { ...request.settings, ...(route.modelId ? { modelId: route.modelId } : {}) } });
      return owner ? created.then(async result=>({...result,detail:await this.threadDetail(owner)})) : created;
    });
  }
  createThreadWithFirstTurn(input: CreateWithTurn) {
    normalizeChatSubject(input.subject);
    if (input.settings?.modelId && input.initialTurn.settings?.modelId && input.settings.modelId !== input.initialTurn.settings.modelId) throw new CodexChatGatewayError("runtime_identity_mismatch", "The first turn must use the chat's model.", 409);
    for(const field of ['effortId','serviceTierId'] as const)if(input.settings?.[field] && input.initialTurn.settings?.[field] && input.settings[field]!==input.initialTurn.settings[field])throw new CodexChatGatewayError('runtime_identity_mismatch','The first turn must use the chat’s execution settings.',409);
    const settings={...input.initialTurn.settings,...input.settings};
    this.validatePublicFactoryRequest(input);
    const route = this.creationRoute({ ...input, settings }), { connectorId: _connectorId, transport:_transport, ...request } = input;
    return this.routes.withBindings(["create:"+input.clientThreadId],false,()=>{
      if (this.conversations.store.creationOwner(input.clientThreadId)) {
        throw new CodexChatGatewayError("conversation_message_already_routed","This chat already continued in a conversation. Open its original link to check the first turn.",409);
      }
      return this.driver(route.connectorId).backend.createThreadWithFirstTurn({ ...request, ...(route.transport?{transport:route.transport}:{}), settings: { ...settings, ...(route.modelId ? { modelId: route.modelId } : {}) } });
    });
  }
  async activity(after = 0) {
    const view = await (this.drivers.size === 1 ? this.driver("codex").backend.activity(after) : this.activityMux.read(after));
    const store = this.conversations.store;
    if (!store.hasConversations()) return view;
    const id = (chat:string)=>store.owner(chat) || chat;
    return {...view,changed:[...new Set(view.changed.map(id))],active:view.active.map(row=>({...row,chatId:id(row.chatId)}))};
  }
  workspacePreview(connectorId?:ProviderConnectorId) { return this.selected(connectorId).backend.workspacePreview(); }
  async taskChatLinkForTask(taskId: string) {
    for (const driver of this.drivers.values()) { const found = await driver.backend.taskChatLinkForTask(taskId); if (found) {
      const owner = this.conversations.store.owner(found.chatId);
      if (!owner || owner === found.chatId) return found;
      const link = new URL(found.href,"http://localhost");
      link.searchParams.set("chat",owner);
      return {...found,chatId:owner,href:link.pathname+link.search};
    } }
    return null;
  }
  async dispose() {
    try { await this.conversations.close(); await Promise.all([...this.drivers.values()].map(driver=>driver.backend.dispose())); }
    finally { this.routes.close(); }
  }
  private bindMessage(chat:string,c:Conversation|null,input:Parameters<TaskChatBackend["startTurn"]>[1]) {
    const {expectedConversationRevision,...message} = input;
    if (expectedConversationRevision !== undefined && expectedConversationRevision !== (c?.revision ?? 1))
      throw new CodexChatGatewayError("conversation_revision_conflict","Refresh the conversation before sending this message.",409);
    this.conversations.store.assertRecoverySettled(chat);
    if (c) {
      if (c.summary.archived) throw new CodexChatGatewayError("conversation_archived","Unarchive the conversation before sending a message.",409);
      if (!/^[A-Za-z0-9_-]{8,128}$/.test(input.clientMessageId || "")) throw new CodexChatGatewayError("invalid_request","A stable client message ID is required.",400);
      this.conversations.store.pinMessage(chat,c.revision,input.clientMessageId);
    }
    return expectedConversationRevision === undefined ? input : message;
  }
  threadDetail(chat:string) {
    return this.read(chat,(backend,id,c)=>c ? this.conversations.detail(c,backend) : backend.threadDetail(id).then(detail=>({
      ...detail,conversation:{revision:1,segmentCount:1,connectorId:detail.thread.runtime.connectorId || "codex",
        pendingRecovery:this.conversations.store.pendingRecovery(chat)},
    })));
  }
  historyPage(chat:string,cursor?:string,limit?:number) {
    return this.read(chat,(backend,id,c)=>c ? this.conversations.page(c,backend,cursor,limit) : backend.historyPage(id,cursor,limit));
  }
  messageReceipt(chat:string,clientMessageId:string) {
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(clientMessageId))
      throw new CodexChatGatewayError("invalid_request","A stable client message ID is required.",400);
    if (!this.conversations.state(chat)) return null;
    return this.conversations.store.messageReceipt(chat,clientMessageId);
  }
  listTurns(chat:string,input:Parameters<TaskChatBackend["listTurns"]>[1]={}) {
    return this.read(chat,(backend,id,c)=>c ? this.conversations.page(c,backend,input.cursor,input.limit) : backend.listTurns(id,input));
  }
  historyItems(chat:string,turn:string,ref:string,activity=false) {
    return this.read(chat,(backend,id,c)=>c ? Promise.resolve(this.conversations.store.items(chat,turn,ref,activity)) : backend.historyItems(id,turn,ref,activity));
  }
  historyContent(chat:string,item:string,ref:string) {
    return this.read(chat,(backend,id,c)=>c ? Promise.resolve(this.conversations.store.content(chat,item,ref)) : backend.historyContent(id,item,ref));
  }
  startTurn(chat:string,input:Parameters<TaskChatBackend["startTurn"]>[1],options?:Parameters<TaskChatBackend["startTurn"]>[2]) {
    return this.write(chat,(backend,id,c)=>{
      const message = this.bindMessage(chat,c,input);
      if (!c) return backend.startTurn(id,message,options);
      return backend.startTurn(id,message,options).then(result=>{
        const turn = result.accepted.turn;
        const saved = turn ? rememberAccepted(this.conversations.store,chat,c.revision,id,turn,message.input[0].text) : null;
        this.conversations.watch(c,backend,input.clientMessageId,turn?.turnId);
        const accepted = {...result.accepted,turn:saved,
          streamUrl:"/api/codex-chat/v1/threads/"+encodeURIComponent(chat)+"/events"};
        return {...result,accepted};
      },error=>{
        if (/unknown|unconfirmed/.test(String(error?.code))) this.conversations.store.observe(chat,c.revision,"unknown",input.clientMessageId,null);
        throw error;
      });
    });
  }
  enqueueMessage(chat:string,input:Parameters<TaskChatBackend["enqueueMessage"]>[1],options?:Parameters<TaskChatBackend["enqueueMessage"]>[2]) {
    return this.write(chat,(backend,id,c)=>{
      const result = backend.enqueueMessage(id,this.bindMessage(chat,c,input),options);
      return c ? result.then(queue=>{this.conversations.watch(c,backend,input.clientMessageId);return queue;}) : result;
    });
  }
  controlTurn(chat:string,input:Parameters<TaskChatBackend["controlTurn"]>[1]) {
    return this.write(chat,(backend,id,c)=>backend.controlTurn(id,c ? {...input,expectedTurnId:sourceTurnId(chat,id,input.expectedTurnId)} : input));
  }
  archiveThread(chat:string,archived:boolean) {
    return this.write(chat,(backend,id,c)=>{
      if (!c) return backend.archiveThread(id,archived);
      return Promise.resolve(this.conversations.store.setArchived(chat,c.revision,archived));
    },false);
  }
  restoreAccess(chat:string) {
    return this.write(chat,(backend,id,c)=>c ? backend.restoreAccess(id).then(()=>this.conversations.detail(c,backend)) : backend.restoreAccess(id));
  }
  assertChat(chat:string) { return this.read(chat,(backend,id,c)=>c ? Promise.resolve() : backend.assertChat(id)); }
  subscribe(chat:string,send:Parameters<TaskChatBackend["subscribe"]>[1],close:Parameters<TaskChatBackend["subscribe"]>[2]=null) {
    return this.read(chat,(backend,_id,c)=>this.conversations.subscribe(chat,c,backend,send,close));
  }
  eventsAfter(chat:string,after?:string|null) {
    return this.read(chat,(backend,id,c)=>{
      if (!c) return backend.eventsAfter(id,after);
      const prefix = c.revision+":";
      if (after && !after.startsWith(prefix)) return {events:[] as ChatEventRecord[],reset:true};
      const replay = backend.eventsAfter(id,after?.slice(prefix.length));
      return {...replay,events:replay.events.map(record=>this.conversations.projectEvent(c,record))};
    });
  }
  queuedMessages(...[chat,...args]: Parameters<TaskChatBackend["queuedMessages"]>) {
    return this.read(chat,(backend,id)=>backend.queuedMessages(id,...args));
  }
  cancelQueued(...[chat,...args]: Parameters<TaskChatBackend["cancelQueued"]>) {
    return this.write(chat,(backend,id)=>backend.cancelQueued(id,...args));
  }
  voiceControl(...[chat,...args]: Parameters<TaskChatBackend["voiceControl"]>) {
    return this.write(chat,(backend,id)=>backend.voiceControl(id,...args));
  }
  answerRequest(...[chat,...args]: Parameters<TaskChatBackend["answerRequest"]>) {
    return this.write(chat,(backend,id)=>backend.answerRequest(id,...args));
  }
  operationDecision(...[chat,...args]: Parameters<TaskChatBackend["operationDecision"]>) {
    return this.write(chat,(backend,id)=>backend.operationDecision(id,...args));
  }
  taskDeliveries(...[chat,...args]: Parameters<TaskChatBackend["taskDeliveries"]>) {
    return this.read(chat,(backend,id)=>backend.taskDeliveries(id,...args));
  }
  deliveryAction(...[chat,...args]: Parameters<TaskChatBackend["deliveryAction"]>) {
    return this.write(chat,(backend,id)=>backend.deliveryAction(id,...args));
  }
  setFactoryTokenLimit(...[chat,...args]: Parameters<TaskChatBackend["setFactoryTokenLimit"]>) {
    return this.write(chat,(backend,id)=>backend.setFactoryTokenLimit(id,...args));
  }
  applyDeliveryBudgetIntent(...[chat,...args]: Parameters<TaskChatBackend["applyDeliveryBudgetIntent"]>) {
    return this.write(chat,(backend,id)=>backend.applyDeliveryBudgetIntent(id,...args));
  }
  threadGoal(...[chat,...args]: Parameters<TaskChatBackend["threadGoal"]>) {
    return this.read(chat,(backend,id)=>backend.threadGoal(id,...args));
  }
  updateGoalBudget(...[chat,...args]: Parameters<TaskChatBackend["updateGoalBudget"]>) {
    return this.write(chat,(backend,id)=>backend.updateGoalBudget(id,...args));
  }
  applyBudgetIntent(...[chat,...args]: Parameters<TaskChatBackend["applyBudgetIntent"]>) {
    return this.write(chat,(backend,id)=>backend.applyBudgetIntent(id,...args));
  }
  createTaskLink(...[chat,...args]: Parameters<TaskChatBackend["createTaskLink"]>) {
    return this.write(chat,(backend,id,c)=>{
      const result = backend.createTaskLink(id,...args);
      return c ? result.then(()=>this.conversations.detail(c,backend)) : result;
    });
  }
  connectionReady(...[chat,...args]: Parameters<TaskChatBackend["connectionReady"]>) {

    return this.read(chat,(backend,id,c)=>{
      const record = backend.connectionReady(id,...args);
      return c ? this.conversations.projectEvent(c,record) : record;
    });
  }
  heartbeat(...[chat,...args]: Parameters<TaskChatBackend["heartbeat"]>) {
    this.conversations.checkListeners(chat);
    return this.read(chat,(backend,id,c)=>{
      const record = backend.heartbeat(id,...args);
      return c ? this.conversations.projectEvent(c,record) : record;
    });
  }
  streamReset(...[chat,...args]: Parameters<TaskChatBackend["streamReset"]>) {

    return this.read(chat,(backend,id,c)=>{
      const record = backend.streamReset(id,...args);
      return c ? this.conversations.projectEvent(c,record) : record;
    });
  }

}

declare global {
  // eslint-disable-next-line no-var
  var __prithaCodexChatGateway: CodexChatGateway | undefined;
  // eslint-disable-next-line no-var
  var __prithaCodexChatShutdownRegistered: boolean | undefined;
}
export function getCodexChatGateway() {
  if (!globalThis.__prithaCodexChatGateway) globalThis.__prithaCodexChatGateway = new CodexChatGateway();
  if (!globalThis.__prithaCodexChatShutdownRegistered) {
    globalThis.__prithaCodexChatShutdownRegistered = true;
    const dispose = () => { void globalThis.__prithaCodexChatGateway?.dispose(); };
    process.once("SIGTERM", dispose); process.once("SIGINT", dispose);
  }
  return globalThis.__prithaCodexChatGateway;
}
