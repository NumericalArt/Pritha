import path from "node:path";
import { readFileSync } from "node:fs";
import { withFileLock, atomicWriteFile } from "../lib/atomic-file.mjs";
import { childProviderConfiguration } from "../lib/managed-child-configuration.mjs";
import { declaredFactoryPorts } from "./agent-ports.mjs";
import { apiProcessPortConfiguration } from "./scaffold/api-process.mjs";
import { writeUniqueArtifact } from "./artifact-selection.mjs";
import { factoryArtifact, factoryFail, factoryHash, factoryRead } from "./voice-factory-state.mjs";
import { contractData } from "./contract.mjs";

export function configurationChange(data, change) {
  const keys = Object.keys(change || {}).sort().join(",");
  if (keys === "port" && Number.isSafeInteger(change.port) && change.port >= 1024 && change.port <= 65535) {
    const {variable, port} = apiProcessPortConfiguration(data);
    if (change.port === port) throw factoryFail("factory_configuration_unchanged");
    return { previous: {port}, next: {port:change.port}, variable,
      note: "Change the default of "+variable+" to "+change.port+" and update the manifest, environment example, runtime, tests and usage instructions. Preserve managed Start/Stop and the product examples." };
  }
  if (keys === "model,provider" && data.childModelConnection === "pritha" && childProviderConfiguration(data)) {
    const model = childProviderConfiguration({...data,childModelId:change.model,childModelProvider:change.provider});
    if (!model || model.modelId !== change.model || model.connectorId !== change.provider) throw factoryFail("factory_configuration_invalid");
    if (data.childModelProvider === change.provider && data.childModelId === change.model) throw factoryFail("factory_configuration_unchanged");
    return {previous:{provider:data.childModelProvider,model:data.childModelId},next:{provider:model.connectorId,model:model.modelId},
      note:"Update the project's managed runtime/provider.json and host-provided client files to match the new approved child model. Keep the existing product examples and maximum output limit."};
  }
  throw factoryFail("factory_configuration_invalid");
}

function replaceLine(text, pattern, replacement) {
  if ([...text.matchAll(new RegExp(pattern.source, "gm"))].length !== 1) throw factoryFail("factory_configuration_document_changed");
  return text.replace(pattern, () => replacement);
}

/** Issue a successor to the exact approved Contract. All non-configuration obligations
 * are copied verbatim. The caller holds the session and child workspace leases. */
export function createConfigurationRevision(paths,state,input) {
  const original = factoryArtifact(paths,state,"contract");
  if (original.sha256 !== input.expected_sha256 || original.sha256 !== state.contractApproval.sha256) throw factoryFail("factory_draft_changed");
  const data = contractData(original.file,{root:paths.root});
  const change = configurationChange(data,input.configuration);
  return withFileLock(path.join(paths.memory,"factory-port-allocation"), () => {
    if (change.next.port && (declaredFactoryPorts(paths).has(change.next.port) || change.next.port === Number(process.env.PRITHA_CONTROL_CENTER_PORT))) throw factoryFail("factory_port_in_use");
    const approvalId = factoryHash([original.sha256,change.next,input.operation_id]);
    const date = new Date().toISOString().slice(0,10);
    const file = writeUniqueArtifact(path.join(path.dirname(original.file),date+"-"+paths.slug+"-agent-contract.md"), ({artifactId}) => {
      let text = original.text.replace(/^(?:factory_revision_of|factory_proposal_revision|factory_configuration_revision|factory_configuration_request):[^\n]*\n/gm,"");
      text = replaceLine(text,/^id: .+$/m,"id: "+artifactId+"\nfactory_revision_of: "+JSON.stringify(data.fm.id)+"\nfactory_proposal_revision: "+((Number(data.fm.factory_proposal_revision)||0)+1)+"\nfactory_configuration_revision: "+(change.next.port?"port":"model")+"\nfactory_configuration_request: "+approvalId);
      text = replaceLine(text,/^status: accepted$/m,"status: draft");
      text = replaceLine(text,/^updated: .+$/m,"updated: "+date);
      if (change.next.port) {
        const field=/^- \x60?\.env\.example\x60? variables: .+$/m;
        const old=text.match(field)?.[0] || "";
        const declaration=new RegExp("\\b"+change.variable+"="+change.previous.port+"\\b");
        if (!declaration.test(old)) throw factoryFail("factory_configuration_document_changed");
        text=replaceLine(text,field,old.replace(declaration,change.variable+"="+change.next.port));
      } else {
        text=replaceLine(text,/^- Child model provider: .+$/m,"- Child model provider: "+change.next.provider);
        text=replaceLine(text,/^- Child model ID: .+$/m,"- Child model ID: "+change.next.model);
      }
      return text;
    });
    const text=readFileSync(file.path,"utf8");
    atomicWriteFile(path.join(paths.directory,"configuration-history",approvalId+".json"),JSON.stringify({
      requestedBy:"user",requestedAt:new Date().toISOString(),operation:input.operation_id,contract:original.file,priorSha256:original.sha256,
      appliedHead:state.localApplication.to,change:change.next,successor:file.path,draftSha256:factoryHash(text)
    }));
    return {...change,request:approvalId,path:file.path,sha256:factoryHash(text)};
  });
}

