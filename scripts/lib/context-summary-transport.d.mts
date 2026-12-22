import type {RuntimeSettingsStore} from './runtime-settings-store.mjs';
import type {ConsentScope,SummaryRoute,SummaryReview,SummaryEvidence} from './task-assignments.mjs';
export class ContextSummaryTransport {
  constructor(options:{root:string;stateRoot:string;privateRoot:string});
  models():Promise<{id:string;contextTokens:number;outputTokens:number}[]>;
  evidence(route:SummaryRoute|null):Promise<SummaryEvidence>;
  review(store:RuntimeSettingsStore,scope:ConsentScope,text:string):Promise<SummaryReview>;
  send(store:RuntimeSettingsStore,scope:ConsentScope,text:string,approval:{revision:number;reviewId:string;confirm?:boolean}):Promise<unknown>;
}
