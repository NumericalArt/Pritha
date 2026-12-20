import fs from "node:fs";
import {resolvePrithaStatePathFrom} from "../lib/paths.mjs";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {ExecutionCoordinator} from "../lib/execution-coordinator.mjs";
import {ProviderHostTools} from "../lib/provider-host-tools.mjs";
import {readAgentCatalog,findCatalogAgent} from "./identity.mjs";
import {contractData} from "./contract.mjs";
import {factoryArtifact,factoryFail,factoryHash,factoryRead,readFactoryConversation,voiceFactoryPaths} from "./voice-factory-state.mjs";
import {configurationChange} from "./factory-configuration-revision.mjs";
import {readChildModelPolicy,saveChildModelPolicy} from "../lib/child-model-policy.mjs";
import {revokeChildModelConnection} from "../lib/child-model-broker.mjs";
import {acquireChildRuntimeLock} from "../lib/child-runtime-lock.mjs";

function bound(options,id){
  const record=findCatalogAgent(readAgentCatalog({...options,fresh:true}),id);
  if(!record?.projectPath || !record.contractSource || record.identityStatus==="conflict")throw factoryFail("factory_configuration_unavailable");
  const data=contractData(record.contractSource,options),scope={...options,slug:data.technicalSlug};
  const paths=voiceFactoryPaths(scope),state=readFactoryConversation(scope);
  if(paths.target!==record.projectPath || !state || state.agentId!==record.agentId)throw factoryFail("factory_configuration_unavailable");
  return {record,data,paths,state};
}
export function configurationView(options,id){
  const {record,data,paths,state}=bound(options,id);
  const old=state.improvement?.applied,applied=old||state;
  const contract=factoryArtifact(paths,applied,"contract");
  if(contract.sha256!==applied.contractApproval?.sha256 || contract.file!==record.contractSource)throw factoryFail("factory_configuration_document_changed");
  return {agentId:record.id,contract:contract.sha256,provider:data.childModelProvider,model:data.childModelId,phase:state.phase,canChangeModel:data.childModelConnection==="pritha" && data.childModelProvider!=="none",
    available:Boolean(!old && !state.running && state.preparation && state.localApplication?.status==="applied"),pending:old?state.improvement.configuration||null:null,
    policy:readChildModelPolicy({root:paths.root,stateRoot:paths.stateRoot,agentId:record.id})};
}
export function changeModelPolicy(options,id,changes){
  const {record,data}=bound(options,id);
  if(data.childModelConnection!=="pritha" || data.childModelProvider==="none")throw factoryFail("factory_configuration_unavailable");
  return saveChildModelPolicy({root:options.root,stateRoot:options.stateRoot,agentId:record.id},changes);
}
// Use the model/effort the operator originally selected for this applied delivery.
function buildSelection(paths,state) {
  const run=(state.improvement?.applied||state).runId;
  const ops=path.join(paths.directory,"operations");
  for(const entry of fs.readdirSync(ops,{withFileTypes:true}).filter(x=>x.isDirectory())){
    const directory=path.join(ops,entry.name);
    try{
      const req=JSON.parse(factoryRead(path.join(directory,"request.json"),ops));
      if(req.input.action!=="deliver" || req.chatId!==state.chatId || req.slug!==paths.slug || req.connectorId!==state.connectorId)continue;
      const result=JSON.parse(factoryRead(path.join(directory,"result.json"),ops,500000));
      if(result.state?.runId===run && req.model)return {model:req.model,effort:req.effort,preset:req.preset};
    }catch{continue;}
  }
  throw factoryFail("factory_build_configuration_unavailable");
}

