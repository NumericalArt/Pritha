export type ChildInteractionDefinition={path:string;examples:Record<string,unknown>[]};
export function childInteractionDefinition(projectPath:string,outcomeText:string):ChildInteractionDefinition|null;
export const TASK_CONTEXT_HEADER:'x-pritha-task-context';
export function requestChildProduct(options:{projectPath:string;upstream:string;definition:ChildInteractionDefinition;input:unknown;fetchImpl?:typeof fetch;signal?:AbortSignal;taskContext?:string}):Promise<{ok:boolean;status:number;output:unknown}>;
export function childProductChecks(projectPath:string,outcomeText:string):{verifierSha256:string;checks:{http?:Array<{path:string;input_json:Record<string,unknown>;expected_json?:unknown;expected_status?:number}>}}|null;
export function observeChildRuntime(projectPath:string,options?:{fetchImpl?:typeof fetch;signal?:AbortSignal;timeoutMs?:number}):Promise<{state:'running';upstream:string}|{state:'unavailable';reason:string}>;
