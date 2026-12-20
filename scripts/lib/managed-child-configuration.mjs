import { childProviderConfiguration as remote } from "./child-provider-configuration.mjs";
import { childProviderConfiguration as local } from "./local-child-provider-configuration.mjs";
export { childCredentialConfiguration } from "./child-provider-configuration.mjs";
export function childProviderConfiguration(data={}) {
  return data.childModelProvider==="local" ? local(data) : remote(data);
}