export function preparedContractHash(paths,state) {
  const saved=state.preparation?.contractDraftSha256,revision=state.improvement;
  if(!revision?.configuration || !revision.applied || !/^[a-f0-9]{64}$/.test(revision.request || ""))return saved;
  const receipt=JSON.parse(factoryRead(path.join(paths.directory,"configuration-history",revision.request+".json"),paths.directory));
  if(receipt.successor!==state.contract || receipt.contract!==revision.applied.contract ||
      receipt.priorSha256!==revision.applied.contractApproval.sha256 || receipt.requestedBy!=="user" ||
      ![receipt.draftSha256,revision.applied.preparation.contractDraftSha256].includes(saved))throw factoryFail("factory_configuration_document_changed");
  return receipt.draftSha256;
}

export async function withdrawConfiguration(paths,state,input,delivery,options) {
  const revision=state.improvement,applied=revision?.applied;
  if(!applied?.contract || !revision.configuration || revision.request!==input.configuration_request ||
      applied.contractApproval.sha256!==input.expected_sha256)throw factoryFail("factory_configuration_document_changed");
  const receipt=JSON.parse(factoryRead(path.join(paths.directory,"configuration-history",revision.request+".json"),paths.directory));
  if(receipt.successor!==state.contract || receipt.contract!==applied.contract || receipt.appliedHead!==applied.localApplication.to ||
      receipt.operation===undefined || !/^[A-Za-z0-9_-]{8,128}$/.test(receipt.operation))throw factoryFail("factory_configuration_document_changed");
  const prior=JSON.parse(factoryRead(path.join(paths.directory,"improvement-history",receipt.operation+".json"),paths.directory)).state;
  if(prior.contract!==applied.contract || prior.runId!==applied.runId || prior.localApplication.to!==receipt.appliedHead ||
      prior.target!==state.target || prior.chatId!==state.chatId || prior.connectorId!==state.connectorId)throw factoryFail("factory_configuration_document_changed");
  const {verifiedFirstUse}=await import("./factory-first-use.mjs");
  const {validateFactoryDelivery,requireFactoryApprovals}=await import("./voice-factory-state.mjs");
  requireFactoryApprovals(paths,prior);
  const old=validateFactoryDelivery(paths,prior,delivery.deliveryStatus(prior.runId,options));
  const evidence=verifiedFirstUse(paths,prior,old);
  if(!evidence || evidence.directory!==paths.target || evidence.commit!==receipt.appliedHead)throw factoryFail("factory_configuration_source_changed");
  if(state.runId){
    const run=validateFactoryDelivery(paths,state,delivery.deliveryStatus(state.runId,options));
    if(run.state.budget.unaccounted_attempts?.length || !["blocked","abandoned","cancelled","failed","verified","awaiting_acceptance"].includes(run.state.status))throw factoryFail("factory_configuration_busy");
    if(run.state.status==="blocked") {
      const stopped=await delivery.resumeDelivery(state.runId,{...options,answer:"stop-run",answeredBy:"user"});
      if(stopped.state.status!=="abandoned" && stopped.state.status!=="cancelled")throw factoryFail("factory_configuration_busy");
    }
  }
  const record={request:revision.request,artifact:state.contract,hash:factoryArtifact(paths,state,"contract").sha256,
    parent:applied.contract,priorHash:input.expected_sha256,run:state.runId||null,at:new Date().toISOString()};
  atomicWriteFile(path.join(paths.directory,"configuration-history",record.request+"-withdrawn.json"),JSON.stringify(record));
  // Restore the applied session's references. Every candidate document, run,
  // receipt and budget entry remains available for an independent audit.
  for(const key of ["contract","contractApproval","outcome","outcomeApproval","preparation","improvement","phase","runId","localApplication","continuationPause","hostVerifiedIteration","childModelPreflight"]){
    if(Object.hasOwn(prior,key))state[key]=prior[key];else delete state[key];
  }
  return {withdrawn:true,appliedHead:receipt.appliedHead,phase:state.phase};
}
