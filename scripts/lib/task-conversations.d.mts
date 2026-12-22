import type { ProviderConnectorId } from './provider-profile.mjs';
import type { HistoryContentPage, HistoryItemsPage, RuntimeProtocol, ThreadPage, ThreadSummary, TurnPage, TurnView } from '../../interfaces/control-center/src/lib/codex-chat/types';

export type TaskSession = {
  chatId:string; clientThreadId:string; connectorId:ProviderConnectorId; modelId:string; transport:RuntimeProtocol; runtimeId:string;
  nativeId:string|null; storage:string; account:string|null; connectionIdentity?:string; workspace:string; project:string; consentProjectVerified?:boolean; aliases?:{chatId:string;clientThreadId:string}[];
};
export type Conversation = {chatId:string; revision:number; session:TaskSession; summary:ThreadSummary};
export type ContextSelection = {messages:'visible'|string[]; commandResults:boolean; workspaceObservations?:boolean};
export type CommandObservation = {operationId:string;exitCode:number;output:string;truncated:boolean;files:{path:string;sha256:string}[]};
export type LocalObservation = {kind:'verified_file_change';operationId:string;path:string;sha256:string;operation:'modify'|'unknown'} | {kind:'declined_operation';operationId:string;tool:string};
export type WorkspaceObservations = {observations?:LocalObservation[];commands:CommandObservation[];recoveredFiles:{operationId:string;path:string;sha256:string;operation:'modify'|'unknown'}[]};
export type HandoffCosts = {inputBytes:number;contextTokens?:number;outputTokens?:number;transportBytes?:number;toolBytes?:number;attachmentBytes?:number;residentTokens?:number};
export type HandoffCitation={messageId:string;turnId:string;role:string;source:string;quote:string};
export type HandoffSummaryView={
  revision:number;version:number;delivery:string|null;choices:{id:string;role:string;preview:string;included:boolean}[];more:boolean;
  summary:{id:string;state:string;model:string;recentIds:string[];inputCount:number;inputBytes:number;reviewId:string|null;
    body:Record<'requirements'|'decisions'|'openQuestions',HandoffCitation[]>|null;usage:{inputTokens:number;outputTokens:number;totalTokens:number}|null;error:string|null}|null;
};
export type ContextHandoffs = {
  configureSummary(factory:()=>Promise<{actor:string;store:import('./runtime-settings-store.mjs').RuntimeSettingsStore;transport:import('./context-summary-transport.mjs').ContextSummaryTransport}>):void;
  preflight(session:string,client:string,costs:HandoffCosts,verify?:()=>void):Promise<{text:string;digest:string}|null>;
  summaryView(chat:string,offset?:number):HandoffSummaryView|null;
  sourceText(chat:string,id:string):{text:string;truncated:boolean};
  updateSummary(chat:string,input:unknown):HandoffSummaryView|null;
  prepare(session:string,client:string,costs:HandoffCosts,claim?:boolean):{text:string;digest:string}|null;
  confirm(session:string,client:string):void; rejectDelivery(session:string,client:string):void; notSent(session:string,client:string):void; assertSettled(session:string):void;
  recordResults(chat:string,turn:string,observations:WorkspaceObservations):void;
};
export type DeepSeekTransport = 'codex-cli'|'deepseek-harness';
export type WorkspaceTransport = DeepSeekTransport|'antigravity-cli';
export type WorkspaceRoute = {transport:WorkspaceTransport; modelId?:string; connectionIdentity?:string};
export type SessionTransition = {context?:ContextSelection;transitionId:string; expectedRevision:number; destination:{chatId:string;connectorId:ProviderConnectorId;transport?:WorkspaceTransport}};
export type WorkspaceTransition = Omit<SessionTransition,'destination'> & {destination:{connectorId:'neuraldeep'|'claude'|'deepseek'|'google';chatId?:never;transport?:WorkspaceTransport}};
export function workspaceSessionRoute(chat:string,transitionId:string,connectorId:ProviderConnectorId,transport?:WorkspaceTransport):{clientId:string;chatId:string};
export function isWorkspaceSessionClient(id:unknown):boolean;
export type SessionReceipt = {transitionId:string;chatId:string;revision:number;connectorId:ProviderConnectorId};
export function conversationText(text:string):string;
export function conversationWorkspace(source:string,cwd:string):{project:string;workspace:string};
export function conversationId(kind:'turn'|'item', chat:string,session:string,id:string):string;
export function sourceTurnId(chat:string,session:string,id:string):string;
export class TaskConversations {
  constructor(options:{stateRoot:string;file:string});
  readonly handoffs:ContextHandoffs;
  close():void;
  active(chat:string):Conversation|null;
  hasConversations():boolean;
  owner(id:string):string|null;
  creationOwner(client:string):string|null;
  verifyDestination(chat:string,session:TaskSession):void;
  segments(chat:string):{revision:number;session:string;firstEvent:number;lastEvent:number|null}[];
  verifyActive(chat:string,revision:number,current:TaskSession):void;
  attempt(chat:string,request:SessionTransition):SessionReceipt|null;
  reserve(chat:string,request:SessionTransition,prepareWorkspace?:boolean):void;
  beginImport(chat:string,source:TaskSession,summary:ThreadSummary):void;
  activate(chat:string,request:SessionTransition,source:TaskSession,target:TaskSession,summary:ThreadSummary):SessionReceipt;
  known(session:string,source:string):{status:string;revision:number}|null;
  pinMessage(chat:string,revision:number,client:string):void;
  sourceCount(session:string):number;
  turn(chat:string,id:string):TurnView|null;
  saveTurn(chat:string,revision:number,session:string,source:string,turn:TurnView,bodies:Map<string,string>, options?:{provisional?:boolean;usage?:Record<string,number>|null}):void;
  observe(chat:string,revision:number,kind:'sent'|'accepted'|'cancelled'|'result'|'usage'|'unknown',source:string,ref:string|null):void;
  historyPage(chat:string,cursor?:string,limit?:number):TurnPage;
  items(chat:string,turn:string,cursor:string,activity?:boolean):HistoryItemsPage;
  content(chat:string,item:string,cursor:string):HistoryContentPage;
  updateSummary(chat:string,revision:number,summary:ThreadSummary):void;
  setArchived(chat:string,revision:number,archived:boolean):ThreadSummary;
  list(query:{group?:string;archived?:boolean;search?:string;view?:string;cursor?:string;limit?:number}):ThreadPage;
}
