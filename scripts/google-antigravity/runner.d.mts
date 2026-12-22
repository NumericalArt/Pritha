import type {GoogleProviderService} from './service.mjs';
import type {ProviderLaunch,ProviderRunOptions} from '../lib/provider-task-runtime.mjs';
export function startGoogleRun(options:ProviderRunOptions,service:GoogleProviderService):ReturnType<ProviderLaunch>;
