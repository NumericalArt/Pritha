import type {CursorProviderService} from './service.mjs';
import type {ProviderLaunch,ProviderRunOptions} from '../lib/provider-task-runtime.mjs';
export function startCursorRun(options:ProviderRunOptions,service:CursorProviderService):ReturnType<ProviderLaunch>;
