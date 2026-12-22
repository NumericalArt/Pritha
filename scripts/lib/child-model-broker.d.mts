import type {ChildProviderConfiguration} from './child-provider-configuration.mjs';
export type ChildModelGrant={agentId:string;projectPath:string;contractHash:string;configuration:ChildProviderConfiguration};
export function readChildModelConfiguration(root:string):ChildProviderConfiguration;
export function issueChildModelConnection(options:{root:string;stateRoot:string;agentId:string;projectPath:string;configuration:ChildProviderConfiguration;contractHash:string;port:number}):Record<string,string>;
export function readChildModelLastRequest(options:{root:string;stateRoot:string;agentId:string}):{state:string;at:string}|null;
export function readChildModelUseEvidence(options:ChildModelGrant & {root:string;stateRoot:string}):'observed'|'unobserved'|'unavailable';
export function revokeChildModelConnection(options:{root:string;stateRoot:string;agentId:string;expectedToken?:string}):void;
export function readChildModelUsage(options:{root:string;stateRoot:string;agentId:string}):{createdAt:string;requests:number;tokens:number;unknown:number;active:boolean}|null;
export function serveChildModel(options:{root:string;stateRoot:string;token:string;request:unknown;readCredential:(provider:string)=>string|Promise<string>;validateGrant:(grant:ChildModelGrant)=>boolean;fetchImpl?:typeof fetch;signal?:AbortSignal}):Promise<unknown>;
