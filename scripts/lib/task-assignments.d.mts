import type {RuntimeSettingsStore, RuntimeSettingsDocument} from './runtime-settings-store.mjs';
import type {TaskRoute,VoiceTaskRoute} from './provider-profile.mjs';
import type {TextFunction,TextRoute} from './assistant-text-routes.mjs';
export type ConsentMode = 'ask'|'remember'|'automatic'|'deny';
export type ConsentLevel = 'global'|'project'|'thread';
export type SummaryRoute = {connectorId:'neuraldeep';transport:'chat-completions';modelId:string;maxInputBytes:number;maxOutputTokens:number};
export type ConsentScope = {actor:string;project:string|null;chat?:string|null};
export type ConsentPatch = {expectedRevision:number;level:ConsentLevel;mode:ConsentMode|'inherit'};
export type AssignmentPatch = {expectedRevision:number} & (
  {function:'task.chat';route:TaskRoute|null} | {function:'voice.delegate';route:VoiceTaskRoute|null} |
  {function:'context.summary';route:SummaryRoute|null} | {function:TextFunction;route:TextRoute|null}
);
export type SummaryEvidence = {identity:string};
export type AssignmentView = {revision:number;taskChat:TaskRoute|null;voiceDelegate:VoiceTaskRoute|null;summary:SummaryRoute|null;helpPage:TextRoute|null;textDirect:TextRoute|null;projectVerified:boolean;threadVerified:boolean;
  rules:Record<ConsentLevel,ConsentMode|'inherit'>;effective:{mode:ConsentMode;source:ConsentLevel;version:number};remembered:boolean;destinationApproved:boolean};
export const CONSENT_MODES:readonly ConsentMode[];
export const SUMMARY_TRANSPORT:'chat-completions';
export function taskAssignment(value:unknown):TaskRoute|null;
export function voiceDelegateAssignment(value:unknown):VoiceTaskRoute|null;
export function summaryAssignment(value:unknown):SummaryRoute|null;
export function assignmentView(doc:RuntimeSettingsDocument,scope:ConsentScope):AssignmentView;
export type TextCatalogEvidence = {credential:string;models:{id:string;label:string}[]};
export function savedAssistantRoute(doc:RuntimeSettingsDocument,functionId:TextFunction):{id:string;route:TextRoute;credential:string}|null;
export function saveAssignment(store:RuntimeSettingsStore,scope:ConsentScope,patch:AssignmentPatch,evidence?:SummaryEvidence|TextCatalogEvidence):AssignmentView;
export function saveConsent(store:RuntimeSettingsStore,scope:ConsentScope,patch:ConsentPatch,evidence?:SummaryEvidence):AssignmentView;
export type SummaryReview = {revision:number;reviewId:string;route:SummaryRoute;requiresConfirmation:boolean};
export function checkSummaryInput(doc:RuntimeSettingsDocument,scope:ConsentScope,text:string):SummaryRoute;
export function reviewSummary(doc:RuntimeSettingsDocument,scope:ConsentScope,text:string,evidence:SummaryEvidence):SummaryReview;
export function dispatchReviewedSummary<T>(store:RuntimeSettingsStore,scope:ConsentScope,text:string,evidence:SummaryEvidence,approval:Pick<SummaryReview,'reviewId'|'revision'> & {confirm?:boolean},dispatch:(route:SummaryRoute)=>T):T;
