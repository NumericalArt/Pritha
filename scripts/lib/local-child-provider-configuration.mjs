// Bundled only for children whose Contract explicitly selects the managed local provider.
export function childProviderConfiguration(data={}) {
  const maxOutputTokens=Number(data.childMaxOutputTokens || 8192);
  if(data.childModelProvider!=="local" || data.childModelConnection!=="pritha" || typeof data.childModelId!=="string"
      || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,191}$/.test(data.childModelId) || !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens<1 || maxOutputTokens>16384) {
    throw Object.assign(new Error("Select an exact model on the managed local connection."),{code:"child_provider_configuration_invalid"});
  }
  return {schema:"pritha-child-model-v3",connectorId:"local",modelId:data.childModelId,label:"Local (llama.cpp)",
    baseUrl:"",keyName:"",connection:"pritha",maxOutputTokens,timeoutMs:180000,maxInputBytes:32768};
}
export function childModelIdentityMatches(_provider,selected,returned){ return selected===returned; }
