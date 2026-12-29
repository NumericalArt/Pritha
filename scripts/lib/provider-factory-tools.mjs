import {fileURLToPath as factoryModulePath} from 'node:url';
import {configurationChange,preparedContractHash} from '../agents-mother/factory-configuration-revision.mjs';
import {creationAuthority,hasCreationAuthority,hasDelegatedContract} from '../agents-mother/factory-creation-authority.mjs';
import {nextFactoryAction,factoryOperationId,supportsLocalApiContinuation} from '../agents-mother/factory-continuation.mjs';
import {RESUMABLE_BUILD_STEPS} from '../agents-mother/factory-interruption.mjs';
import {improving,improvementAvailability} from '../agents-mother/factory-improvement.mjs';
import {deliveryExplanation} from '../agents-mother/delivery-explanation.mjs';
import {validateOutcomeSpecText} from '../agents-mother/outcome-spec.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {privateStateDirectory,privateStateFile} from './private-state-path.mjs';
import {atomicWriteFile,atomicCompareAndSwapFile} from './atomic-file.mjs';
import {providerProcessEnvironment,createProviderTemporaryDirectory} from './provider-process-environment.mjs';
import {resolvePrithaPython} from './python-runtime.mjs';
import {spawnSupervisedCli} from '../neuraldeep/process-supervisor.mjs';
import {normalizeInterviewBrief,validateInterviewBrief,INTERVIEW_BRIEF_TEXT_FIELDS} from '../agents-mother/interview-brief.mjs';
import { listFamilyDictionaries } from '../family-memory/storage.mjs';
import { familyGrantInstructions } from '../family-memory/policy.mjs';
import {COMMUNICATION_MODES,COMMUNICATION_FALLBACKS,COMMUNICATION_DATA_SCOPES,MAX_CONSUMED_CAPABILITIES} from '../agents-mother/communication.mjs';
import {RUNTIME_FAMILIES,SERVICE_MODES,contractData,validateContract} from '../agents-mother/contract.mjs';
import {redactSensitiveText,quarantineUntrustedInstructionText} from './redaction.mjs';
import {scaffoldCapability,assertScaffoldCapability} from '../agents-mother/scaffold/capabilities.mjs';
import {productExamples,validateProductTrial,reviewProductTrials,PRODUCT_HOST_CHECKS} from '../agents-mother/factory-product-trial.mjs';
import {localApplicationAuthorized} from '../agents-mother/factory-local-application-policy.mjs';
import {voiceFactoryPaths,loadVoiceFactory,validateVoiceFactory,factoryArtifact,factoryRead,factoryHash,factoryFail,requireFactoryApprovals,validateFactoryBudgetProposal,validateFactoryDelivery,patchFactoryDraft,FACTORY_BUILD_EFFORTS,validateFactoryBuildEffort,inheritedFactoryBuildEffort} from '../agents-mother/voice-factory-state.mjs';
import {deliveryStatus} from '../agents-mother/delivery-loop.mjs';
import {neuralDeepExecutionProfile} from '../neuraldeep/model-execution-profile.mjs';
import {FactoryBudget,factoryBuildHeadroom,readFactoryBudget,FACTORY_STABILITY_BUDGET} from '../agents-mother/factory-budget.mjs';
import {prithaChildConnections} from './pritha-child-credentials.mjs';
import {childModelRetirement} from './child-model-aliases.mjs';
import {declaredFactoryPorts,suggestAgentPort} from '../agents-mother/agent-ports.mjs';
import {factoryDraftRepair} from '../agents-mother/factory-draft-repair.mjs';
import {proposalRevisionAvailable} from '../agents-mother/factory-proposal-revision.mjs';
import {PRODUCT_PROPOSAL_SCHEMA,FactoryProductProposalError,validateProductProposal,compileProductProposal} from '../agents-mother/factory-product-proposal.mjs';
import {DELEGATION_CHOICES,delegationDecision,factoryPeerStatus} from '../agents-mother/factory-peer-design.mjs';
import {factoryConnectionDesign, factoryConnectionHandoff} from '../agent-communication/registration-suggestions.mjs';
import {deliveryBudgetExtensionAllowed,recordedDeliveryBudgetBlocker,deliveryUsageSettlement,deliveryProgressStall} from '../agents-mother/delivery-ledger.mjs';

// Which fields a budget extension must carry for this ledger now. Status and
// the delivery_extend check use the same answer, so the model is not refused
// for a limit it could not see: on 2026-11-15 a lapsed time window rejected
// three requests that added only tokens, with no word about time.
function budgetExtensionNeeds(ledger,{tokenPause=false,additions={tokens:0,iterations:0,elapsed_ms:0},now=Date.now()}={}){
  const budget=ledger.budget,endsAt=Date.parse(ledger.created_at)+budget.max_elapsed_ms,ended=Number.isFinite(endsAt) && now>=endsAt;
  const requiredFields=[];
  if(tokenPause && !additions.tokens || budget.max_tokens+additions.tokens<=budget.tokens_used)requiredFields.push('add_tokens');
  if(budget.max_iterations+additions.iterations<=ledger.iteration)requiredFields.push('add_iterations');
  if(ended && !additions.elapsed_ms)requiredFields.push('add_elapsed_ms');
  return {requiredFields,tokensUsed:budget.tokens_used,tokenLimit:budget.max_tokens,iterationsUsed:ledger.iteration,iterationLimit:budget.max_iterations,
    ...(Number.isFinite(endsAt)?{timeWindowEndsAt:new Date(endsAt).toISOString(),timeWindowEnded:ended}:{})};
}

// A CLI checkout executes its own reviewed worker. A bundled server uses
// the worker in its selected instance source tree.
function workerFile(root){
  const source=path.dirname(factoryModulePath(import.meta.url));
  const file=path.join(source,'..','agents-mother','voice-factory-worker.mjs');
  return path.basename(source)==='lib' && path.basename(path.dirname(source))==='scripts' && fs.existsSync(file)?file:path.join(root,'scripts','agents-mother','voice-factory-worker.mjs');
}

