import type {ProviderLaunch} from '../lib/provider-task-runtime.mjs';
export const startDirectChat:ProviderLaunch;
export const DIRECT_TOOL_FRAMING_BYTES:number;
export function directChatLimits(contextTokens?:number|null,outputTokens?:number|null):{contextTokens:number;outputTokens:number};
export function directToolFramingBytes(restoreLocal:boolean):number;
export function directAccountIdentity(key:string):string;
