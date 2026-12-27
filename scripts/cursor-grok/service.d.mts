import type {TaskProviderHealth} from '../../interfaces/control-center/src/lib/codex-chat/driver-types';
import type {ProviderPreset} from '../lib/provider-profile.mjs';
type CursorModel={id:string;label:string;selection:'automatic'|'exact';efforts:string[]};
type CursorHealth=TaskProviderHealth & {models:CursorModel[];model:CursorModel|null;billing:{source:'native-account';tier:string|null}};
export class CursorProviderService {
  constructor(instance:{root:string;stateRoot:string});
  assertAccount(identity?:string):Promise<{signedIn:true;identity:string;tier:string|null}>;
  pinConfiguration(preset:ProviderPreset & {sandbox:string}):Promise<ProviderPreset & {sandbox:string;transport:'grok-build';credentialIdentity:string}>;
  require(preset:ProviderPreset):Promise<CursorHealth>;
  snapshot(preset:ProviderPreset):Promise<CursorHealth>;
}