/** Invoked by an authenticated owner request or the explicitly confirmed local CLI. */
export async function reviseAgentConfiguration(options,id,change,expectedContract,{resume=false,withdraw=false}={}) {
  const {data,record,state,paths}=bound(options,id),view=configurationView(options,id);
  if(view.contract!==expectedContract)throw factoryFail("factory_draft_changed");
  if(!resume && !withdraw){if(!view.available)throw factoryFail("factory_configuration_unavailable");configurationChange(data,change);}
  else if(!view.pending || factoryHash(view.pending)!==factoryHash(change))throw factoryFail("factory_configuration_document_changed");
  const selection=buildSelection(paths,state);
  const coordinator=new ExecutionCoordinator({stateRoot:paths.stateRoot,directory:path.join(paths.stateRoot===paths.root?resolvePrithaStatePathFrom(paths,"private"):paths.stateRoot,"codex-chat","execution")});
  const turnId="configuration_"+randomUUID(),{enabled,capacity}=coordinator.admission();
  if(!enabled){coordinator.close();throw factoryFail("factory_admission_closed");}
  const lease=coordinator.claim(["chat-binding:"+state.chatId,"workspace:"+paths.target],turnId,{kind:"turn",capacity,detail:{chatId:state.chatId,connectorId:state.connectorId}});
  if(!lease){coordinator.close();throw factoryFail("factory_configuration_busy");}
  try{
    const host=new ProviderHostTools({...options,cwd:paths.root,privateRoot:resolvePrithaStatePathFrom(paths,"private","owner-configuration"),
      turnId,chatId:state.chatId,connectorId:state.connectorId,coordinator,lease,factory:{slug:paths.slug,target:paths.target,...selection},
      factoryContinuation:"shadow",sandbox:"workspace-write",
      approve:({presentation})=>({decision:presentation.previousContract===expectedContract &&
        (withdraw?presentation.withdrawRequest===state.improvement.request:!resume && factoryHash(presentation.configuration)===factoryHash(change))?"accept":"decline"})});
    const invoke=async input=>{
      const response=await host.call("factory_step",input);
      const envelope=JSON.parse(response.content?.[0]?.text || "{}");
      if(response.isError || envelope.status==="failed" || envelope.status==="declined"){
        let code=envelope.text;
        try {code=JSON.parse(envelope.text)?.error || code;}catch{/* A short host error is already a code. */}
        throw factoryFail(typeof code==="string" && /^[a-z][a-z_]{1,100}$/.test(code)?code:"factory_configuration_step_failed");
      }
      const result=envelope.text ? JSON.parse(envelope.text) : envelope;
      if(response.isError || result.ok===false || result.error || result.status==="declined")throw factoryFail(result.error || "factory_configuration_step_failed");
      return result;
    };
    const finish = async operationId => {
      const lock=acquireChildRuntimeLock(paths.stateRoot,record.id,paths.root);
      if(!lock)throw factoryFail("factory_configuration_busy");
      try {
        const outcome=await invoke({action:"finish",operation_id:operationId});
        const installed=outcome.localApplication?.status==="applied" && !host.factory.state().improvement?.applied;
        if(installed && change.model)revokeChildModelConnection({root:paths.root,stateRoot:paths.stateRoot,agentId:record.id});
        return {applied:installed,phase:host.factory.state().phase,reason:outcome.localApplication?.reason || null};
      } finally {lock.release();}
    };
    if(withdraw){
      const lock=acquireChildRuntimeLock(paths.stateRoot,record.id,paths.root);if(!lock)throw factoryFail("factory_configuration_busy");
      try {await invoke({operation_id:turnId,action:"withdraw_configuration",configuration_request:state.improvement.request,expected_sha256:expectedContract});}
      finally {lock.release();}
      return {phase:host.factory.state().phase,applied:false,withdrawn:true};
    }
    if(!resume)await invoke({operation_id:turnId,action:"reconfigure",configuration:change,expected_sha256:expectedContract});
    if(resume && state.phase==="card-blocked" && state.runId)return await finish("finish_"+turnId);
    if(resume && state.phase==="scaffolded" && state.continuationPause==="deliver" && !state.runId){
      await invoke({action:"deliver",operation_id:"retry_"+turnId});
    }
    if(resume && state.phase==="delivery-blocked"){
      // A corrected disposable candidate can be checked without another builder request.
      await invoke({action:"verify",operation_id:"verify_"+turnId});
    }
    // A finite document/build sequence. Each step is journalled by the normal host
    // and stops at any owner decision, failed preflight, or exhausted budget.
    for(let i=0;i<10;i++){
      const saved=host.factory.state();
      if(!saved.improvement?.applied || saved.continuationPause)return {phase:saved.phase,applied:!saved.improvement?.applied,reason:saved.continuationPause || null};
      const next=host.factory.planContinuation({shadow:true});
      if(next?.kind!=="step" || !["approve_contract","create_outcome","prepare_product_trial","approve_outcome","deliver","verify","delivery_status","finish"].includes(next.action))return {phase:saved.phase,applied:false,reason:next?.reason||"factory_review_required"};
      const {kind,revision,operationId,...input}=next;
      if(next.action==="finish")return await finish(operationId);
      await invoke({...input,operation_id:operationId});
    }
    throw factoryFail("factory_configuration_step_limit");
  }finally{lease.release();coordinator.close();}
}
