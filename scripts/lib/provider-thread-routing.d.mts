import type { ProviderConnectorId } from './provider-profile.mjs';
export type ProviderRoute = { connectorId: ProviderConnectorId; modelId: string | null; transport?:string };
export class ProviderRouteError extends Error { code: string; status: number; retryable: boolean; }
export class ProviderThreadRouting {
  constructor(options: { stateRoot: string; directory: string });
  resolve(input: { clientThreadId: string; connectorId?: ProviderConnectorId; modelId?: string; transport?:string }, choose: () => { connectorId: ProviderConnectorId; modelId?: string | null; transport?:string }): ProviderRoute;
  withBindings<T>(keys:string[],exclusive:boolean,work:()=>T):T;
  close(): void;
}