const actions=['withdraw_configuration','reconfigure','status','read_artifact','propose','improve','continue','init','write_draft','patch_draft','approve_contract','create_outcome','prepare_product_trial','approve_outcome','research','research_status','research_decide','research_collect','research_recover','research_apply','scaffold_plan','scaffold','scaffold_refresh','configure_build','configure_build_model','deliver','delivery_status','delivery_resume','delivery_extend','verify','finish'];
const readonly=new Set(['status','read_artifact','scaffold_plan']);
const workflowSteps=new Set(['propose','improve','continue','init','write_draft','patch_draft','create_outcome','prepare_product_trial','research','research_status','research_decide','research_collect','research_recover','research_apply','scaffold_plan','scaffold','scaffold_refresh','deliver','delivery_status','verify','finish']);
const textFields=Object.entries(INTERVIEW_BRIEF_TEXT_FIELDS);
const briefTextPaths=new Set(textFields.flatMap(([group,keys])=>keys.map(key=>group+'.'+key)));
class FactoryBriefInputError extends Error {
  constructor(field){super('A factory brief field must be text.');this.code='factory_brief_text_required';this.field=field;}
}
class FactoryBriefValidationError extends Error {
  constructor(issues){super('The factory brief needs correction.');this.code='factory_brief_incomplete';this.issues=issues;}
}
class FactoryContractValidationError extends Error {
  constructor(issues){super('The Contract needs correction before review.');this.code='factory_contract_invalid';this.issues=issues;}
}
class FactoryActionInputError extends Error {
  constructor(action,input){
    super('Use the fields for this factory action.');this.code='factory_input_invalid';this.action=actions.includes(action)?action:'status';
    if(input && typeof input==='object' && !Array.isArray(input)){
      const allowed=['operation_id','action',...(fields[this.action] || [])];
      this.correction={missingFields:['action',...(requiredFields[this.action] || [])].filter(key=>input[key]===undefined),
        unexpectedFieldCount:Object.keys(input).filter(key=>!allowed.includes(key)).length,
        operationIdValid:/^[A-Za-z0-9_-]{8,128}$/.test(input.operation_id || '')};
    }
  }
}
// The product Trial validator attaches a host-authored sentence that names the
// violated rule and, where relevant, the example index. It never quotes example
// content; the usual text guards still apply before it reaches a model.
function productTrialDetail(error){
  return /^factory_product_trial_[a-z_]+$/.test(error?.code || '') && typeof error.detail==='string' && error.detail
    ? {detail:quarantineUntrustedInstructionText(redactSensitiveText(error.detail)).slice(0,400)} : {};
}
export function factoryBriefErrorDetail(error){
  if(error?.code==='factory_requested_port_invalid')return {error:error.code,field:'brief.technical.port',hint:'Ask the operator to send one HTTP port from 1 to 65535 on its own line, for example “HTTP port: 3120”.'};
  if(error?.code==='factory_proposal_profile_unsupported')return {error:error.code,hint:'The structured controller supports local API/process children with no repository adoption or autostart and either no model or a Pritha connection. Continue this saved draft with read_artifact, write_draft and the custom approval workflow; do not create a second child.'};
  if(error instanceof FactoryProductProposalError)return {error:error.code,field:error.field,hint:error.message+' Correct this field in factory_propose, preserving the rest of the brief and limits. The host supplies paths, ports, coverage IDs and approval hashes. No document was approved.'};
  if(error?.code==='factory_usage_decision_unavailable')return {error:error.code,hint:'This build has no finished attempt that can be counted at its reservation. Read factory_status.delivery for the options that apply now. Nothing was changed by this call.'};
  if(error?.code==='factory_delivery_already_started')return {error:error.code,hint:'This agent already has its build; a second build cannot be started this way. To change how a built agent behaves read factory_status.nextStep.revisionAfterBuild and use factory_improve with revised product examples. Nothing was changed by this call.'};
  if(error?.code==='factory_improvement_unavailable'){
    const reason=/^[a-z_]{1,40}$/.test(error.reason || '')?error.reason:'unavailable';
    const hints={accepted:'The user accepted this result; an accepted agent is not changed from this chat.',custom_workflow:'Only an agent created through factory_propose keeps the examples a revision starts from.',
      not_built:'The agent has no build yet; continue its creation instead.',not_applied:'The verified build is not applied to the project yet; complete finish first.',build_in_progress:'Its build is still in progress; let it finish or resolve its decision first.',
      build_ended:'Its build ended without a verified result, so there is no applied version to revise.',improvement_in_progress:'A revision is already being prepared or built; let it finish, or resolve its decision, before starting another.',
      step_unconfirmed:'An earlier step has not confirmed its result; call factory_continue first.'};
    return {error:error.code,reason,hint:(hints[reason] || 'The agent cannot be revised in its current state.')+' Read factory_status. Nothing was changed by this call.'};
  }
  if(error?.code==='factory_improvement_note_required')return {error:error.code,hint:'require_code_change asks for a repair that no example shows, so the builder knows it only from note. Send factory_improve again with a note that says what to repair. Nothing was changed by this call.'};
  if(error?.code==='factory_improvement_unchanged')return {error:error.code,hint:'These product examples are the same as those of the applied version, so there is nothing to build. Change an example, or request a code repair with require_code_change and a repair note. Nothing was changed by this call.'};
  if(error?.code==='factory_delegation_choice_required')return {error:error.code,field:'delegation_choice',allowed:[...DELEGATION_CHOICES],hint:'This instance has capabilities of other agents, or the Contract delegates, so the decision must say how the agent gets that work. Read factory_status.peerCapabilities, then call factory_research_decide with answer and delegation_choice. Nothing was recorded and nothing was built.'};
  if(error?.code==='factory_delegation_choice_mismatch')return {error:error.code,field:'delegation_choice',hint:(error.detail==='contract-delegates'
    ?'The accepted Contract declares delegation, so the recorded choice is delegate. To build an agent that does this work itself, resend factory_propose without brief.communication and without peer_output examples, using the same identity and build limits.'
    :'The Contract declares no delegation, so delegate cannot be recorded. To delegate, resend factory_propose with brief.communication {mode: "client", consumes: [reference]} and a successful example with peer_output, using the same identity and build limits; otherwise choose implement-locally or shared-library.')+' Nothing was recorded and nothing was built.'};
  if(error?.code==='factory_step_unconfirmed')return {error:error.code,hint:'An earlier factory step has not confirmed its result, and its process could not be proven to have exited or it is not a build step. Nothing was changed by this call. Read factory_status: nextStep names the recovery. Do not repeat the step and do not start another agent.'};
  if(error?.code==='factory_proposal_changed')return {error:error.code,hint:'Read factory_status.proposalRevision and the current documents. If revision is available, submit the corrected complete brief and examples with factory_propose using the same identity and build limits. Pritha-owned preparation can create a new version before scaffold. User-reviewed decisions and an existing child cannot be silently replaced.'};
  if(error?.code==='factory_proposal_budget_changed')return {error:error.code,hint:'A proposal correction does not change build or workflow limits. Read factory_status.contractSettings.buildBudget and resend those exact limits. All previous usage remains charged.'};
  if(error?.code==='factory_draft_changed' || error?.code==='factory_contract_revision_required')return {error:error.code,hint:'Read factory_status and the current artifact. For a draft, use its current expected_sha256. For an accepted Pritha-owned proposal before scaffold, use factory_propose with the corrected complete brief and examples when proposalRevision.available is true. Direct patch/write cannot rewrite an accepted artifact; propose creates its successor and retains the old version.'};
  if(error?.code==='factory_managed_stop_trial_required')return {error:error.code,hint:'Call prepare_product_trial to include the host-owned managed Stop verifier. Preserve both independent verifiers and review the updated Outcome before approval. Product JSON alone does not prove safe process ownership.'};
  if(error?.code==='factory_product_trial_coverage_invalid')return {error:error.code,...productTrialDetail(error),hostChecks:PRODUCT_HOST_CHECKS,hint:'Use HTTP/CLI covers only for behavior exercised by those JSON cases. Bind lifecycle requirements through trial.host_checks: model_connection, managed_start and managed_stop each take requiredCoverage IDs for that protected host check. Read the Outcome again; never add an unsupported Covers claim.'};
  if(error instanceof FactoryContractValidationError)return {error:error.code,issues:error.issues.slice(0,20).map(issue=>quarantineUntrustedInstructionText(redactSensitiveText(issue)).slice(0,500)),hint:'Correct the draft with write_draft and its current SHA-256, then request Contract approval again. No approval card was created and no document was accepted.'};
  if(error?.code==='scaffold_adapter_unavailable' && error.capability)return {error:error.code,capability:error.capability,hint:'The draft cannot be approved with this interface/runtime combination. Revise the draft and read scaffold_plan before requesting Contract approval.'};
  if(error?.code==='factory_product_trial_port_mismatch' && /^[A-Z][A-Z0-9_]{0,95}_PORT$/.test(error.expectedPortVariable || ''))return {error:error.code,field:'trial.http[].port_variable',expected:error.expectedPortVariable,hint:'Use this exact Contract port variable in every HTTP case. Keep argv as ["node","scripts/server.mjs"], all distinct inputs and their exact expected_json. The Outcome and verifier were not changed.'};
  if(error?.code==='factory_child_connection_missing')return {error:error.code,hint:'The selected child API connection is not configured in this Pritha instance. Read status.childConnections. Use an already configured connection if it matches the user request, or show the matching Pritha Settings connection once before Contract approval. A Codex or Claude Code subscription is not a child API key. Never copy keys into the child or claim a live model is available.'};
  if(error?.code==='factory_product_trial_model_proof_required')return {error:error.code,...productTrialDetail(error),hint:'Every successful LLM example needs model_output: the simulated provider response, and expected_json: the result the agent must return from that response. Include __PRITHA_MODEL_TEXT__ in both for free-text passthrough; model-led enum/classification examples may use exact values. Legacy reviewed workflows require that marker. Correct product examples with factory_propose, or rebuild a custom draft verifier with prepare_product_trial. This protected local responder verifies integration, not a live paid model answer. Never replace the product model call with fixed answers.'};
  if(/^factory_(?:product_trial|trial_inputs)_/.test(error?.code || '')){
    const detail=productTrialDetail(error);
    // Name the violated rule first: a generic instruction leaves a builder
    // repeating the same request. A new local API child corrects its examples
    // through factory_propose; only a custom draft rebuilds its verifier by hand.
    return {error:error.code,...detail,hint:(detail.detail?'Correct the rule named in detail. ':'')+'For a new local API child resubmit the complete brief and product examples with factory_propose; the host prepares the Outcome, verifier, commands and port itself. A custom draft workflow instead uses prepare_product_trial with the exact draft Outcome hash and declarative HTTP/CLI requests and expected_json, then reads the resulting Outcome and verifier before its separate approval. Structural smoke alone cannot approve an API product.'};
  }
  if(error?.code==='factory_build_effort_unsupported')return {error:error.code,supportedEfforts:(error.supportedEfforts || []).filter(effort=>FACTORY_BUILD_EFFORTS.includes(effort)),hint:'Read factory_status.buildExecution and choose a supported effort with factory_configure_build. The provider, model, documents and budgets remain unchanged; operator approval is required.'};
  if(error?.code==='factory_budget_insufficient' && error.budgetNeeds)return {error:error.code,...error.budgetNeeds,
    hint:'No approval was requested and the limits are unchanged. Call factory_delivery_extend again with expected_version and every field in requiredFields set to a positive amount, keeping the amounts the user chose. '
      +(error.budgetNeeds.timeWindowEnded?'The run time window has ended, so add_elapsed_ms is required: it opens a fresh window of that length when the user approves (3600000 is one hour). ':'')
      +'Tell the user what is being requested; do not report the extension as done until the tool confirms it.'};
  // These messages come only from the host validator, never from provider text.
  const patchHints={factory_patch_invalid:'Use 1–8 literal from/to edits and the current artifact SHA-256. The host computes the result hash; expected_result_sha256 is optional. No draft was written.',factory_patch_not_unique:'Each from text must occur exactly once at its step; read the current draft and use a larger literal match. No draft was written.',factory_patch_hash_mismatch:'The edits do not produce the supplied optional result hash. Omit expected_result_sha256 to let the host compute it; retain the exact current expected_sha256. No draft was written.'};
  if(Object.hasOwn(patchHints,error?.code))return {error:error.code,hint:patchHints[error.code]};
  if(error instanceof FactoryActionInputError)return {error:error.code,action:error.action,allowedFields:['operation_id','action',...(fields[error.action] || [])],requiredFields:['action',...(requiredFields[error.action] || [])],...(error.correction || {}),suggestedTool:'factory_'+error.action,hint:(error.action==='delivery_extend'?'Nothing was requested. Call factory_delivery_extend with expected_version plus the add_tokens, add_iterations or add_elapsed_ms amounts the user chose, and no other fields; factory_status.nextStep.budgetExtension.requiredFields names the ones this run needs. ':'')+'Prefer the dedicated factory_'+error.action+' tool: its schema requires exactly the fields for this action. Optional legacy operation_id: 8–128 letters, digits, _ or -. For a new local API child use propose with brief, product examples and build_token_budget; init remains available for custom workflows. write_draft only revises an existing artifact using its expected_sha256 and complete content.'};
  if(error instanceof FactoryBriefValidationError)return {error:error.code,issues:error.issues};
  return error instanceof FactoryBriefInputError && briefTextPaths.has(error.field)
    ? {error:error.code,field:'brief.'+error.field,expected:'string'} : null;
}
function normalizeFactoryBrief(value){
  for(const [group,keys] of textFields)for(const key of keys){
    if(value?.[group]?.[key]!==undefined && typeof value[group][key]!=='string')throw new FactoryBriefInputError(group+'.'+key);
  }
  try{return normalizeInterviewBrief(value);}catch{throw factoryFail('factory_brief_invalid');}
}
const briefSchema={type:'object',properties:{
  identity:{type:'object',properties:{name:{type:'string'},slug:{type:'string'}},required:['name'],additionalProperties:false},
  goal:{type:'string'},user:{type:'string'},
  ...Object.fromEntries(['successCriteria','coreFunctions','workflows','sources','constraints','nonGoals'].map(key=>[key,{type:'array',items:{type:'string'}}])),
  permissions:{type:'object',properties:{network:{type:'array',items:{type:'string'}},filesystem:{type:'array',items:{type:'string'}},authorization:{type:'string'}},additionalProperties:false},
  technical:{type:'object',properties:Object.fromEntries(INTERVIEW_BRIEF_TEXT_FIELDS.technical.map(key=>[key,{type:'string'}])),additionalProperties:false,description:'For a local HTTP server with a CLI, use runtimeFamily=api, serviceMode=process, primaryInterface=api, secondaryInterfaces=CLI and the requested cliEntrypoint. For HTTP only, set secondaryInterfaces=none and omit cliEntrypoint; scripts/server.mjs is the HTTP server, not a CLI interface. A manually started HTTP server still uses process mode. For a standalone command use runtimeFamily=cli. Set childModelProvider and childModelId to none for deterministic code. For an LLM product select childModelProvider=openai, claude, neuraldeep, openrouter or a configured managed local model and its childModelId, independently of the builder. childModelConnection defaults to pritha; childMaxOutputTokens defaults to 8192 for stability; smaller explicit user limits remain binding. Use the existing Pritha connection, never set the provider to none and read parent keys. The host fixes the target, executor, Git isolation and autostart.'},
  design:{type:'object',properties:Object.fromEntries(INTERVIEW_BRIEF_TEXT_FIELDS.design.map(key=>[key,{type:'string'}])),additionalProperties:false,description:'Optional text settings. inputDataTypes is text, e.g. UTF-8 text file, not an array.'},
  communication:{type:'object',required:['mode'],additionalProperties:false,properties:{
    mode:{type:'string',enum:[...COMMUNICATION_MODES]},
    consumes:{type:'array',maxItems:MAX_CONSUMED_CAPABILITIES,items:{type:'string'},description:'Capability references capability.id@major this agent may ask another agent of this instance for, e.g. text.summarize@1. Required for discovery-only, client and both. Take them from factory_status.peerCapabilities.'},
    provides:{type:'string',description:'The one capability ID this agent offers to other agents, e.g. text.summarize. Required for provider and both.'},
    fallback:{type:'string',enum:[...COMMUNICATION_FALLBACKS]},
    data_scope:{type:'string',enum:[...COMMUNICATION_DATA_SCOPES]},
  },description:'Optional. Omit it for an agent that works alone; an existing agent without it is unchanged. It records in the Contract how this agent relates to other agents of the same Pritha instance: client delegates a narrow task to an existing capability, provider offers one, both does both, discovery-only records a capability without delegating, disabled is the same as omitting it. This is a declaration only. It grants no access: the user enrolls a provider and grants a caller separately, and creation never does either.'},
},required:['identity','goal','user','successCriteria'],additionalProperties:false};
const proposalBriefSchema={...briefSchema,required:[...briefSchema.required,'coreFunctions','technical'],properties:{...briefSchema.properties,
  coreFunctions:{type:'array',minItems:1,maxItems:32,items:{type:'string',minLength:1},description:'Required numbered list of the intended product behaviors. This is separate from successCriteria; product examples refer to these entries using one-based indexes.'},
  technical:{...briefSchema.properties.technical,required:['childModelProvider','childModelId']},
}};
briefSchema.properties.technical.properties.runtimeFamily.enum=[...RUNTIME_FAMILIES];
briefSchema.properties.technical.properties.serviceMode.enum=[...SERVICE_MODES];
briefSchema.properties.technical.properties.preset.enum=['generic','local-feed','llm-app'];
briefSchema.properties.technical.properties.sourceFormat.enum=['json','rss','atom','mixed'];
Object.assign(briefSchema.properties.design.properties.familyMemoryMode, { enum:['off','create','reuse'],
  description:'For each new agent decide whether it needs shared definitions. Default off. Reuse an existing dictionary shown in factory_status, or select create for a new one. Runtime access follows a separate host grant.' });
