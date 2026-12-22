import type {ProviderLaunch} from '../lib/provider-task-runtime.mjs';
export const startDirectChat:ProviderLaunch;
export function directChatLimits(contextTokens?:number|null,outputTokens?:number|null):{contextTokens:number;outputTokens:number};
export function directAccountIdentity(key:string):string;
