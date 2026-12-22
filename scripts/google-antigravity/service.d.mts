import type {TaskProviderHealth} from '../../interfaces/control-center/src/lib/codex-chat/driver-types';
import type {ProviderPreset} from '../lib/provider-profile.mjs';
export type GoogleModel={id:string;label:string;efforts:string[]};
export type GoogleSnapshot=TaskProviderHealth & {models:GoogleModel[];model:GoogleModel|null};
export class GoogleProviderService {
  constructor(instance:{root:string;stateRoot:string});
  assertAccount(identity?:string):Promise<void>;
  pinConfiguration(preset:ProviderPreset & {sandbox:string}):Promise<ProviderPreset & {sandbox:string;transport:'antigravity-cli';credentialIdentity:string}>;
  require(preset:ProviderPreset):Promise<GoogleSnapshot>;
  snapshot(preset:ProviderPreset):Promise<GoogleSnapshot>;
}
