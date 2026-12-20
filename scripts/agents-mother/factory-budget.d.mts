export type FactoryBudgetOptions={root:string;stateRoot:string;slug:string;chatId:string;connectorId:string;target?:string;agentParent?:string;initialMaxTokens?:number};
export type FactoryBudgetView={version:number;maxTokens:number;maxActiveMs:number;observedTokens:number;chargedTokens:number;remainingTokens:number;activeMs:number;remainingActiveMs:number;preparationTokens:number;buildTokens:number;usageKnown:boolean;uncertainAttempts:number;reservationTokens:number;elapsedMs:number;progressReview:boolean;warning:boolean;accounting:string;lastPreparationRequestTokens:number|null};
export type FactoryTokenLimit={requestId:string;expectedMaxTokens:number;maxTokens:number};
export class FactoryBudgetError extends Error {constructor(code:string);code:string;status:number;statusCode:number}
export const FACTORY_STABILITY_BUDGET:{readonly maxTokens:number;readonly maxActiveMs:number;readonly buildIterations:number;readonly buildElapsedMs:number};
export function readFactoryBudget(options:FactoryBudgetOptions):FactoryBudgetView;
export function factoryBuildHeadroom(budget:FactoryBudgetView,withParent:boolean):number;
export function setBoundFactoryTokenLimit(context:{root:string;stateRoot:string;agentParent?:string;connectorId:string;coordinator:import('../lib/execution-coordinator.mjs').ExecutionCoordinator},binding:{chatId:string;archived?:boolean;origin?:string;continuationEnabled?:boolean;workspace?:import('../lib/task-workspace.mjs').TaskWorkspace},change:FactoryTokenLimit):Promise<FactoryBudgetView>;
export class FactoryBudget {
  constructor(options:FactoryBudgetOptions);
  view():FactoryBudgetView;
  check():FactoryBudgetView;
  ensure(options?:{coordinator:{listIntents(options:Record<string,unknown>):Array<Record<string,any>>;claims():Array<{detail?:Record<string,any>}>}}):Promise<FactoryBudgetView>;
  checkpoint(id:string,phase:'preparation'|'build',snapshot:{requests:Array<Record<string,any>>}):Promise<FactoryBudgetView>;
  native(id:string,phase:'preparation'|'build',total?:number,activeDeltaMs?:number,lastRequestTokens?:number):Promise<FactoryBudgetView>;
  setTokenLimit(change:FactoryTokenLimit):Promise<FactoryBudgetView>;
  reconcileBuildUsage(id:string,proof:{goalTokens:number;cachedInputTokens:number;totalTokens:number;archiveSha256:string}):Promise<FactoryBudgetView>;
  extend(operationId:string,addition:{tokens?:number;activeMs?:number}):Promise<FactoryBudgetView>;
  observe(id:string,phase:'preparation'|'build',data:{observedTokens:number;chargedTokens:number;activeMs:number;usageKnown:boolean;source?:string},options?:{admission?:boolean;preserveParentHeadroom?:boolean}):Promise<FactoryBudgetView>;
  progress(evidence:string):Promise<FactoryBudgetView>;
}
