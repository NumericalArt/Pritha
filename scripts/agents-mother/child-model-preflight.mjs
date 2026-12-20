import path from "node:path";
import fs from "node:fs";
import { childProviderConfiguration } from "../lib/managed-child-configuration.mjs";
import { requestManagedChildModel, withLocalChildModel } from "../lib/managed-child-request.mjs";
import { readChildProvider } from "../lib/child-model-client.mjs";
import { readPrithaChildCredential } from "../lib/pritha-child-credentials.mjs";
import { atomicWriteFile } from "../lib/atomic-file.mjs";
import { FactoryBudget } from "./factory-budget.mjs";
import { factoryRead } from "./voice-factory-state.mjs";

export async function preflightFactoryChild(data, paths, state, operation, dependencies={}) {
  const config=childProviderConfiguration(data);
  if(!config)return {status:"not-required"};
  const file=path.join(paths.directory,"model-preflight-"+operation+".json");
  if(fs.existsSync(file)){
    const prior=JSON.parse(factoryRead(file,paths.directory));
    if(prior.contract!==state.contractApproval.sha256 || prior.status!=="ready")throw Object.assign(new Error("Review the previous model preflight before retrying."),{code:prior.error || "provider_preflight_unconfirmed"});
    return prior;
  }
  const budget=dependencies.budget || new FactoryBudget({...paths,agentParent:paths.parent,chatId:state.chatId,connectorId:state.connectorId});
  const maxTokens=Math.min(config.maxOutputTokens,128),reservation=128+maxTokens;
  const receipt={contract:state.contractApproval.sha256,provider:config.connectorId,model:config.modelId,status:"pending",checkedAt:new Date().toISOString()};
  const started=Date.now(),id="child-preflight:"+operation;
  let dispatched=false;
  try{
    const key=config.connectorId==="local"?undefined:config.connection==="pritha"
      ? await (dependencies.readCredential || readPrithaChildCredential)(config.connectorId,paths) : readChildProvider(paths.target).apiKey;
    const run=dependencies.withLocal || withLocalChildModel;
    const signal=AbortSignal.timeout(20000);
    const result=await run(config,{...paths,timeoutMs:20000,signal},localBaseUrl=>(dependencies.request || requestManagedChildModel)(config,{messages:[{role:"user",content:"Reply with OK."}],maxTokens},{
      apiKey:key,localBaseUrl,signal,policy:{totalMs:19000},fetchImpl:dependencies.fetchImpl,
      onDispatch:async()=>{
        await budget.observe(id,"preparation",{source:"provider-request-receipts",usageKnown:false,observedTokens:0,chargedTokens:reservation,activeMs:0},{admission:true});
        atomicWriteFile(file,JSON.stringify(receipt));dispatched=true;
      }
    }));
    if(!result.content?.some(item=>item.type==="text" && item.text.trim()))throw Object.assign(new Error("Empty model response."),{code:"provider_response_incomplete"});
    if(result.usageKnown)await budget.observe(id,"preparation",{source:"provider-request-receipts",usageKnown:true,observedTokens:result.usage.totalTokens,chargedTokens:result.usage.totalTokens,activeMs:Date.now()-started});
    const complete={...receipt,status:"ready",usageKnown:result.usageKnown};atomicWriteFile(file,JSON.stringify(complete));return complete;
  }catch(error){
    const code=error.code==="operator_cancel"?"provider_timeout":/^(provider_|runtime_identity_|factory_)[a-z_]+$/.test(error.code || "")?error.code:"provider_preflight_failed";
    atomicWriteFile(file,JSON.stringify({...receipt,status:"failed",dispatched,error:code}));
    throw Object.assign(new Error("Child model preflight failed before the build: "+code),{code});
  }
}