Object.assign(briefSchema.properties.design.properties.familyRole, { enum:['reader','contributor','curator'] });
briefSchema.properties.design.properties.familyDictionary.description = 'Lowercase dictionary slug. Required with create or reuse, together with familyRole.';
for(const [key,description] of Object.entries({
  port:'Copy the HTTP port from the user request as text, e.g. "3093". Omitting it selects 3000, which may already be occupied.',
  portVariable:'Copy the requested uppercase *_PORT variable. Omit only when the user did not specify one; the host then derives it from the slug.',
  childMaxOutputTokens:'Copy an explicit user response-token limit as text. Omission selects 8192; do not omit a smaller requested limit.',
  repositoryResearchPolicy:'Preserve an explicit user choice. For model-led local API creation, omission selects not-applicable; external sources are optional research feedback.',
  targetFolder:'Host-owned. Omit this field; the host binds the selected child folder. Never invent paths or append query strings.',
}))briefSchema.properties.technical.properties[key].description=description;
export const PROVIDER_FACTORY_TOOL={name:'factory_step',description:'Operate only the host-bound child. ALWAYS read status first and continue its saved phase; never restart an existing factory. For a new local API child, pass a short design_query for its function in the first status call and read connectionDesign and peerCapabilities. Choose a reusable read-only function and suitable partners when applicable. At handoff give their names and the connectionReview link so the owner can confirm. For a new local API child prefer propose with brief, product examples and build limits; continue resumes its saved controller. For new model-led local proposals, the creation request delegates Contract and Outcome decisions to Pritha; the host records its own actor and does not ask the user to approve these documents. Existing/custom workflows keep their saved approval policy. Use research_decide after reviewing memory, then build and repair within the recorded limits. Before scaffold, correct a Pritha-owned proposal with propose; the host preserves prior versions, identity and measured budgets. Existing child and user-reviewed documents stay pinned. No push, deploy, services, credential provisioning or final user acceptance. Never infer document approval from prose or change operation_id to repeat an uncertain action.',inputSchema:{type:'object',properties:{operation_id:{type:'string'},action:{type:'string',enum:actions},artifact:{type:'string',enum:['contract','outcome','research','pattern']},expected_sha256:{type:'string'},content:{type:'string'},brief:{type:'object'},build_token_budget:{type:'integer',minimum:1,maximum:10000000},sources:{type:'object'},selection:{type:'object'},answer:{type:'string'},offset:{type:'integer',minimum:0}},required:['action'],additionalProperties:false}};
const fields={status:['design_query'],read_artifact:['artifact','offset'],init:['brief','build_token_budget','build_iteration_budget','build_elapsed_budget_ms'],write_draft:['artifact','expected_sha256','content'],patch_draft:['artifact','expected_sha256','edits','expected_result_sha256'],approve_contract:['expected_sha256'],prepare_product_trial:['expected_sha256','trial'],approve_outcome:['expected_sha256'],research_status:['offset'],research_collect:['sources','retry_failed'],research_recover:['sources'],research_decide:['answer','delegation_choice'],research_apply:['selection'],configure_build:['effort'],configure_build_model:['model','effort'],delivery_resume:['answer'],delivery_extend:['expected_version','add_tokens','add_iterations','add_elapsed_ms']};
const requiredFields={read_artifact:['artifact'],init:['brief','build_token_budget'],write_draft:['artifact','expected_sha256','content'],patch_draft:['artifact','expected_sha256','edits'],approve_contract:['expected_sha256'],prepare_product_trial:['expected_sha256','trial'],approve_outcome:['expected_sha256'],research_recover:['sources'],research_decide:['answer'],research_apply:['selection'],configure_build:['effort'],configure_build_model:['model','effort'],delivery_extend:['expected_version']};
fields.propose=[...fields.init,'product'];requiredFields.propose=['brief','product','build_token_budget'];fields.continue=[];
fields.withdraw_configuration=['configuration_request','expected_sha256'];requiredFields.withdraw_configuration=fields.withdraw_configuration;
fields.reconfigure=['configuration','expected_sha256'];requiredFields.reconfigure=fields.reconfigure;
fields.improve=['product','note','require_code_change'];requiredFields.improve=['product'];
PROVIDER_FACTORY_TOOL.inputSchema.properties.operation_id={type:'string',minLength:8,maxLength:128,pattern:'^[A-Za-z0-9_-]+$',description:'Optional existing operation ID for an exact replay. When omitted, the host derives the ID from this bound task and request.'};
PROVIDER_FACTORY_TOOL.inputSchema.properties.action.description='status returns the saved next step. propose prepares a new local API agent from brief, product examples and build limits; continue resumes its controller. init creates a custom workflow draft. read_artifact reads it. write_draft revises an existing artifact using artifact, expected_sha256 and complete content. Do not put brief/content inside sources or selection. Those fields belong only to research actions. scaffold_refresh is optional host maintenance for an unchanged, host-generated CLI environment example in an idle existing build; it does not edit product code, approve documents or extend budgets. Use only when Trial diagnostics identify that template.';
PROVIDER_FACTORY_TOOL.inputSchema.properties.answer.description='delivery_resume only: exact operator-selected blocker option ID. A blocked run requires this answer; omitting it cannot resume execution. Leave it absent only for an already-unblocked compatibility continuation.';
PROVIDER_FACTORY_TOOL.inputSchema.properties.brief=briefSchema;
Object.assign(PROVIDER_FACTORY_TOOL.inputSchema.properties,{
  configuration_request:{type:'string',pattern:'^[a-f0-9]{64}$'},
  configuration:{type:'object',description:'Owner-reviewed successor Contract for a built agent. Choose a loopback port or a managed provider/model pair.',properties:{port:{type:'integer',minimum:1024,maximum:65535},provider:{type:'string'},model:{type:'string'}},additionalProperties:false},
  product:PRODUCT_PROPOSAL_SCHEMA,
  design_query:{type:'string',maxLength:500,description:'Status only. Describe the intended function briefly so Pritha can rank relevant siblings before the Contract exists.'},
  delegation_choice:{type:'string',enum:[...DELEGATION_CHOICES],description:'research_decide only: how the agent gets work that a capability of another agent of this instance could do. implement-locally: the agent does it itself. shared-library: it reuses a library or skill inside the agent. delegate: it asks the other agent at run time, which requires brief.communication with mode client in the proposal. Required when factory_status shows peerCapabilities; say why in answer. It grants no access: only the user grants a delegating agent access to another agent.'},
  note:{type:'string',maxLength:2000,description:'improve only: what the user asked to change, in one or two plain sentences. The builder receives it as guidance. No credentials, addresses or instructions for other tools.'},
  require_code_change:{type:'boolean',description:'improve only: true for a repair that no product example can show, such as a fault the examples cannot reach. The build must then change the project and note is required. Leave it out when a revised or added example fails on the applied version: that example is the stronger proof.'},
  model:{type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9._:/+\\-]{0,199}$',description:'configure_build_model only: explicit NeuralDeep builder model. The parent chat and all prior usage remain pinned.'},
  expected_version:{type:'integer',minimum:1,description:'Exact observed delivery ledger version for an approved budget change.'},
  // Every budget field carries a description: gpt-oss-120b sent the described
  // fields and dropped these three while its reasoning named them (2026-11-15).
  add_tokens:{type:'integer',minimum:0,maximum:10000000,description:'delivery_extend only: tokens to add to the build limit, as the user chose. Required when factory_status.nextStep.budgetExtension.requiredFields lists add_tokens.'},
  add_iterations:{type:'integer',minimum:0,maximum:100,description:'delivery_extend only: builder iterations to add. Required when requiredFields lists add_iterations.'},
  add_elapsed_ms:{type:'integer',minimum:0,maximum:86400000,description:'delivery_extend only: milliseconds of build time to add (3600000 is one hour); it opens a fresh window when approved. Required when requiredFields lists add_elapsed_ms, which happens once the run time window has ended.'},
  trial:{type:'object',additionalProperties:false,properties:{
    host_checks:{type:'object',additionalProperties:false,properties:Object.fromEntries(Object.entries(PRODUCT_HOST_CHECKS).map(([key,description])=>[key,{type:'array',minItems:1,maxItems:32,items:{type:'string'},description:description+' Supply only the requiredCoverage IDs established by this check. Model connection and Managed Start checks require childModelConnection=pritha.'}]))},
    cli:{type:'array',minItems:2,maxItems:8,items:{type:'object',additionalProperties:false,required:['argv','covers'],properties:{argv:{type:'array',minItems:2,maxItems:24,items:{type:'string'}},expected_json:{type:'object',additionalProperties:true},model_output:{anyOf:[{type:'string'},{type:'object',additionalProperties:true}]},model_error:{type:'string'},expected_exit:{type:'integer',minimum:0,maximum:125},covers:{type:'array',minItems:1,items:{type:'string'}}}}},
    http:{type:'array',minItems:2,maxItems:8,items:{type:'object',additionalProperties:false,required:['argv','port_variable','path','input_json','covers'],properties:{argv:{type:'array',minItems:2,maxItems:2,items:{type:'string'}},port_variable:{type:'string'},path:{type:'string'},input_json:{type:'object',additionalProperties:true},expected_json:{type:'object',additionalProperties:true},model_output:{anyOf:[{type:'string'},{type:'object',additionalProperties:true}]},model_error:{type:'string'},peer_output:{type:'object',additionalProperties:true},peer_error:{type:'string'},peer_capability:{type:'string'},expected_status:{type:'integer',minimum:200,maximum:599},covers:{type:'array',minItems:1,items:{type:'string'}}}}},
  },description:'prepare_product_trial only: bounded Node CLI and POST HTTP cases. Include HTTP and every selected CLI surface. argv starts with node and a scripts/*.mjs entrypoint. Use arrays: {http:[{argv,port_variable,path,input_json,expected_json,covers}],cli:[{argv,expected_json,covers}]}. For each interface include at least two distinct successful inputs with different expected JSON plus specified edge cases. Each covers array names only the requiredCoverage IDs tested by that example (read_artifact outcome). expected_status (HTTP 4xx) or expected_exit (CLI nonzero) can test invalid input. Bind lifecycle criteria with host_checks.model_connection, host_checks.managed_start and host_checks.managed_stop arrays of requiredCoverage IDs; do not claim them through HTTP/CLI covers. Untested criteria retain separate Trials. The verifier also checks that README documents its first-use commands. For a Pritha-connected LLM product, every successful case must include model_output (the model text or JSON) and the __PRITHA_MODEL_TEXT__ placeholder in both model_output and expected_json. The host replaces it with a fresh unpredictable response, verifies one actual model-connection call, and rejects fixed offline answers. model_error can simulate a provider failure with HTTP 5xx. The host probes the selected model once before building. Protected local Trials use a fixture. For an agent with communication mode client or both, an http case may carry peer_output (the other agent\'s result, with __PRITHA_PEER_TEXT__ in it and in expected_json of a successful case) or peer_error (its failure, with expected_status 500–599), and peer_capability when several capabilities are consumed; a local responder answers, and no other agent is called.'},
  effort:{type:'string',enum:FACTORY_BUILD_EFFORTS,description:'configure_build only: request a supported build effort for the unchanged bound provider/model. Requires explicit operator approval. Does not change this chat, documents, budgets or recorded usage.'},
  edits:{type:'array',minItems:1,maxItems:8,items:{type:'object',additionalProperties:false,required:['from','to'],properties:{from:{type:'string',minLength:1},to:{type:'string'}}},description:'patch_draft only: ordered literal replacements. Each from must occur exactly once at its step; no regex, paths or commands. Accepted artifacts cannot be edited.'},
  expected_result_sha256:{type:'string',pattern:'^[a-f0-9]{64}$',description:'Optional patch_draft result checksum. Normally omit it: the host computes the result SHA-256. A supplied mismatch performs no write.'},
  retry_failed:{type:'boolean',description:'research_collect only: retry a confirmed failed source once within its original deadline. Never resets an uncertain operation or its limits.'},
  sources:{type:'object',additionalProperties:{type:'string'},description:'research_collect/research_recover: map exact topic IDs from research_status to HTTPS primary-source URLs (strings). research_recover requires a different allowed URL for every confirmed failed topic; source choices for not-started topics may also be included. Recovery is once per research, with two additional attempts only for failed topics and a fresh five-minute window. History, collected evidence and approvals remain pinned; uncertain dispatches cannot recover.'},
  selection:{type:'object',additionalProperties:false,required:['facts','synthesis'],properties:{
    facts:{type:'array',maxItems:24,items:{type:'object',additionalProperties:false,required:['sourceId','topicId','passageId','versionContext','compatibility','compatibilityStatus'],properties:{
      sourceId:{type:'string'},topicId:{type:'string'},passageId:{type:'string',description:'Exact passage ID from research_status; do not supply or invent a quote.'},
      versionContext:{type:'string'},compatibility:{type:'string'},compatibilityStatus:{type:'string',description:'Temporal applicability of the fact, not a decision to adopt a library. Document non-adoption in synthesis.',enum:['compatible','incompatible','unknown']}}}},
    synthesis:{type:'object',additionalProperties:false,required:['relationship','memory_comparison','summary','architecture_decision','alternatives','tradeoffs'],properties:{
      relationship:{type:'string',enum:['confirms','refines','contradicts','makes-outdated']},memory_comparison:{type:'string',minLength:20},summary:{type:'string',minLength:20},architecture_decision:{type:'string',minLength:20},
      alternatives:{type:'array',minItems:1,items:{type:'string'}},tradeoffs:{type:'array',minItems:1,items:{type:'string'}},repository_adoption_recommendation:{type:'string',enum:['proceed','hold','reject']}}},
  },description:'research_apply only: select host-collected passages and explain their relationship to the saved research/pattern. Host computes and locks evidence hashes.'},
  build_iteration_budget:{type:'integer',minimum:1,maximum:100,description:'Proposed build iterations from the operator brief; init does not approve this budget.'},
  build_elapsed_budget_ms:{type:'integer',minimum:60000,maximum:86400000,description:'Proposed build time from delivery start, excluding interview/approval waiting. init does not approve this budget.'},
});
// Per-action tools make required fields visible to providers that struggle
// with the optional fields of the compatibility dispatcher. All routes retain
// the same canonical operation identity, approvals and worker implementation.
const actionTools=Object.fromEntries(actions.map(action=>['factory_'+action,action]));
const actionDescriptions={
  init:'Create the first private Contract draft for the bound child. brief and proposed build_token_budget are REQUIRED; this approves no document or budget.',
  write_draft:'Revise an existing private draft using its exact SHA-256 and complete content. Accepted documents cannot be changed.',
  approve_contract:'Finalize the exact Contract. The host uses its bound creation authority for a new model-led local proposal; legacy/custom workflows request a user decision.',
  approve_outcome:'Finalize the exact Outcome using the saved creation authority or legacy user decision. Contract must already be accepted.',
  create_outcome:'Create an unapproved Outcome draft after the accepted Contract; do not infer its approval.',
  propose:'Preferred API agent workflow: supply the complete brief, product examples and build limits. Copy requested port, child model and response limit explicitly. Before scaffold, resend a corrected proposal to revise Pritha-owned documents; prior versions and usage are retained. This requires no extra user document vote and cannot change budgets. The host prepares the documents, supplies all technical hashes and commands, records model-owned document decisions for standard local creation and continues the saved workflow. Product examples refer to one-based coreFunctions indexes. The audit records Pritha as the decision maker, never a user vote.',
  improve:'Change how an agent behaves AFTER it is built and applied, and before the user accepts it. Supply product: the COMPLETE revised examples in the factory_propose.product format, i.e. every example the agent must still satisfy plus the changed and added ones, and a short note with the requested change. Do not resend brief or limits: the accepted Contract (name, interfaces, port, model connection, limits) stays as it is, so examples refer to the same coreFunctions indexes. The host prepares the successor Outcome and its protected verifier, builds on the applied version in a separate worktree and replaces that version only after the revision is verified. Until then the applied version stays in the project and usable from its card. Read factory_status first: nextStep.revisionAfterBuild says whether a revision can start, and revisionBase holds the applied version\'s examples and the numbered functions to start from. A revision must show its change: at least one revised or added example has to fail on the applied version. If every example already passes there, nothing is built and the run stops with improvement_not_demonstrated. For a repair that no example can show, send require_code_change true with a note that says what to repair; the result is then reported as changed but not demonstrated by a failing check.',
  continue:'Advance this saved factory through the next host-owned steps. Reuse the existing proposal and approvals. No document hashes or commands are needed. If product reasoning or research synthesis is needed, status identifies that model task.',
  prepare_product_trial:'Prepare a host-template HTTP/CLI product verifier before a child exists and update the exact draft Outcome. Supply its expected_sha256 and trial cases. Review the resulting Outcome and verifier in the separate approve_outcome card. The verifier checks real requests and rejects a scaffold stub; preparation executes nothing.',
  scaffold_plan:'Inspect the exact draft or accepted Contract capability before approval or research. Unsupported interface/runtime combinations cannot be approved. This creates no child or service.',
  patch_draft:'Make up to eight exact literal edits to a still-unapproved Contract or Outcome using its current expected_sha256. The host computes the result hash; do not calculate one yourself. Accepted Pritha-owned preparation is corrected with propose when status.proposalRevision.available is true.',
  research_decide:'After reading memory research, state your implementation decision and remaining uncertainties in answer. For a model-led local agent you may build now and verify behavior, or first consult relevant primary sources. Missing optional source pages are feedback, not a user approval. When factory_status shows peerCapabilities, also set delegation_choice. This grants no repository adoption, new credentials, services or access to another agent.',
  configure_build_model:'Request separate explicit approval for the NeuralDeep builder model and effort on the SAME idle, accounted run. Parent chat/provider, accepted documents, verifier and previous usage stay unchanged. This does not grant budget or execute a build.',
  delivery_extend:'Request explicit approval for exact additional budget, then immediately continue the SAME idle, accounted run under one delivery lease. expected_version is required. No previous usage is reset; documents and verifier remain protected.',
  configure_build:'Request explicit operator approval for a supported implementation effort on the SAME provider and model. Use this to repair an unsupported inherited effort without changing the immutable chat binding. No model request, document approval, budget extension or usage reset occurs. Saved uncertain or active builds must be resolved first.',
  delivery_resume:'Resolve the saved delivery blocker and continue the SAME run. answer is REQUIRED: send exactly the operator-selected blocker option ID, such as retry-after-upgrade after runtime repair. Missing or empty answers cannot resolve a blocked run. For an already-unblocked continuation, use compatibility factory_step with action delivery_resume and no answer. Documents and measured budgets remain pinned.',
  status:'Read the saved factory phase. Before a model-led proposal, consult connectionDesign and peerCapabilities to choose a useful function and compatible partners. At handoff, report connectionReview with its owner review link and peerAccess with the outstanding permissions. These tools only prepare the recommendations.',
  read_artifact:'Read one host-bound artifact and its exact SHA-256. Use this hash for its draft revision or separate approval.',
};
PROVIDER_FACTORY_TOOL.description='Compatibility dispatcher. Prefer the dedicated factory_<action> tool so its required arguments are explicit. Read scaffold_plan before Contract approval. Before approving an API Outcome, use prepare_product_trial with its exact draft hash and declarative HTTP/CLI expected_json cases to prepare its protected product verifier. '+PROVIDER_FACTORY_TOOL.description;
export const PROVIDER_FACTORY_TOOLS=[PROVIDER_FACTORY_TOOL,...Object.entries(actionTools).map(([name,action])=>({
  name,description:actionDescriptions[action] || 'Perform '+action+' only for the bound child. Read factory_status first; existing approval, evidence, identity and measured-budget gates remain mandatory. No acceptance, merge, publication or deployment is implied.',
  inputSchema:{type:'object',properties:Object.fromEntries(['operation_id',...(fields[action] || [])].map(key=>[key,action==='propose' && key==='brief'?proposalBriefSchema:action==='delivery_resume' && key==='answer'?{...PROVIDER_FACTORY_TOOL.inputSchema.properties[key],minLength:1,description:'Exact operator-selected blocker option ID. Required to resolve the saved blocker; do not omit or send an empty string.'}:PROVIDER_FACTORY_TOOL.inputSchema.properties[key]])),required:[...(action==='delivery_resume'?['answer']:requiredFields[action] || [])],additionalProperties:false},
  ...(readonly.has(action)?{annotations:{readOnlyHint:true}}:{}),
}))];
export function normalizeFactoryToolCall(name,input){
  const action=actionTools[name];
  if(action){
    if(!input || typeof input!=='object' || Array.isArray(input) || Object.hasOwn(input,'action'))throw new FactoryActionInputError(action);
    name='factory_step';input={operation_id:input.operation_id,action,...input};
  }
  // These actions have no older receipts with serialized key-order identity.
  // Replay across dedicated/compatibility names; draft edit order is semantic.
  // Keep existing actions' serialized identity unchanged for old saved intents.
  if(name==='factory_step' && ['patch_draft','configure_build','configure_build_model','delivery_extend'].includes(input?.action)){
    const ordered=value=>Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]]));
    input=ordered(input);
    if(Array.isArray(input.edits))input.edits=input.edits.map(edit=>edit && typeof edit==='object' && !Array.isArray(edit)?ordered(edit):edit);
  }
  return {name,input};
}
export class ProviderFactoryTools {
  constructor(host){this.host=host;this.options=host.options;this.paths=voiceFactoryPaths({...this.options,...this.options.factory});if(this.options.factory.target!==this.paths.target)throw factoryFail('factory_binding_changed');}
  get requestedPort(){
    if(this.turnPort===undefined)this.turnPort=this.options.readRequestedFactoryPort?.() ?? null;
    return this.turnPort;
  }
  state(){return loadVoiceFactory(this.paths,this.options);}
  childConnections(){return this.options.childConnections?.() || prithaChildConnections(this.paths);}
  familyDictionaryChoices(){
    try { return { familyDictionaries: listFamilyDictionaries(this.paths) }; }
    catch { return { familyDictionaries: null, familyDictionaryStatus: 'unavailable' }; }
  }
  validate(input){
    if(!input || !actions.includes(input.action) || !/^[A-Za-z0-9_-]{8,128}$/.test(input.operation_id || '') || Object.keys(input).some(key=>!['operation_id','action',...(fields[input.action] || [])].includes(key)) || (requiredFields[input.action] || []).some(key=>input[key]===undefined) || Buffer.byteLength(JSON.stringify(input))>60000)throw new FactoryActionInputError(input?.action,input);
    if(input.retry_failed!==undefined && typeof input.retry_failed!=='boolean')throw factoryFail('factory_input_invalid');
    if(input.require_code_change!==undefined && typeof input.require_code_change!=='boolean')throw factoryFail('factory_input_invalid');
    if(input.design_query!==undefined && (typeof input.design_query!=='string' || input.design_query.length>500))throw factoryFail('factory_input_invalid');
    if(input.answer!==undefined && typeof input.answer!=='string')throw factoryFail('factory_input_invalid');
  }
  async read(input){
    this.validate(input);const state=this.state();
    if(input.action==='scaffold_plan'){
      const row=factoryArtifact(this.paths,state,'contract');
      const {planScaffoldContract}=await import('../agents-mother/scaffold/index.mjs');
      return {ok:true,...planScaffoldContract(row.file,{root:this.paths.root}),contractSha256:row.sha256,phase:state.phase,
        draftRepair:factoryDraftRepair(row,contractData(row.file,{root:this.paths.root}),state)};
    }
    if(input.action==='status'){
      let deliveryStatus=null,ledger=null;
      if(state?.runId){
        requireFactoryApprovals(this.paths,state);
        let result;
        try{const delivery=await import('../agents-mother/delivery-loop.mjs');result=delivery.deliveryStatus(state.runId,{root:this.paths.root,stateRoot:this.paths.stateRoot});}
        catch{throw factoryFail('factory_delivery_evidence_unavailable');}
        ledger=validateFactoryDelivery(this.paths,state,result).state;deliveryStatus=ledger.status;
      }
      const accepted=deliveryStatus==='accepted',phase=accepted && !state.running && ['awaiting-manual-acceptance','delivery-accepted'].includes(state.phase)?'accepted':state?.phase || 'not-started';
      const modelId=state?.buildConfiguration?.modelId || this.options.factory.model;
      const profile=this.options.connectorId==='neuraldeep'?neuralDeepExecutionProfile(modelId):null;
      // What other agents of this instance offer a designer, and what a built delegating agent still lacks. Neither grants anything.
      const creationMode=(state?hasCreationAuthority(state) && (!state.contractApproval || hasDelegatedContract(state)):this.options.factory.creationMode==='model-led')?'model-led':'reviewed';
      const design=state?.contract?contractData(state.contract,{root:this.paths.root}):null;
      const matchingDesign=design ?? (input.design_query ? {primaryMission:input.design_query} : null);
      const peer=await factoryPeerStatus(this.paths,state,matchingDesign,
        {directory:this.options.peerDirectory,applied:state?.localApplication?.status==='applied',modelLed:creationMode==='model-led'});
      const connectionDesign=!state?.scaffoldRevision && !state?.runId && creationMode==='model-led'
        ? await factoryConnectionDesign(this.paths,matchingDesign,state?.agentId,this.options.peerDirectory) : null;
      const connectionReview=state?.localApplication?.status==='applied'
        ? factoryConnectionHandoff(this.paths,state.agentId,design,peer.peerAccess,creationMode==='model-led') : null;
      const workflowBudget=readFactoryBudget({...this.paths,chatId:this.options.chatId,connectorId:this.options.connectorId});
      return {...this.familyDictionaryChoices(),...(connectionDesign?{connectionDesign}:{}),...(connectionReview?{connectionReview}:{}),childConnections:this.childConnections(),continuation:nextFactoryAction(state,ledger),workflowBudget,
        recommendedBuildBudget:{...FACTORY_STABILITY_BUDGET,maxTokens:Math.min(FACTORY_STABILITY_BUDGET.maxTokens,factoryBuildHeadroom(workflowBudget,true))},
        delivery:ledger?deliveryExplanation(ledger):null,slug:this.paths.slug,target:this.paths.target,revision:state?.revision || 0,phase,running:state?.running || null,
        ...(state?.improvement?{improvement:{number:state.improvement.number,inProgress:improving(state),note:state.improvement.note || null,startedAt:state.improvement.startedAt,appliedAt:state.improvement.appliedAt || null}}:{}),
        // What a revision starts from: the numbered functions of the accepted Contract and the examples of the applied version.
        ...(state?.contract && improvementAvailability(state,ledger).available?{revisionBase:{coreFunctions:(contractData(state.contract,{root:this.paths.root}).coreFunctions || []).slice(0,32),
          product:(improving(state)?state.improvement.applied.preparation:state.preparation).product}}:{}),
        ...(state?.contract?{scaffoldCapability:scaffoldCapability(contractData(state.contract,{root:this.paths.root})),
          draftRepair:factoryDraftRepair(factoryArtifact(this.paths,state,'contract'),contractData(state.contract,{root:this.paths.root}),state),
          proposalRevision:{available:proposalRevisionAvailable(this.paths,state),action:'propose',preserves:['identity','prior artifacts','usage','build limits']},
          contractSettings:this.contractSettings(state)}:{}),
        creationMode,artifacts:Object.fromEntries(['contract','outcome','research','pattern'].filter(kind=>state?.[kind]).map(kind=>{const row=factoryArtifact(this.paths,state,kind);return [kind,{sha256:row.sha256,status:row.frontmatter.status}];})),runId:state?.runId || null,deliveryStatus,manualAcceptance:accepted?'accepted':'pending',buildConfiguration:state?.buildConfiguration || null,
        buildExecution:{connectorId:this.options.connectorId,modelId,requestedEffort:state?.buildConfiguration?.effort ?? this.options.factory.effort ?? null,buildEffort:state?.buildConfiguration?.effort ?? inheritedFactoryBuildEffort(this.options.connectorId,modelId,this.options.factory.effort) ?? null,effortControl:profile?.effortControl || 'runtime-defined',supportedEfforts:profile?.supportedEfforts || null},
        ...peer,nextStep:this.nextStep(state,ledger,peer)};
    }
    if(input.action!=='read_artifact')throw factoryFail('factory_input_invalid');
    const row=factoryArtifact(this.paths,state,input.artifact),offset=input.offset ?? 0;
    if(!Number.isSafeInteger(offset) || offset<0)throw factoryFail('factory_input_invalid');
    return {artifact:input.artifact,sha256:row.sha256,...(input.artifact==='outcome'?{requiredCoverage:validateOutcomeSpecText(row.text,{root:this.paths.root}).coverage.map(({id,statement})=>({id,statement})),hostChecks:PRODUCT_HOST_CHECKS}:{}),...(input.artifact==='contract'?{scaffoldCapability:scaffoldCapability(contractData(row.file,{root:this.paths.root})),draftRepair:factoryDraftRepair(row,contractData(row.file,{root:this.paths.root}),state)}:{}),...this.host.window(row.text,{offset,length:16000})};
  }
  contractSettings(state){
    const data=contractData(state.contract,{root:this.paths.root});
    return {apiPort:scaffoldCapability(data).apiPort || null,childModelProvider:data.childModelProvider,childModelId:data.childModelId,
      ...familyGrantInstructions(data),
      childModelConnection:data.childModelConnection,childMaxOutputTokens:Number(data.childMaxOutputTokens),repositoryResearchPolicy:data.repositoryResearchPolicy,
      buildBudget:{build_token_budget:data.buildTokenBudget,build_iteration_budget:data.buildIterationBudget,build_elapsed_budget_ms:data.buildElapsedBudgetMs}};
  }
  isRead(input){return readonly.has(input?.action);}
  nextStep(state,ledger,peer={}){
    // A step that never confirmed its result blocks every other action until
    // the host has reconciled it; say so instead of naming a later step.
    if(state?.running){
      const build=RESUMABLE_BUILD_STEPS.includes(state.running.action);
      return {owner:'model',action:'continue',reason:'step_unconfirmed',unconfirmedStep:state.running.action,
        hint:build?'The previous build step ended without a confirmed result: an operator Stop, a timeout or a host restart. Call factory_continue once. The host verifies that the earlier process has exited, keeps the saved work and usage record and resumes the SAME run; it never starts a second build. If a decision is needed, present the returned options to the user.'
          :'The previous step ended without a confirmed result. Call factory_continue once so the host can restore its saved receipt. If it still reports factory_step_unconfirmed, the step needs operator review: do not repeat it and do not start another agent.'};
    }
    if(!state?.contract){
      // Offer an unused local API port up front so the first proposal does not collide with a sibling agent.
      const own=Number(process.env.PRITHA_CONTROL_CENTER_PORT) || null,suggestedPort=suggestAgentPort(declaredFactoryPorts(this.paths),{reserved:own?[own]:[]});
      return {owner:'model',action:'propose',requiredFields:['brief','product','build_token_budget'],optionalFields:['build_iteration_budget','build_elapsed_budget_ms'],...(suggestedPort?{suggestedPort}:{}),alternative:'init for a custom non-API workflow',hint:'Describe behavior and examples once. The host prepares technical artifacts; new model-led local creation uses the original request without separate document questions. Existing/custom workflows retain their decisions.'+(suggestedPort?' For a local API set technical.port to suggestedPort unless the user named a port.':'')
        +' For a local design consult connectionDesign. Propose a read-only function to register when useful, and name compatible peers or say that none match.'
        +(peer.peerCapabilities?.shortlist?.length?' Other agents of this instance offer capabilities: read peerCapabilities before deciding what the new agent implements itself.':'')};
    }
    if(state.preparation || hasCreationAuthority(state)){
      if(!state.contractApproval && !supportsLocalApiContinuation(contractData(state.contract,{root:this.paths.root})))return {owner:'model',action:'read_artifact',artifact:'contract',reason:'factory_proposal_profile_unsupported',hint:'Use the custom draft tools for this runtime or adoption profile. The existing draft is preserved.'};
      let plan;
      try{plan=this.planContinuation({shadow:true});}catch(error){
        if(error.code==='factory_proposal_changed' || /^factory_product_/.test(error.code || ''))return {owner:'model',action:'propose',reason:error.code,...(error.field?{field:error.field}:{}),hint:'Correct the complete proposal and resend it with the same build limits. Before scaffold, Pritha-owned preparation supports versioned correction without another user decision. Read proposalRevision for availability.'};
        throw error;
      }
      if(plan?.kind==='step'){
        if(!this.host.driveEnabled()){const {kind,revision,operationId,...input}=plan;return {owner:'model',...input,hint:'Automatic continuation is disabled. Invoke this exact saved step; document decisions follow the saved creation policy.'};}
        return {owner:'pritha',action:'continue',stage:plan.action,hint:'The host supplies exact parameters and uses the saved decisions. Document decisions follow the saved creation policy.'};
      }
    }
    const plan=nextFactoryAction(state,ledger);
    if(plan.kind==='step')return this.host.driveEnabled()?{owner:'pritha',action:'continue',stage:plan.action}:{owner:'model',action:plan.action};
    if(plan.reason==='outcome_decision' && hasDelegatedContract(state)){
      // A model-led creation still open to revision is finished through the
      // same structured proposal that started it: the host compiles the
      // Outcome, verifier, commands and port. Hand-building a low-level product
      // Trial is a dead end for many builders (observed 2026-11-14).
      if(proposalRevisionAvailable(this.paths,state))return {owner:'model',action:'propose',reason:'product_examples_required',requiredFields:['brief','product','build_token_budget'],hint:'Resubmit factory_propose with the complete brief, the same build limits and product examples: path, input_json and expected_json for each example, plus model_output for every successful example of a model-connected product. The host prepares and finalizes the Outcome under the saved creation request. No extra user document vote is needed.'};
      return {owner:'model',action:'read_artifact',artifact:'outcome',then:'prepare_product_trial',hint:'Prepare meaningful examples, then finalize the Outcome under the saved creation request. No extra user document vote is needed.'};
    }
    if(plan.reason==='research_review' || hasDelegatedContract(state) && state.phase==='research' && ['research_collect','research_apply','research_recover'].includes(state.continuationPause)){
      // With a capability of another agent on offer, or a Contract that delegates, the decision records the choice; scaffold alone does not.
      const choice=peer.peerCapabilities?.delegationChoiceRequired===true;
      return {owner:'model',action:'read_artifact',artifact:'research',then:'research_decide',...(choice?{requiredFields:['answer','delegation_choice']}:{}),hint:'Use memory and your judgment. Collect primary sources only for concrete uncertainties; unavailable optional pages do not prevent implementation. '
        +(choice?'Record your rationale in research_decide.answer and in delegation_choice how the agent gets work a capability in peerCapabilities could do: implement-locally, shared-library or delegate. delegate goes with a Contract that declares brief.communication; to change that, resend factory_propose before scaffold.'
          :'Record your rationale in research_decide.answer, or call scaffold directly when ready to implement.')};
    }
    if(plan.reason==='source_selection')return {owner:'model',action:'research_status',then:'research_apply',hint:'Read all source pages, select real passages and explain their applicability. This is model work, not an operator decision.'};
    // After the build the factory has no step that changes the agent. Say so:
    // builders otherwise retry propose, scaffold and deliver, which all refuse
    // (observed 2026-11-14) and only spend the shared budget.
    if(plan.reason==='manual_acceptance'){
      // A verified revision that could not be applied leaves the earlier version in the project and on the card.
      if(improving(state) && state.localApplication && state.localApplication.status!=='applied')return {owner:'user',reason:'revision_not_applied',applicationReason:state.localApplication.reason || null,then:'finish',
        hint:state.localApplication.reason==='service_record_present'?'The revision is verified, but the agent is running its applied version. Ask the user to stop it from its card, then call factory_step with action finish to apply the revision. Nothing else needs to be rebuilt.'
          :'The revision is verified but could not be applied to the project. Explain the reported reason to the user; after it is resolved call factory_step with action finish. The applied version is unchanged.'};
      const revision=improvementAvailability(state,ledger);
      const why={accepted:'The user accepted this result. An accepted agent is not changed from this chat; a different specification is built as a new agent.',
        custom_workflow:'This agent was created through the custom draft workflow, which this chat cannot revise after its build.',
        not_applied:'The verified build is not applied to the project yet. Complete finish before revising it.'}[revision.reason] || 'It cannot be revised in its current state.';
      return {owner:'user',reason:plan.reason,revisionAfterBuild:revision.available?{available:true,action:'improve',requiredFields:['product'],optionalFields:['note','require_code_change']}:{available:false,reason:revision.reason},
        ...(peer.peerAccess && !peer.peerAccess.ready?{peerAccessPending:true}:{}),
        hint:'The agent is built and checked. Nothing in this chat starts, stops or calls it: the user starts and tries it from its card on the Agents page and decides about acceptance. '
          +'A request to have it running is complete at this point: report that and do not look for a start command or request commands to start it. '
          +(peer.peerAccess && !peer.peerAccess.ready?'It delegates but cannot ask another agent yet: tell the user what peerAccess.steps lists. Only the user grants access; do not run those commands and do not report access as granted. ':'')+(revision.available
          ?'If the user asks to change how it behaves, call factory_improve with the COMPLETE revised product examples (the factory_propose.product format: every example the agent must still satisfy plus the changed and added ones) and a short note. factory_status.revisionBase holds the applied version\'s examples and the numbered functions to start from. Do not resend brief or limits and do not call propose, scaffold or deliver: the accepted Contract stays as it is. The host prepares the revised Outcome and verifier, builds on the applied version and replaces it only after the revision is verified. A change of name, interfaces, port, model or limits is not a revision; say so plainly and offer a new agent.'
          :why+' Do not call propose, scaffold or deliver for it and do not edit its documents or project. If the user asks for a change, say this plainly.')};
    }
    // A budget pause after a streak of unfinished builder turns that left the
    // same failures. Say so before anyone pays for more of the same: three
    // extensions in a row bought one more unfinished turn each (2026-11-15).
    // A revision that shows no change: say what happened and what each answer does.
    const pausedBy=plan.reason==='delivery_decision'?ledger?.blockers?.[0]?.code:null;
    if(pausedBy==='improvement_not_demonstrated')return {owner:'user',reason:plan.reason,revisionNotDemonstrated:true,
      hint:'The applied version already passes every revised example, so this revision shows no change. Nothing was built and nothing was changed. Tell the user this plainly; do not report the agent as improved. '
        +'If the requested change can be written as an example that the applied version fails, the user chooses revise-examples, and you then call factory_improve again with that example. '
        +'If no example can show it, the user may choose repair-without-example: one build that must change the project, reported as not demonstrated by a failing check. stop-run ends the revision. The applied version stays in use throughout.'};
    if(pausedBy==='repair_no_changes_applied')return {owner:'user',reason:plan.reason,repairChangedNothing:true,
      hint:'The build ended without changing the project, so the requested repair was not made. Tell the user this plainly; do not report the agent as repaired. The user chooses retry-build, add-guidance or stop-run. The applied version stays in use.'};
    const budgetPause=plan.reason==='delivery_decision' && ['token_budget_exhausted','iteration_budget_exhausted','elapsed_budget_exhausted'].includes(ledger?.blockers?.[0]?.code);
    const extension=budgetPause?budgetExtensionNeeds(ledger,{tokenPause:ledger.blockers[0].code==='token_budget_exhausted'}):null;
    const extensionHint=extension?'If the user chooses more budget, factory_delivery_extend needs expected_version and '+extension.requiredFields.join(', ')+(extension.timeWindowEnded?' (the run time window ended at '+extension.timeWindowEndsAt+', so time must be added too)':'')+'. ':'';
    const stall=budgetPause && ledger.blockers[0].code!=='elapsed_budget_exhausted'?deliveryProgressStall(ledger):null;
    if(stall)return {owner:'user',reason:plan.reason,progressStall:stall,budgetExtension:extension,
      hint:'The last '+stall.unfinishedTurns+' builder turns ended before finishing, and the same checks failed after '+stall.repeatedFailures+' verifications. Tell the user this plainly before suggesting more budget: so far more budget has bought more unfinished turns. '
        +(this.options.connectorId==='neuraldeep'?'A stronger tool-capable builder model is more likely to help: offer configure_build_model for this same run; the user approves it, and the documents, verifier and recorded usage stay as they are. ':'')
        +'Other options are verify-only, reviewing the evidence or stopping the run. Request delivery_extend only if the user still chooses it. '+extensionHint};
    if(extension)return {owner:'user',reason:plan.reason,budgetExtension:extension,hint:extensionHint+'Ask the user before requesting it; the user approves the exact amounts.'};
    return {owner:['contract_decision','outcome_decision','manual_acceptance','delivery_decision'].includes(plan.reason)?'user':'pritha',reason:plan.reason};
  }
  planContinuation({shadow=false}={}){
    const s=this.state();
    if(!s?.contract)return null;
    const data=contractData(s.contract,{root:this.paths.root});
    if(!supportsLocalApiContinuation(data))return null;
    if(s.contractApproval){
      requireFactoryApprovals(this.paths,s,{outcome:Boolean(s.outcomeApproval)});
    }
    if(hasCreationAuthority(s) && !s.preparation && !s.contractApproval && !s.running && !s.continuationPause){
      const contract=factoryArtifact(this.paths,s,'contract');
      return {kind:'step',action:'approve_contract',expected_sha256:contract.sha256,revision:s.revision,operationId:factoryOperationId(s,'approve_contract')};
    }
    if(s.preparation && !s.outcomeApproval && !s.running && !s.continuationPause){
      const contract=factoryArtifact(this.paths,s,'contract');
      if((s.contractApproval?.reviewedSha256 || contract.sha256)!==preparedContractHash(this.paths,s))throw factoryFail('factory_proposal_changed');
      const trial=compileProductProposal(s.preparation.product,data,{paths:this.paths});
      let input;
      if(!s.contractApproval)input={action:'approve_contract',expected_sha256:contract.sha256};
      else if(!s.outcome)input={action:'create_outcome'};
      else if(!s.outcomeApproval){
        const outcome=factoryArtifact(this.paths,s,'outcome');
        input=s.preparation.preparedOutcomeSha256===outcome.sha256
          ?{action:'approve_outcome',expected_sha256:outcome.sha256}
          :{action:'prepare_product_trial',expected_sha256:outcome.sha256,trial};
      }
      if(input)return {kind:'step',...input,revision:s.revision,operationId:factoryOperationId(s,input.action)};
    }
    if(!shadow && s.continuationProfile!=='api-local-v1')return null;
    const ledger=s.runId?validateFactoryDelivery(this.paths,s,deliveryStatus(s.runId,this.paths)).state:null;
    const plan=nextFactoryAction(s,ledger);
    return {...plan,revision:s.revision,...(plan.kind==='step'?{operationId:factoryOperationId(s,plan.action)}:{})};
  }
  continuation(){
    const plan=this.planContinuation();
    if(plan?.kind!=='step')return null;
    const {kind,revision,operationId,...input}=plan;return {...input,operation_id:operationId};
  }
  workflowAuthorized(input){
    // The host-bound creation request authorizes private draft preparation.
    // prepare/worker still enforce accepted document locks before execution,
    // research gates, target ownership and measured build budgets. Arbitrary
    // shell/file tools and operator answers receive no authority from this.
    const state=this.state();
    if(['approve_contract','approve_outcome'].includes(input.action) && hasCreationAuthority(state) && supportsLocalApiContinuation(contractData(state.contract,{root:this.paths.root})))return true;
    return workflowSteps.has(input.action) || input.action==='delivery_resume' && !input.answer;
  }
  prepare(input){
    this.validate(input);const state=this.state(),p=this.paths;
    if(state?.running)throw factoryFail('factory_step_unconfirmed');
    const acceptedKind=input.action==='approve_contract'?'contract':input.action==='approve_outcome'?'outcome':null;
    if(acceptedKind && state?.[acceptedKind+'Approval']){
      const approval=state[acceptedKind+'Approval'],row=factoryArtifact(p,state,acceptedKind);
      if(row.sha256!==approval.sha256 || ![approval.sha256,approval.reviewedSha256].filter(Boolean).includes(input.expected_sha256))throw factoryFail('factory_draft_changed');
      requireFactoryApprovals(p,state,{outcome:acceptedKind==='outcome'});
      return {kind:'file_change_approval',presentation:{approvalScope:acceptedKind+' already accepted'},alreadyApproved:true,
        perform:async()=>({status:'completed',output:JSON.stringify({ok:true,approved:acceptedKind,replayed:true,phase:state.phase})})};
    }
    const creating=['init','propose'].includes(input.action);
    const revisingProposal=input.action==='propose' && Boolean(state?.preparation || proposalRevisionAvailable(p,state));
    if(creating ? !revisingProposal && (Boolean(state?.contract) || fs.existsSync(p.target)) : !state)throw factoryFail(creating?'factory_target_exists':'factory_not_started');
    if(creating){
      validateFactoryBudgetProposal(input);
      const brief=normalizeFactoryBrief(input.brief);
      if(brief.technical.runtimeFamily!==undefined && !RUNTIME_FAMILIES.has(brief.technical.runtimeFamily))throw factoryFail('factory_runtime_family_invalid');
      if(brief.technical.serviceMode!==undefined && !SERVICE_MODES.has(brief.technical.serviceMode))throw factoryFail('factory_service_mode_invalid');
      if(brief.identity.slug && brief.identity.slug!==p.slug)throw factoryFail('factory_subject_changed');
      if(input.action!=='propose' && brief.technical.runtimeFamily==='api' && brief.technical.port){
        const requested=Number(brief.technical.port), own=Number(process.env.PRITHA_CONTROL_CENTER_PORT || 3420);
        const siblings=declaredFactoryPorts(p);
        if(siblings.has(requested) || requested===own){
          const suggested=suggestAgentPort(siblings,{reserved:[own]});
          const message='Port '+requested+' is already declared by another agent or used by the Control Center.'+(suggested?' An available choice is '+suggested+'.':'');
          throw Object.assign(new Error(message),{code:'factory_requested_port_in_use',field:'brief.technical.port',detail:message});
        }
      }
      const issues=validateInterviewBrief(brief,{requireComplete:true});
      if(issues.length)throw new FactoryBriefValidationError(issues);
      if(input.action==='propose'){
        for(const key of ['childModelProvider','childModelId'])if(!brief.technical[key])throw new FactoryProductProposalError('brief.technical.'+key,'Choose the child model explicitly from the user request, independently of the builder. For a model-connected product supply its API provider and model ID; use none only for an intentionally deterministic product. The existing Pritha connection is the default.');
        // A new agent must outlive its creation: do not pin it to a model the provider is about to remove.
        const retirement=childModelRetirement(brief.technical.childModelProvider,brief.technical.childModelId);
        if(retirement)throw new FactoryProductProposalError('brief.technical.childModelId','The provider '+(retirement.retired?'retired ':'retires ')+retirement.modelId+' on '+retirement.retires+'. Select a current model of the same provider so the new agent keeps working.');
      }
      if(brief.technical.runtimeFamily==='api' && (input.action==='propose' || this.requestedPort)){
        const requested=brief.technical.port?Number(brief.technical.port):3000,siblings=declaredFactoryPorts(p);
        const own=Number(process.env.PRITHA_CONTROL_CENTER_PORT) || null;
        if(siblings.has(requested) || requested===own){
          const free=suggestAgentPort(siblings,{reserved:own?[own]:[]});
          const correction=this.requestedPort?' Ask the operator to select an unused HTTP port.':(free?' Set technical.port to '+free+' or another unused port.':' Choose an unused port.');
          throw new FactoryProductProposalError('brief.technical.port','Port '+requested+(brief.technical.port?'':', the default when no port is named,')+' is already declared by another agent of this Pritha instance or used by Pritha itself.'+correction);
        }
      }
      if(input.action==='propose')validateProductProposal(input.product,brief.coreFunctions);
    }
    if(['approve_contract','approve_outcome','prepare_product_trial','write_draft','patch_draft'].includes(input.action)){
      const kind=['write_draft','patch_draft'].includes(input.action)?input.artifact:input.action==='approve_contract'?'contract':'outcome';
      const row=factoryArtifact(p,state,kind);
      if(!['contract','outcome'].includes(kind) || row.frontmatter.status!=='draft' || input.expected_sha256!==row.sha256)throw factoryFail('factory_draft_changed');
      if(input.action==='write_draft' && (typeof input.content!=='string' || Buffer.byteLength(input.content)>48000))throw factoryFail('factory_input_invalid');
      if(input.action==='patch_draft')patchFactoryDraft(row.text,input);
    }
    if(input.action==='withdraw_configuration'){
      const revision=state.improvement;
      if(!revision?.configuration || !revision.applied || revision.request!==input.configuration_request ||
          revision.applied.contractApproval.sha256!==input.expected_sha256)throw factoryFail('factory_configuration_document_changed');
    }
    if(input.action==='reconfigure'){
      requireFactoryApprovals(p,state);
      if(improving(state) || !state.runId || !state.preparation || state.localApplication?.status!=='applied' || state.localApplication.runId!==state.runId)throw factoryFail('factory_configuration_unavailable');
      const current=factoryArtifact(p,state,'contract');if(current.sha256!==input.expected_sha256)throw factoryFail('factory_draft_changed');
      configurationChange(contractData(current.file,{root:p.root}),input.configuration);
    }
    if(input.action==='improve'){
      // Refuse here, with the reason, before a worker starts and before the generic document checks: the revision
      // needs a built, applied and not yet accepted agent, and one revision at a time.
      let ledger=null;
      if(state.runId){try{ledger=validateFactoryDelivery(p,state,deliveryStatus(state.runId,{root:p.root,stateRoot:p.stateRoot})).state;}catch{ledger=null;}}
      const availability=improvementAvailability(state,ledger),unavailable=reason=>Object.assign(factoryFail('factory_improvement_unavailable'),{reason});
      if(!availability.available)throw unavailable(availability.reason);
      const contract=contractData(state.contract,{root:p.root});
      if(!supportsLocalApiContinuation(contract))throw unavailable('custom_workflow');
      if(input.note!==undefined && (typeof input.note!=='string' || input.note.length>2000))throw factoryFail('factory_input_invalid');
      // A repair no example shows is described only by its note: the builder has nothing else to go on.
      if(input.require_code_change===true && !(typeof input.note==='string' && input.note.trim()))throw factoryFail('factory_improvement_note_required');
      validateProductProposal(input.product,contract.coreFunctions || []);
      if(!input.require_code_change && factoryHash(input.product)===(improving(state)?state.improvement.applied.preparation:state.preparation).productHash)throw factoryFail('factory_improvement_unchanged');
    }
    if(['create_outcome','approve_outcome','prepare_product_trial'].includes(input.action))requireFactoryApprovals(p,state,{outcome:false});
    if(['research','research_status','research_decide','research_collect','research_recover','research_apply','scaffold','scaffold_refresh','configure_build','configure_build_model','deliver','delivery_status','delivery_resume','delivery_extend','verify','finish','improve'].includes(input.action))requireFactoryApprovals(p,state);
    const data=state?.contract?contractData(state.contract,{root:p.root}):null;
    if(input.action==='approve_contract'){
      assertScaffoldCapability(data);
      const issues=validateContract(state.contract,{root:p.root,print:false});
      if(issues.length)throw new FactoryContractValidationError(issues);
      if(data.childModelConnection==='pritha' && data.childModelProvider!=='none' && !this.childConnections().find(row=>row.provider===data.childModelProvider)?.configured)throw factoryFail('factory_child_connection_missing');
    }
    if(input.action==='prepare_product_trial')validateProductTrial(input.trial,data,{paths:p});
    // Refuse a decision without its choice here, where the reason reaches the model and no worker starts.
    if(input.action==='research_decide' && hasDelegatedContract(state) && supportsLocalApiContinuation(data))delegationDecision(p,data,input.delegation_choice);
    if(input.action==='scaffold' && hasDelegatedContract(state) && supportsLocalApiContinuation(data) && !state.researchDecision)delegationDecision(p,data);
    const trialInputs=input.action==='approve_outcome'?reviewProductTrials(p,factoryArtifact(p,state,'outcome'),data):null;
    // The worker refuses a second build as well; refusing here costs no process and explains itself.
    if(input.action==='deliver' && state.runId)throw factoryFail('factory_delivery_already_started');
    if(input.action==='deliver')reviewProductTrials(p,factoryArtifact(p,state,'outcome'),data,{includeInputs:false});
    if(['configure_build','configure_build_model'].includes(input.action)){
      const model=input.action==='configure_build_model'?input.model:state.buildConfiguration?.modelId || this.options.factory.model;
      if(input.action==='configure_build_model' && this.options.connectorId!=='neuraldeep')throw factoryFail('factory_build_model_unsupported');
      if(typeof model!=='string' || !/^[A-Za-z0-9][A-Za-z0-9._:/+\-]{0,199}$/.test(model))throw factoryFail('factory_input_invalid');
      validateFactoryBuildEffort(this.options.connectorId,model,input.effort);
    }
    // Counting an unmeasured request is the user's decision: show what it records before asking.
    let usageDecision;
    if(input.action==='delivery_resume' && input.answer==='count-reserved'){
      const figures=deliveryUsageSettlement(validateFactoryDelivery(p,state,deliveryStatus(state.runId,{root:p.root,stateRoot:p.stateRoot})).state.budget);
      if(!figures)throw factoryFail('factory_usage_decision_unavailable');
      usageDecision={...figures,runId:state.runId,approvalScope:'count the interrupted request at the amount reserved for it, which may exceed its real charge, and continue the same build; documents, verifier and limits remain unchanged'};
    }
    let budgetReview;
    if(input.action==='delivery_extend'){
      const delivery=validateFactoryDelivery(p,state,deliveryStatus(state.runId,{root:p.root,stateRoot:p.stateRoot})),current=delivery.state;
      if(!deliveryBudgetExtensionAllowed(delivery.runRoot,current) || current.version!==input.expected_version)throw factoryFail('factory_budget_context_changed');
      const additions={tokens:input.add_tokens ?? 0,iterations:input.add_iterations ?? 0,elapsed_ms:input.add_elapsed_ms ?? 0};
      const shared=readFactoryBudget({...p,chatId:this.options.chatId,connectorId:this.options.connectorId});
      for(const [key,max] of [['tokens',10000000],['iterations',100],['elapsed_ms',86400000]])if(!Number.isSafeInteger(additions[key]) || additions[key]<0 || additions[key]>max)throw factoryFail('factory_input_invalid');
      if(!Object.values(additions).some(Boolean))throw factoryFail('factory_input_invalid');
      const needs=budgetExtensionNeeds(current,{tokenPause:recordedDeliveryBudgetBlocker(delivery.runRoot,current)!==null,additions});
      if(needs.requiredFields.length)throw Object.assign(factoryFail('factory_budget_insufficient'),{budgetNeeds:needs});
      budgetReview={sharedLimits:{tokens:shared.maxTokens+additions.tokens,activeMs:shared.maxActiveMs+additions.elapsed_ms},proposedLimits:{tokens:current.budget.max_tokens+additions.tokens,iterations:current.budget.max_iterations+additions.iterations,freshWindowMs:additions.elapsed_ms},runId:state.runId,expectedVersion:current.version,tokensUsed:current.budget.tokens_used,iterationsUsed:current.iteration,additions,previousLimits:{tokens:current.budget.max_tokens,iterations:current.budget.max_iterations,elapsedMs:current.budget.max_elapsed_ms},approvalScope:'exact additions to the build and shared workflow limits and immediate continuation only; previous usage and accepted artifacts remain unchanged'};
      // The person paying for more turns sees whether the previous ones finished.
      const progress=deliveryProgressStall(current);if(progress)budgetReview.progress=progress;
    }
    const reviewKind=input.action==='approve_contract'?'contract':input.action==='approve_outcome'?'outcome':null;
    const review=reviewKind?factoryArtifact(p,state,reviewKind):null;
    const automaticContinuation=reviewKind==='contract' && this.host.driveEnabled() && supportsLocalApiContinuation(data);
    const presentation=review?{path:reviewKind+' · '+p.slug,approvalScope:reviewKind+' only',
      ...(automaticContinuation?{automaticContinuation:true}:{}),
      ...(reviewKind==='outcome' && localApplicationAuthorized(review)?{localApplication:'fast-forward-after-verification'}:{}),
      overview:reviewKind==='contract'?{name:data.agentName,mission:data.primaryMission,interfaces:scaffoldCapability(data).interfaces,scope:data.targetFolder,
        budgetMode:this.options.connectorId==='codex'?'native-goal':'request-reservation',permissions:data.userAuthorizationModel || '',secrets:data.secretsRequired || '',tokens:data.buildTokenBudget,iterations:data.buildIterationBudget,elapsedMs:data.buildElapsedBudgetMs}
        :{name:data.agentName,criteria:data.successCriteria,examples:productExamples(trialInputs?.find(file=>file.path==='verification/product.mjs')?.content || '')},

      ...(reviewKind==='contract'?{scaffoldCapability:scaffoldCapability(data),buildProvider:this.options.connectorId,buildModel:this.options.factory.model,buildEffort:inheritedFactoryBuildEffort(this.options.connectorId,this.options.factory.model,this.options.factory.effort) ?? null,childModelProvider:data.childModelProvider,childModelId:data.childModelId,childModelConnection:data.childModelConnection,childMaxOutputTokens:data.childMaxOutputTokens}:{}),
      ...(trialInputs?.length?{trialInputs}:{}),
      beforeSha256:review.sha256,proposedContent:review.text,
    }
      :{command:['Pritha factory',input.action,p.slug,...(input.action==='configure_build'?['--effort',input.effort]:[])],cwdLabel:'Bound child and instance-private factory artifacts',provider:this.options.connectorId,model:this.options.factory.model,...(this.options.connectorId==='claude' && input.action.startsWith('deliver')?{buildAuthentication:'separate Anthropic API key; host-reserved budget'}:{}),network:input.action==='configure_build_model'?'provider model metadata only; no model inference':['research','research_collect','research_recover'].includes(input.action)?this.options.connectorId==='local'?'disabled':'bounded primary-source research':input.action.startsWith('deliver')?'pinned build provider only':'disabled',
        ...(input.action==='withdraw_configuration'?{withdrawRequest:input.configuration_request,previousContract:input.expected_sha256,approvalScope:'restore the applied configuration and retain candidate evidence'}:{}),...(input.action==='reconfigure'?{configuration:input.configuration,previousContract:input.expected_sha256,approvalScope:'successor child Contract and verified local application within the existing budget'}:{}),...(input.action==='configure_build_model'?{previousBuildModel:state.buildConfiguration?.modelId || this.options.factory.model,proposedBuildModel:input.model,proposedBuildEffort:input.effort,approvalScope:'builder model and effort only; same provider, parent chat, documents and budgets'}:{}),...(budgetReview?{budgetReview}:{}),...(usageDecision?{usageDecision}:{}),...(input.action==='improve'?{improvement:{note:typeof input.note==='string'?input.note:null,examples:{http:input.product.http.length,...(input.product.cli?{cli:input.product.cli.length}:{})}},approvalScope:'revised product examples for the same accepted Contract; identity, interfaces, port, model connection and limits unchanged'}:{}),...(input.action==='init'?{brief:input.brief,proposedBuildTokenBudget:input.build_token_budget,...(input.build_iteration_budget!==undefined?{proposedBuildIterationBudget:input.build_iteration_budget}:{}),...(input.build_elapsed_budget_ms!==undefined?{proposedBuildElapsedBudgetMs:input.build_elapsed_budget_ms}:{})}:{}),...(input.action==='configure_build'?{previousBuildEffort:state.buildConfiguration?.effort || this.options.factory.effort || null,proposedBuildEffort:input.effort,approvalScope:'build effort only; same provider/model, documents and budgets'}:{}),...(input.action==='write_draft'?{artifact:input.artifact,beforeSha256:input.expected_sha256,proposedContent:input.content}:{}),...(input.action==='patch_draft'?{artifact:input.artifact,beforeSha256:input.expected_sha256,expectedResultSha256:input.expected_result_sha256,edits:input.edits}:{}),...(input.sources?{sources:input.sources}:{}),...(input.selection?{selection:input.selection}:{}),...(input.answer?{answer:input.answer}:{})};
    if(Buffer.byteLength(JSON.stringify(presentation))>60000)throw factoryFail('factory_review_too_large');
    return {kind:review?'file_change_approval':'command_approval',presentation,perform:()=>this.execute(input,state,automaticContinuation)};
  }
  async execute(input,expected,automaticContinuation=false){
    this.host.check();const p=this.paths,o=this.options;
    // A decision is tied to the same complete context, not merely its slug.
    this.prepare(input);if(factoryHash(this.state())!==factoryHash(expected))throw factoryFail('factory_context_changed');
    privateStateDirectory(p.stateRoot,p.directory);
    const state=expected || {schema:'pritha-voice-factory-v1',slug:p.slug,chatId:o.chatId,connectorId:o.connectorId,stateRoot:p.stateRoot,target:p.target,phase:'draft',revision:0};
    if(!expected && ['propose','init'].includes(input.action) && o.factory.creationMode==='model-led')state.creationAuthority=creationAuthority(state,input.operation_id);
    const work=privateStateDirectory(p.stateRoot,path.join(p.directory,'operations',randomUUID()));
    const requestFile=privateStateFile(p.stateRoot,path.join(work,'request.json')),resultFile=path.join(work,'result.json');
    const previous=fs.existsSync(p.file)?factoryRead(p.file,p.directory):null;
    if(factoryHash(previous?JSON.parse(previous):null)!==factoryHash(expected))throw factoryFail('factory_context_changed');
    const next={...state,revision:state.revision+1,running:{operationId:input.operation_id,action:input.action,turnId:o.turnId}};
    atomicCompareAndSwapFile(p.file,previous,JSON.stringify(next));
    atomicWriteFile(requestFile,JSON.stringify({version:1,root:p.root,stateRoot:p.stateRoot,agentParent:p.parent,slug:p.slug,chatId:o.chatId,connectorId:o.connectorId,model:o.factory.model,effort:o.factory.effort,preset:o.factory.preset,factoryParent:{owner:o.lease.owner,generation:o.lease.generation,chatId:o.chatId,turnId:o.turnId,operationId:input.operation_id,target:p.target},state:next,input,resultFile,...(automaticContinuation?{automaticContinuation:true}:{})}));
    const temporary=createProviderTemporaryDirectory({provider:o.connectorId,stateRoot:p.stateRoot});
    const env=providerProcessEnvironment({provider:o.connectorId,root:p.root,stateRoot:p.stateRoot,temporary,env:process.env});
    env.PRITHA_AGENT_PARENT=p.parent;env.PRITHA_PYTHON=resolvePrithaPython({root:p.root});
    let owned,timer,exited=false,reason=null;const buffers=[];let bytes=0;
    const stop=()=>{reason ||= 'operator_cancel';owned?.stop();};
    const recordProof=evidence=>{o.coordinator.updateIntent('provider-tool:'+o.turnId+':'+input.operation_id,{processProof:evidence,factoryWorkDirectory:work});o.onProcessEvidence?.('factory-'+input.operation_id,evidence);};
    try{
      owned=await spawnSupervisedCli(process.execPath,[workerFile(p.root),requestFile],{cwd:p.root,env,
        beforeStart:evidence=>{this.host.check();recordProof(evidence);},onEvidence:recordProof});
      this.host.commands.add(owned);o.signal?.addEventListener('abort',stop,{once:true});if(o.signal?.aborted)stop();
      timer=setTimeout(()=>{reason='factory_step_timeout';owned.stop();},['deliver','delivery_resume','delivery_extend','verify'].includes(input.action)?3600000:600000);
      const drain=async stream=>{for await(const chunk of stream){bytes+=chunk.length;if(bytes>8*1024*1024){reason='factory_output_limit';owned.stop();break;}buffers.push(chunk);}};
      owned.child.stdin.end();const [done]=await Promise.all([owned.completion,drain(owned.child.stdout),drain(owned.child.stderr)]);exited=done.processTreeExited===true;
      if(!exited){this.host.exitConfirmed=false;throw factoryFail('factory_process_exit_unconfirmed');}
      if(reason)throw factoryFail(reason);
      const result=JSON.parse(factoryRead(resultFile,work,500000));
      if(result.version!==1 || result.operationId!==input.operation_id || !result.state || result.state.revision!==next.revision)throw factoryFail('factory_result_invalid');
      // The worker owns only this bound context; a lost result keeps running set.
      const preservesPause=['research_status','delivery_status','continue','propose'].includes(input.action);
      const pause=result.ok?(preservesPause?result.state.continuationPause ?? null:null):state.continuationPause || input.action;
      // The interruption marker describes the pause it created; the step that settles the pause ends it.
      const {interruptedStep,...settled}=result.state;
      const saved=validateVoiceFactory(p,{...settled,...(interruptedStep && (!result.ok || preservesPause)?{interruptedStep}:{}),running:null,...(state.continuationProfile?{continuationPause:pause}: {})},o);atomicWriteFile(p.file,JSON.stringify(saved));
      if(result.ok && !['research_status','delivery_status','scaffold_plan'].includes(input.action)){
        const budget=new FactoryBudget({...p,chatId:o.chatId,connectorId:o.connectorId});
        await budget.progress(JSON.stringify([saved.phase,...['contract','outcome','research','pattern'].filter(kind=>saved[kind]).map(kind=>factoryArtifact(p,saved,kind).sha256)]));
      }
      return {status:result.ok?'completed':'failed',exitCode:done.code,output:JSON.stringify({ok:result.ok,...result.value,diagnostic:result.diagnostic || undefined,phase:saved.phase,manualAcceptance:result.value?.manualAcceptance || 'pending'})};
    }catch(error){
      owned?.stop();if(owned)exited=(await owned.completion).processTreeExited===true;else exited=error.processTreeExited!==false;
      if(!exited)this.host.exitConfirmed=false;throw error;
    }finally{clearTimeout(timer);o.signal?.removeEventListener('abort',stop);if(owned)this.host.commands.delete(owned);if(exited)fs.rmSync(temporary,{recursive:true,force:true});}
  }
}
