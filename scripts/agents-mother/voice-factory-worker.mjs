import {factoryConnectionHandoff} from '../agent-communication/registration-suggestions.mjs';
import {createConfigurationRevision,withdrawConfiguration} from './factory-configuration-revision.mjs';
import {preflightFactoryChild} from "./child-model-preflight.mjs";
import {withFileLock} from '../lib/atomic-file.mjs';
import {declaredFactoryPorts} from './agent-ports.mjs';
import {hasCreationAuthority,hasDelegatedContract} from './factory-creation-authority.mjs';
import {verifiedFirstUse} from './factory-first-use.mjs';
import {applyVerifiedFactoryResult} from './factory-application.mjs';
import {improving,improvementAvailability,improvementGuidance} from './factory-improvement.mjs';
import {FactoryBudget} from './factory-budget.mjs';
import {deliveryBudgetExtensionAllowed} from './delivery-ledger.mjs';
import {localApiResearchSources,researchPage,supportsLocalApiContinuation} from './factory-continuation.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {selectWorkerGitToolchain} from '../lib/worker-git-toolchain.mjs';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {atomicWriteFile,atomicCompareAndSwapFile} from '../lib/atomic-file.mjs';
import {parseFrontmatterData} from '../lib/frontmatter.mjs';
import {redactSensitiveText,quarantineUntrustedInstructionText} from '../lib/redaction.mjs';
import {readBoundedRegularFile} from '../lib/safe-file-read.mjs';
import {loadPrithaRuntimeEnv} from '../lib/env.mjs';
import {normalizeInterviewBrief,validateInterviewBrief} from './interview-brief.mjs';
import {scaffoldCapability,assertScaffoldCapability} from './scaffold/capabilities.mjs';
import {prepareProductTrial,reviewProductTrials} from './factory-product-trial.mjs';
import {delegationDecision,handoffPeerAccess,researchDecisionNote} from './factory-peer-design.mjs';
import {validateProductProposal,compileProductProposal} from './factory-product-proposal.mjs';
import {boundFactoryBrief,proposalRequestHash,sameSavedProposal,saveProposalRevision,proposalRevisionAvailable,factoryTrialInputRoot} from './factory-proposal-revision.mjs';
import {voiceFactoryPaths,loadVoiceFactory,factoryArtifact,factoryRead,factoryHash,factoryFail,requireFactoryApprovals,assertFactoryTargetAvailable,validateFactoryBudgetProposal,validateFactoryDelivery,patchFactoryDraft,validateFactoryBuildEffort,inheritedFactoryBuildEffort} from './voice-factory-state.mjs';

const executors={codex:'codex-app-server',neuraldeep:'neuraldeep',claude:'claude-code',openrouter:'openrouter',local:'local'};
function checkDraftSafety(text,kind){
  if(Buffer.byteLength(text)>48000)throw Object.assign(factoryFail('factory_draft_unsafe'),{message:'The complete draft exceeds 48000 bytes. Shorten it and submit the complete draft with the current SHA-256. No draft was written.'});
  // These are canonical Outcome grammar, not credential assignments. Scan
  // their values and every other byte normally; never exempt arbitrary fields.
  const scanned=kind==='outcome'?text
    .replace(/^(- Then exit code):[ \t]*([0-9]{1,3})[ \t]*$/gm,'$1 $2')
    .replace(/^(#### Session):[ \t]+([a-z0-9][a-z0-9-]{0,79})[ \t]*$/gm,'$1 $2')
    // A valid declaration's separators are not IPv6 unspecified addresses.
    .replace(/^(- Verifier input: [A-Za-z0-9._/-]+) :: (sha256:[a-f0-9]{64}) :: ((?:host-reviewed|host-template):[a-z0-9][a-z0-9._/@ -]{2,511})$/gm,'$1 | $2 | $3')
    // These exact Contract sentinel values declare the absence of MCP auth.
    // Other values and all other credential assignments still undergo the scan.
    :kind==='contract'?text.replace(/^(- Pending MCP auth):[ \t]+(none|not-applicable)[ \t]*$/gm,'$1 $2'):text;
  const redacted=redactSensitiveText(scanned);
  if(redacted!==scanned){
    const before=scanned.split('\n'),lines=redacted.split('\n').flatMap((line,index)=>line===before[index]?[]:[index+1]).slice(0,12);
    throw Object.assign(factoryFail('factory_draft_unsafe'),{message:'Draft privacy check rejected sensitive text near line(s) '+lines.join(', ')+'. Remove literal credentials and private addresses; describe a local listener as loopback-only and keep secrets as environment placeholders. Read your proposed text at those lines, correct it, and use write_draft with the current SHA-256. No draft was written; changing tools cannot bypass this check.'});
  }
}
function draftMetadata(text,previous){
  const fm=parseFrontmatterData(text),keys=text.startsWith('---\n')?text.slice(4,text.indexOf('\n---\n',4)).split('\n').map(line=>/^([A-Za-z0-9_-]+):/.exec(line)?.[1]).filter(Boolean):[];
  if(!fm || new Set(keys).size!==keys.length || fm.status!=='draft' || fm.type!==previous.type || fm.id!==previous.id
      || fm.approved_by && fm.approved_by!=='pending' || fm.outcome_spec_status && fm.outcome_spec_status!=='draft'
      || ['factory_revision_of','factory_proposal_revision'].some(key=>fm[key]!==previous[key]))throw factoryFail('factory_draft_identity_invalid');
  return fm;
}
function contractIdentity(data,p,state,executor){
  if(data.technicalSlug!==p.slug || path.resolve(p.root,data.targetFolder)!==p.target || data.agentId!==state.agentId || data.agentName!==state.agentName
      || data.buildExecutor!==executor || data.buildGitMode!=='disposable-worktree' || data.autostart!=='disabled'
      || !Number.isSafeInteger(data.buildTokenBudget) || data.buildTokenBudget<1 || data.buildTokenBudget>10000000)throw factoryFail('factory_contract_identity_invalid');
}
/**
 * What the model is told after a working handoff. The chat has no step that
 * starts or calls the agent: Start and Try are operator actions on its card.
 * Without saying so, a builder asked for a "running" agent searched the code
 * for a start command and asked for commands until its turn ran out (2026-11-16).
 */
export function readyHandoffNext(firstUse,peerAccess=null){
  return 'The agent is built, verified and handed over: its card works. Nothing in this chat starts, stops or calls the agent. '
    +(firstUse?.familyMemory?'Tell the user to review and activate the '+firstUse.familyMemory.role+' grant for dictionary '+firstUse.familyMemory.dictionary+' before Start. Give the review command: '+firstUse.familyMemory.grantReviewCommand+'. ':'')
    +'The user starts it with Start on its card on the Agents page and tries it there'
    +(firstUse?.liveModelVerified===false?'; liveModelVerified is false only because the checks used Pritha\'s protected local responder, and the first live model call happens when the user tries it':'')
    +(firstUse?.livePeerVerified===false?'; livePeerVerified is false because delegation was checked against Pritha\'s protected local responder and no other agent was called. The agent can ask another agent only after the user has granted it access, and until then it answers such requests with its fallback':'')+'. '
    +'This completes the creation, including a request to have the agent running. Do not look for a start command and do not request commands to start or call it. '
    +'End this turn now with a short report: what was built, where its project is, what the checks verified, and that the user starts it from its card. Final acceptance is the user\'s separate decision.'
    +(peerAccess && !peerAccess.ready?' Include in the report that the agent cannot ask another agent yet and what the user does about it: peerAccess.steps lists it'+(peerAccess.missing.length?', and peerAccess.missing names the capabilities without a grant':'')+'. Only the user grants access; do not run those commands and do not report access as granted.':'');
}
const validationFailure=issues=>Object.assign(factoryFail('factory_validation_failed'),{message:issues.map(row=>typeof row==='string'?row:row.code+' '+row.message).join('\n').slice(0,5000)});

function deliveryVerification(result){
  const ref=result.state.last_trial_result;
  if(!ref)return null;
  try{
    if(!result.runRoot || !/^trial-results\/verification-\d+\.json$/.test(ref.path))throw Error('Invalid Trial reference');
    const value=JSON.parse(readBoundedRegularFile(path.join(result.runRoot,ref.path),{allowedRoots:[result.runRoot],maxBytes:2*1024*1024}).text);
    if(value.schema!=='pritha-trial-result-v1' || value.evidence_lock!==ref.evidence_lock || value.spec_id!==result.state.spec.id || value.document_lock!==result.state.spec.document_lock || !Array.isArray(value.trials))throw Error('Changed Trial evidence');
    const safe=text=>quarantineUntrustedInstructionText(redactSensitiveText(String(text || ''))).slice(0,1600);
    return {status:value.verification_status,evidenceLock:value.evidence_lock,counts:value.counts,recordedAt:value.finished_at,
      failedTrials:value.trials.filter(row=>row.kind==='automated' && row.status!=='passed').slice(0,12).map(row=>({id:safe(row.id),status:safe(row.status),exitCode:row.execution?.exitCode ?? null,
        assertions:(row.assertions || []).filter(check=>!check.passed).slice(0,8).map(check=>({type:safe(check.type),message:safe(check.message)})),
        diagnostics:{untrusted:true,stdout:safe(row.execution?.stdout),stderr:safe(row.execution?.stderr)}}))};
  }catch{return {status:'evidence-unavailable',hint:'Saved Trial evidence could not be read or matched; do not infer success.'};}
}

/** Trusted worker: action/paths come from the host, never an arbitrary shell or
 * model-selected program. The actual product executor still runs in its normal
 * sandbox with locked independent Trials and a host token ledger. */
export async function executeVoiceFactoryStep(request,dependencies={}){
  const p=voiceFactoryPaths(request),state=structuredClone(request.state),input=request.input,executor=executors[request.connectorId];
  if(!executor || state.chatId!==request.chatId || state.connectorId!==request.connectorId || state.target!==p.target || state.running?.operationId!==input.operation_id)throw factoryFail('factory_binding_changed');
  const saved=loadVoiceFactory(p,request);if(factoryHash(saved)!==factoryHash(state))throw factoryFail('factory_context_changed');
  const {contractData,validateContract}=await import('./contract.mjs');
  const {interview,researchContract,externalResearchContract:researchFromHost}=await import('./index.mjs');
  const externalResearchContract=dependencies.externalResearchContract || researchFromHost;
  const {createOutcomeSpec,approveOutcomeSpec,outcomeSpecFile,verifyOutcomeApproval,retireOutcomeSpec}=await import('./outcome-spec.mjs');
  const {planScaffoldContract,scaffoldContract}=await import('./scaffold/index.mjs');
  const delivery=dependencies.delivery || await import('./delivery-loop.mjs');
  const options={root:p.root,stateRoot:p.stateRoot};
  let value={};
  const contract=()=>{const row=factoryArtifact(p,state,'contract'),data=contractData(row.file,{root:p.root});contractIdentity(data,p,state,executor);return data;};
  const approved=()=>{requireFactoryApprovals(p,state);contract();const valid=verifyOutcomeApproval(state.outcome,options);if(!valid.ok)throw factoryFail('factory_outcome_approval_required');
    if(state.buildConfiguration && (state.buildConfiguration.connectorId!==request.connectorId || state.buildConfiguration.modelId!==request.model && state.buildConfiguration.parentModelId!==request.model))throw factoryFail('factory_build_configuration_changed');
  };
  const observeDelivery=()=>{
    if(!state.runId)throw factoryFail('factory_delivery_missing');
    return validateFactoryDelivery(p,state,delivery.deliveryStatus(state.runId,options));
  };
  switch(input.action){
    case 'propose':case 'init':{
      if((state.contract || fs.existsSync(p.target)) && !(input.action==='propose' && (state.preparation || proposalRevisionAvailable(p,state))))throw factoryFail('factory_target_exists');
      validateFactoryBudgetProposal(input);
      const brief=boundFactoryBrief(input.brief,p,{modelLed:hasCreationAuthority(state)});
      const requestHash=proposalRequestHash(brief,input);
      if(input.action==='propose')validateProductProposal(input.product,brief.coreFunctions);
      let revisionOf=null;
      if(state.contract){
        const row=factoryArtifact(p,state,'contract'),data=contract();
        if(state.preparation && (state.contractApproval?.reviewedSha256 || row.sha256)!==state.preparation.contractDraftSha256)throw factoryFail('factory_proposal_changed');
        if(state.contractApproval)requireFactoryApprovals(p,state,{outcome:Boolean(state.outcomeApproval)});
        if(state.preparation && sameSavedProposal(p,state,brief,input,data) && !(state.outcomeApproval && state.preparation.productHash!==factoryHash(input.product))){
          compileProductProposal(input.product,data,{paths:p});
          if(state.preparation.productHash!==factoryHash(input.product))state.preparation={...state.preparation,product:input.product,productHash:factoryHash(input.product),preparedOutcomeSha256:null};
          if(!state.outcomeApproval && ['propose','prepare_product_trial'].includes(state.continuationPause))delete state.continuationPause;
          value={proposalSaved:true,reused:true,next:'The host continues from the saved phase and reuses document decisions.'};break;
        }
        if(brief.identity.name!==data.agentName)throw factoryFail('factory_contract_identity_invalid');
        const connections=brief.technical.childModelProvider==='none'?[undefined,'pritha','child-owned']:[undefined,'pritha'];
        if(brief.technical.runtimeFamily!=='api' || brief.technical.serviceMode!=='process'
            || ![undefined,'none'].includes(brief.technical.repositoryAdoptionMode)
            || !connections.includes(brief.technical.childModelConnection))throw factoryFail('factory_proposal_profile_unsupported');
        revisionOf=saveProposalRevision(p,state,input,data);
      }
      const issues=validateInterviewBrief(brief,{requireComplete:true});if(issues.length)throw validationFailure(issues);
      // Recheck at the effect boundary; chat creation alone cannot reserve a path.
      if(!revisionOf)assertFactoryTargetAvailable(p);
      else if(fs.existsSync(p.target))throw factoryFail('factory_target_exists');
      const briefFile=path.join(p.directory,revisionOf?'proposal-history/'+input.operation_id+'-brief.json':'brief.json');atomicWriteFile(briefFile,JSON.stringify(brief));
      const result=await withFileLock(path.join(p.memory,'factory-port-allocation'),async()=>{
        if(brief.technical.runtimeFamily==='api' && input.action==='propose'){
          const port=Number(brief.technical.port || 3000);
          if(declaredFactoryPorts(p).has(port) || port===Number(process.env.PRITHA_CONTROL_CENTER_PORT))throw factoryFail('factory_port_in_use');
        }
        return interview({'from-brief':briefFile,'contract-only':true,'no-input':true,'build-executor':executor,'build-token-budget':String(input.build_token_budget),
        ...(input.build_iteration_budget!==undefined?{'build-iterations':String(input.build_iteration_budget),'repeated-failure-threshold':String(Math.max(2,Math.min(3,input.build_iteration_budget)))}:{}),
        ...(input.build_elapsed_budget_ms!==undefined?{'build-elapsed-ms':String(input.build_elapsed_budget_ms)}:{}),
        'build-git-mode':'disposable-worktree',autostart:'disabled','target-folder':p.target,slug:p.slug},revisionOf?{revisionOf:revisionOf.path,expectedSha256:revisionOf.sha256}:{});
      });
      if(revisionOf){
        atomicWriteFile(path.join(p.directory,'brief.json'),JSON.stringify(brief));
        for(const key of ['contractApproval','outcome','outcomeApproval','research','pattern','researchStage','researchDecision','continuationPause','continuationProfile'])delete state[key];
      }
      state.contract=result.contractPath;
      if(hasCreationAuthority(state) && supportsLocalApiContinuation(contractData(state.contract,{root:p.root}))){
        const draft=factoryRead(state.contract,p.memory);
        atomicCompareAndSwapFile(state.contract,draft,draft.replace(/^- Outcome approval policy: .+$/m,'- Outcome approval policy: request-delegated-local-v1'));
      }
      const data=contractData(state.contract,{root:p.root});state.agentId=data.agentId;state.agentName=data.agentName;state.phase='contract-draft';
      if(input.action==='propose'){
        state.preparation={version:1,requestHash,contractDraftSha256:factoryArtifact(p,state,'contract').sha256,product:input.product,productHash:factoryHash(input.product),preparedOutcomeSha256:null};
        // Persist the draft identity before semantic preflight. A rejected
        // example can be corrected in this proposal without orphaning the
        // generated Contract or allocating a second child identity.
        atomicWriteFile(p.file,JSON.stringify(state));
        assertScaffoldCapability(data);compileProductProposal(input.product,data,{paths:p});
      }
      value={artifact:'contract',sha256:factoryArtifact(p,state,'contract').sha256,scaffoldCapability:scaffoldCapability(data),...(revisionOf?{revised:true,previousContractSha256:revisionOf.sha256}:{}),next:'The saved creation policy controls document decisions. Continue the corrected proposal; prior versions and usage are preserved.'};break;
    }
    case 'continue':{
      contract();value={continuedFromSavedState:true,next:'The host owns the next technical step; pending document decisions remain separate.'};break;
    }
    case 'patch_draft':
    case 'write_draft':{
      const row=factoryArtifact(p,state,input.artifact);if(row.frontmatter.status!=='draft' || row.sha256!==input.expected_sha256)throw factoryFail('factory_draft_changed');
      let text=input.action==='patch_draft'?patchFactoryDraft(row.text,input):String(input.content);
      const fm=draftMetadata(text,row.frontmatter);
      checkDraftSafety(text,input.artifact);
      if(input.artifact==='contract'){
        if(state.outcome)throw factoryFail('factory_contract_revision_required');
        const candidate=path.join(p.directory,'candidate.md');atomicWriteFile(candidate,text);
        try{const data=contractData(candidate,{root:p.root});contractIdentity(data,p,state,executor);if(data.buildTokenBudgetConfirmation!=='pending')throw factoryFail('factory_approval_not_authorized');
          if(hasCreationAuthority(state) && supportsLocalApiContinuation(data))text=text.replace(/^- Outcome approval policy: .+$/m,'- Outcome approval policy: request-delegated-local-v1');
        }
        finally{fs.rmSync(candidate,{force:true});}
      }else if(input.artifact==='outcome'){
        if(fm.contract_path!==row.frontmatter.contract_path || fm.contract_fingerprint!==contract().fingerprint || fm.agent_slug!==row.frontmatter.agent_slug)throw factoryFail('factory_draft_identity_invalid');
      }else throw factoryFail('factory_artifact_boundary');
      atomicCompareAndSwapFile(row.file,row.text,text);
      // Recompile retained examples against a model-led Contract repair.
      // Never regenerate that Contract from the old brief. Reviewed workflows
      // and explicit Outcome edits keep their existing custom handoff.
      if(state.preparation){
        if(input.artifact==='contract' && hasCreationAuthority(state))state.preparation.contractDraftSha256=factoryHash(text);
        else delete state.preparation;
      }
      value={artifact:input.artifact,sha256:factoryHash(text)};break;
    }
    case 'approve_contract':{
      const row=factoryArtifact(p,state,'contract');if(row.frontmatter.status!=='draft' || row.sha256!==input.expected_sha256)throw factoryFail('factory_draft_changed');
      const reviewed=contract();assertScaffoldCapability(reviewed);
      const delegated=hasCreationAuthority(state) && supportsLocalApiContinuation(reviewed);
      let next=row.text.replace(/^status: draft$/m,'status: accepted').replace(/^- Build token budget confirmation: pending$/m,'- Build token budget confirmation: '+(delegated?'creation-request':'user'));
      if(delegated)next=next.replace(/^- Outcome approval policy: .+$/m,'- Outcome approval policy: request-delegated-local-v1');
      const candidate=path.join(p.directory,'candidate.md');atomicWriteFile(candidate,next);
      try{const issues=validateContract(candidate,{root:p.root,print:false});if(issues.length)throw validationFailure(issues);}finally{fs.rmSync(candidate,{force:true});}
      atomicCompareAndSwapFile(row.file,row.text,next);
      if(request.automaticContinuation===true && supportsLocalApiContinuation(reviewed))state.continuationProfile='api-local-v1';
      else delete state.continuationProfile;
      state.contractApproval={approvedBy:delegated?'pritha':'user',...(delegated?{authorization:state.creationAuthority}:{}),sha256:factoryHash(next),reviewedSha256:row.sha256,operationId:input.operation_id,approvedAt:new Date().toISOString()};state.phase='contract-approved';value={approved:'contract',next:'create_outcome'};break;
    }
    case 'create_outcome':{
      requireFactoryApprovals(p,state,{outcome:false});contract();if(state.outcome)throw factoryFail('factory_artifact_exists');
      // A revision of a built agent names the approved Outcome it is meant to replace and keeps its own verifier files.
      state.outcome=createOutcomeSpec(state.contract,improving(state)?{...options,supersedes:state.improvement.applied.outcome,factoryOutcomeRevision:state.improvement.number}:options).path;
      state.phase='outcome-draft';value={artifact:'outcome',sha256:factoryArtifact(p,state,'outcome').sha256};break;
    }
    case 'prepare_product_trial':{
      requireFactoryApprovals(p,state,{outcome:false});const data=contract(),row=factoryArtifact(p,state,'outcome');
      if(row.frontmatter.status!=='draft' || row.sha256!==input.expected_sha256)throw factoryFail('factory_draft_changed');
      value=prepareProductTrial(p,row,data,input.trial);
      if(state.preparation)state.preparation.preparedOutcomeSha256=value.sha256;
      break;
    }
    case 'approve_outcome':{
      requireFactoryApprovals(p,state,{outcome:false});contract();const row=factoryArtifact(p,state,'outcome');
      if(row.frontmatter.status!=='draft' || row.sha256!==input.expected_sha256)throw factoryFail('factory_draft_changed');
      const checked=outcomeSpecFile(state.outcome,options),blocking=checked.issues.filter(issue=>!['OS015','OS016'].includes(issue.code));if(blocking.length)throw validationFailure(blocking);
      reviewProductTrials(p,row,contract());
      const inputRoot=factoryTrialInputRoot(p,contract(),row);
      const delegated=hasCreationAuthority(state) && supportsLocalApiContinuation(contract());
      // The project of an agent being revised still holds the applied version and its verifier: the revised
      // files are checked where the host prepared them and reach the project only with the verified build.
      approveOutcomeSpec(state.outcome,{...options,approvedBy:delegated?'pritha':'user',...(delegated?{creationAuthority:state.creationAuthority}:{}),projectPath:fs.existsSync(p.target) && !improving(state)?p.target:inputRoot});state.outcomeApproval={approvedBy:delegated?'pritha':'user',...(delegated?{authorization:state.creationAuthority}:{}),sha256:factoryArtifact(p,state,'outcome').sha256,reviewedSha256:row.sha256,operationId:input.operation_id,approvedAt:new Date().toISOString()};
      // The project of a revision already exists, so its build follows directly; research and scaffold belong to creation.
      state.phase=improving(state)?'scaffolded':'outcome-approved';value={approved:'outcome',next:improving(state)?'deliver':'research'};break;
    }
    case 'withdraw_configuration':{
      value=await withdrawConfiguration(p,state,input,delivery,options);break;
    }
    case 'reconfigure':{
      approved();
      const observed=observeDelivery();
      if(improving(state) || !['verified','awaiting_acceptance','accepted'].includes(observed.state.status) || !state.preparation ||
          state.localApplication?.status!=='applied' || state.localApplication.runId!==state.runId ||
          !supportsLocalApiContinuation(contract()) || !verifiedFirstUse(p,state,observed))throw factoryFail('factory_configuration_unavailable');
      const history=path.join(p.directory,'improvement-history',input.operation_id+'.json');
      atomicWriteFile(history,JSON.stringify({version:1,reason:'configuration-request',actor:'user',state}));
      const next=await createConfigurationRevision(p,state,input);
      const applied={contract:state.contract,contractApproval:state.contractApproval,outcome:state.outcome,outcomeApproval:state.outcomeApproval,
        runId:state.runId,localApplication:state.localApplication,preparation:state.preparation,phase:state.phase};
      state.improvement={number:(state.improvement?.number || 0)+1,operationId:input.operation_id,startedAt:new Date().toISOString(),
        configuration:next.next,request:next.request,note:next.note,requireCodeChange:true,applied};
      state.contract=next.path;
      state.preparation={...applied.preparation,contractDraftSha256:next.sha256,preparedOutcomeSha256:null};
      for(const field of ['contractApproval','outcome','outcomeApproval','runId','localApplication','hostVerifiedIteration','interruptedStep','continuationPause'])delete state[field];
      state.phase='contract-draft';
      value={revision:state.improvement.number,configuration:next.next,previous:next.previous,request:next.request,next:'approve_contract'};break;
    }
    case 'improve':{
      approved();const data=contract();
      // Inside the worker the session names this very step as running; the rule concerns an earlier unconfirmed one.
      const availability=improvementAvailability({...state,running:null},observeDelivery().state);
      if(!availability.available || !supportsLocalApiContinuation(data))throw Object.assign(factoryFail('factory_improvement_unavailable'),{reason:availability.reason || 'custom_workflow'});
      validateProductProposal(input.product,data.coreFunctions || []);compileProductProposal(input.product,data,{paths:p});
      // The version in the project stays the reference: a second revision after one that ended still replaces that version.
      const applied=improving(state)?state.improvement.applied:{outcome:state.outcome,outcomeApproval:state.outcomeApproval,runId:state.runId,localApplication:state.localApplication,
        preparation:state.preparation,phase:state.phase,...(state.hostVerifiedIteration!==undefined?{hostVerifiedIteration:state.hostVerifiedIteration}:{})};
      const note=typeof input.note==='string'?input.note.trim():'';
      if(input.note!==undefined && typeof input.note!=='string' || note.length>2000)throw factoryFail('factory_input_invalid');
      if(note)checkDraftSafety(note,'research');
      // A repair that no example shows: the build must change the project, and only the note describes it.
      if(input.require_code_change!==undefined && typeof input.require_code_change!=='boolean')throw factoryFail('factory_input_invalid');
      if(input.require_code_change===true && !note)throw factoryFail('factory_improvement_note_required');
      if(!input.require_code_change && factoryHash(input.product)===applied.preparation.productHash)throw factoryFail('factory_improvement_unchanged');
      const now=new Date().toISOString();
      atomicWriteFile(path.join(p.directory,'improvement-history',input.operation_id+'.json'),JSON.stringify({version:1,reason:'improvement-started',actor:'pritha',recordedAt:now,state}));
      // An earlier revision that ended without a verified result leaves the lineage; the applied Outcome stays approved.
      if(improving(state))retireOutcomeSpec(factoryArtifact(p,state,'outcome').file,options);
      state.improvement={...(state.improvement?.applied && state.improvement.configuration?{configuration:state.improvement.configuration,request:state.improvement.request}:{}),number:(state.improvement?.number || 0)+1,operationId:input.operation_id,startedAt:now,...(note?{note}:{}),...(input.require_code_change===true?{requireCodeChange:true}:{}),applied};
      state.preparation={...applied.preparation,contractDraftSha256:state.contractApproval.reviewedSha256,product:input.product,productHash:factoryHash(input.product),preparedOutcomeSha256:null};
      for(const key of ['outcome','outcomeApproval','runId','localApplication','hostVerifiedIteration','continuationPause','interruptedStep'])delete state[key];
      state.phase='contract-approved';
      value={improvement:state.improvement.number,next:'The host prepares the revised Outcome and its verifier, then builds on the applied version. That version stays in the project and in use until the revision is verified.'};break;
    }
    case 'research':{
      approved();if(state.research || state.pattern)throw factoryFail('factory_research_already_started');const result=await researchContract(state.contract,{'github-mode':hasDelegatedContract(state) || request.connectorId==='local'?'registry-only':'auto'});
      state.research=result.reportPath;state.pattern=result.patternPath;state.phase='research';state.researchStage='planned';value={artifacts:['research','pattern'],next:hasDelegatedContract(state)?'Read the saved memory research, then research_decide with your implementation rationale or scaffold when ready. Consult primary sources only for concrete uncertainties; optional source failures do not prevent local implementation.':'Read research and pattern, collect current sources, then publish locked synthesis.'};break;
    }
    case 'research_decide':{
      approved();
      if(!hasDelegatedContract(state) || !supportsLocalApiContinuation(contract()) || !state.research || !state.pattern || state.runId || fs.existsSync(p.target))throw factoryFail('factory_research_decision_unavailable');
      if(state.continuationPause && !['research_collect','research_apply','research_recover','research_decide'].includes(state.continuationPause))throw factoryFail('factory_step_unconfirmed');
      const note=typeof input.answer==='string'?input.answer.trim():'';
      if(!note || note.length>4000)throw factoryFail('factory_research_decision_required');
      checkDraftSafety(note,'research');
      // Where another agent's capability could do part of the work, the decision says how the agent gets that work.
      const delegation=delegationDecision(p,contract(),input.delegation_choice);
      state.researchDecision={actor:'pritha',note,...(delegation?{delegation}:{}),operationId:input.operation_id,recordedAt:new Date().toISOString()};
      state.researchStage='advisory-reviewed';delete state.continuationPause;
      value={research:'advisory',decision:note,...(delegation?{delegation}:{}),next:'scaffold',hint:'Unverified external sources remain unverified. Validate the implementation with actual execution.'};break;
    }
    case 'research_status':case 'research_collect':case 'research_recover':case 'research_apply':{
      approved();const phase=input.action.split('_')[1];const args={backend:'host',connector:request.connectorId,phase};
      if(state.continuationProfile==='api-local-v1')args['automatic-recovery']=true;
      if(input.retry_failed===true)args['retry-failed']=true;
      let sources=input.sources;
      if(phase==='collect' && state.continuationProfile==='api-local-v1' && !sources){
        const {topics}=await externalResearchContract(state.contract,{...args,phase:'status'});
        sources=localApiResearchSources(topics);
      }
      if(sources){args.sources=path.join(p.directory,'sources.json');atomicWriteFile(args.sources,JSON.stringify(sources));}
      if(phase==='apply'){args.input=path.join(p.directory,'selection.json');atomicWriteFile(args.input,JSON.stringify(input.selection));}
      const research=await externalResearchContract(state.contract,args);
      if(research.status==='completed')state.researchStage='published';
      else if(research.status==='collected')state.researchStage='collected';
      value=researchPage(research,input.offset??0);break;
    }
    case 'scaffold_plan':contract();value=planScaffoldContract(state.contract);break;
    case 'scaffold':{
      approved();if(fs.existsSync(p.target))throw factoryFail('factory_target_exists');
      const inputRoot=factoryTrialInputRoot(p,contract());
      if(hasDelegatedContract(state) && supportsLocalApiContinuation(contract()) && !state.researchDecision){
        if(state.continuationPause && !['research_collect','research_apply','research_recover','research_decide'].includes(state.continuationPause))throw factoryFail('factory_step_unconfirmed');
        // A scaffold without a recorded decision stands for local implementation only where there was no other choice to make.
        delegationDecision(p,contract());
        state.researchDecision={actor:'pritha',note:'The model chose local implementation and behavioral verification using the available research.',operationId:input.operation_id,recordedAt:new Date().toISOString()};
      }
      const result=scaffoldContract(state.contract,{output:p.target,...(state.researchDecision?{factoryResearchDecision:researchDecisionNote(state.researchDecision)}:{}),...(fs.existsSync(inputRoot)?{preparedTrialInputRoot:inputRoot}:{})});
      if(!result.smokeResult.ok || !result.healthResult.ok || !result.deliveryGit.ok)throw factoryFail('factory_scaffold_failed');
      state.phase='scaffolded';state.scaffoldRevision=result.deliveryGit.revision;value={scaffolded:true,target:p.target,next:'deliver'};break;
    }
    case 'scaffold_refresh':{
      approved();observeDelivery();
      value=await delivery.refreshDeliveryScaffold(state.runId,options);break;
    }
    case 'configure_build':case 'configure_build_model':{
      approved();
      const model=input.action==='configure_build_model'?input.model:state.buildConfiguration?.modelId || request.model;
      if(input.action==='configure_build_model' && request.connectorId!=='neuraldeep')throw factoryFail('factory_build_model_unsupported');
      validateFactoryBuildEffort(request.connectorId,model,input.effort);
      if(state.runId){
        const result=observeDelivery();
        if(result.state.status!=='blocked' || !Array.isArray(result.state.budget?.unaccounted_attempts) || result.state.budget.unaccounted_attempts.length || result.state.budget.legacy_usage_unverified!==false)throw factoryFail('factory_build_configuration_locked');
      }
      if(input.action==='configure_build_model'){
        if(!state.runId)throw factoryFail('factory_build_configuration_locked');
        const preflight=dependencies.buildModelPreflight || (async()=>{const {NeuralDeepProviderService}=await import('../neuraldeep/provider-service.mjs');return new NeuralDeepProviderService(options).require(model);});
        const capabilities=await preflight(model);if(capabilities.tools!==true)throw factoryFail('factory_build_model_unsupported');
      }
      state.buildConfiguration={connectorId:request.connectorId,modelId:model,...(model!==request.model?{parentModelId:request.model}:{}),effort:input.effort,operationId:input.operation_id,approvedBy:'user',approvedAt:new Date().toISOString()};
      value={configured:true,buildConfiguration:state.buildConfiguration,runId:state.runId || null,modelRequests:0};break;
    }
    case 'deliver':case 'delivery_resume':case 'delivery_extend':case 'verify':case 'delivery_status':{
      approved();
      const buildModel=state.buildConfiguration?.modelId || request.model;
      const buildEffort=state.buildConfiguration?.effort ?? inheritedFactoryBuildEffort(request.connectorId,buildModel,request.effort);
      // A revision installs its reviewed verifier in the build worktree, never in the project, and tells the builder what it is revising.
      // A revision also has to show its change: a check that fails on the applied version, or a requested repair that changes the project.
      const revision=improving(state)?{preparedTrialInputRoot:factoryTrialInputRoot(p,contract(),factoryArtifact(p,state,'outcome')),guidance:improvementGuidance(state),
        requireDemonstratedChange:true,requireCodeChange:state.improvement.requireCodeChange===true}:{};
      const buildOptions={...options,...revision,buildExecutor:executor,buildExecutorOptions:{model:buildModel,effort:buildEffort,preset:request.preset,factoryParent:request.factoryParent,
        factoryBudget:{...options,agentParent:p.parent,slug:p.slug,target:p.target,chatId:state.chatId,connectorId:request.connectorId}}};
      let result;
      if(input.action==='deliver'){
        if(state.runId || state.phase!=='scaffolded')throw factoryFail('factory_delivery_already_started');
        reviewProductTrials(p,factoryArtifact(p,state,'outcome'),contract(),{includeInputs:false});
        state.childModelPreflight=await (dependencies.childModelPreflight || preflightFactoryChild)(contract(),p,state,input.operation_id);
        state.runId='voice-'+p.slug+'-'+randomUUID().slice(0,8);
        // Persist the exact run before the first request; a crash cannot invent
        // another delivery identity or repeat charged work.
        atomicWriteFile(p.file,JSON.stringify(state));
        result=await delivery.deliverOutcome(state.outcome,p.target,{...buildOptions,runId:state.runId});
      }else{
        const current=observeDelivery();
        if(input.action==='delivery_extend' && (current.state.version!==input.expected_version
          || !deliveryBudgetExtensionAllowed(current.runRoot,current.state)))throw factoryFail('factory_budget_context_changed');
        if(input.action==='delivery_resume' && current.state.status==='blocked' && !(typeof input.answer==='string' && input.answer.trim())){
          const choices=(current.state.blockers?.[0]?.options || []).map(option=>option.id).filter(id=>/^[a-z][a-z0-9-]{0,79}$/.test(id)).slice(0,8);
          throw Object.assign(factoryFail('factory_delivery_answer_required'),{message:'Delivery is blocked. Call factory_delivery_resume with the required answer parameter from the saved blocker options'+(choices.length?': '+choices.join(', '):'')+'. No runtime probe or build request was started.'});
        }
        if(input.action==='delivery_extend')await new FactoryBudget(buildOptions.buildExecutorOptions.factoryBudget).extend(input.operation_id,{tokens:input.add_tokens || 0,activeMs:input.add_elapsed_ms || 0});
        result=input.action==='delivery_status'?current:await delivery.resumeDelivery(state.runId,{...buildOptions,hostOnly:input.action==='verify',...(input.answer?{answer:input.answer,answeredBy:'user'}:{}),...(input.action==='delivery_extend'?{answeredBy:'user',budgetRequestId:input.operation_id,expectedVersion:input.expected_version,addTokens:input.add_tokens || undefined,addIterations:input.add_iterations || undefined,addElapsedMs:input.add_elapsed_ms || undefined}:{})});
      }
      // resume/deliver return an execution result without runRoot. Re-observe
      // the durable, identity-checked run before reading its Trial evidence.
      result=observeDelivery();
      if(input.action==='verify')state.hostVerifiedIteration=result.state.iteration;
      state.phase='delivery-'+result.state.status;value={runId:state.runId,status:result.state.status,phase:result.state.phase,blockers:result.state.blockers,iteration:result.state.iteration,budget:result.state.budget,worktree:result.worktree?.worktree || null,verification:deliveryVerification(result),manualAcceptance:result.state.status==='accepted'?'accepted':'pending'};break;
    }
    case 'finish':{
      approved();const result=observeDelivery();if(!['verified','awaiting_acceptance','accepted'].includes(result.state.status))throw factoryFail('factory_delivery_not_verified');
      state.localApplication=applyVerifiedFactoryResult(p,state,result);
      if(improving(state) && state.localApplication?.status==='applied'){
        // The revision is the version in the project now; the Outcome it replaced leaves use.
        const {applied,...revision}=state.improvement;
        // Both paths are read back through the session's artifact boundary before either document is touched.
        retireOutcomeSpec(factoryArtifact(p,{outcome:applied.outcome},'outcome').file,{...options,supersededBy:factoryArtifact(p,state,'outcome').file});
        state.improvement={...revision,appliedAt:new Date().toISOString(),replaced:{outcome:applied.outcome,runId:applied.runId}};
      }
      const {rebuildRegistry}=dependencies.registry || await import('./registry.mjs');const {checkCardReadiness}=dependencies.cards || await import('./card-readiness.mjs');rebuildRegistry();
      // The card is part of the handoff: checked live in this instance's Control Center (2026-11-15).
      // Without one (a headless run), the static card checks remain and the result says so.
      const {instanceControlCenterUrl}=dependencies.cards || await import('./card-readiness.mjs');
      const controlCenter=await (instanceControlCenterUrl || (async()=>null))(options);
      const card=controlCenter?await checkCardReadiness(state.agentId,{...options,handoff:true,baseUrl:controlCenter,timeoutMs:15000})
        :{...await checkCardReadiness(state.agentId,{...options,baseUrl:false}),cardContract:'not-checked: no Control Center serves this instance'};
      const accepted=result.state.status==='accepted';
      // A verified revision that could not be applied yet (the agent is running, or the project changed) is not
      // the version in use: the card still serves the applied one, so the handoff is not complete.
      const unapplied=improving(state);
      const firstUse=verifiedFirstUse(p,state,result);
      // What the user still has to grant before a delegating agent can ask another agent. Reading it never fails the handoff.
      const peerAccess=await handoffPeerAccess(p,state.agentId,contract(),{directory:dependencies.peerDirectory});
      const connectionReview=!unapplied && state.localApplication?.status==='applied' ? factoryConnectionHandoff(p,state.agentId,contract(),peerAccess,hasDelegatedContract(state)) : null;
      value={firstUse,...(connectionReview?{connectionReview}:{}),deliveryStatus:result.state.status,localApplication:state.localApplication,manualAcceptance:accepted?'accepted':'pending',card,...(peerAccess?{peerAccess}:{}),...(state.improvement?{improvement:{number:state.improvement.number,applied:!unapplied}}:{}),next:unapplied?'The revision is verified but not applied: '+(state.localApplication?.reason==='service_record_present'?'the agent is running its applied version. Ask the user to stop it from its card, then call finish again.':'resolve the reported application condition, then call finish again.')+' The applied version is unchanged.':card.status!=='ready'?'The agent is not handed over until its card works: '+(card.blockers||[]).slice(0,4).join(' ')+' Resolve these (or the local application condition), then call finish again.':accepted?'Result accepted. Publication retains its separate approval boundary.':readyHandoffNext(firstUse,peerAccess)+(connectionReview?' Name the selected function and each compatible agent from connectionReview, flag any pending verification and link to its owner review page. If the Contract selected none, say so.':'')};state.phase=card.status==='ready' && !unapplied?(accepted?'accepted':'awaiting-manual-acceptance'):'card-blocked';break;
    }
    default:throw factoryFail('factory_input_invalid');
  }
  return {state,value};
}

if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  let request;
  try{
    if(process.argv.length!==3)throw factoryFail('factory_input_invalid');
    request=JSON.parse(factoryRead(process.argv[2],path.dirname(process.argv[2]),100000));
    if(request.version!==1 || path.dirname(request.resultFile)!==path.dirname(process.argv[2]))throw factoryFail('factory_input_invalid');
    loadPrithaRuntimeEnv({root:request.root});
    selectWorkerGitToolchain();
    const result=await executeVoiceFactoryStep(request);atomicWriteFile(request.resultFile,JSON.stringify({version:1,operationId:request.input.operation_id,ok:true,...result}));
  }catch(error){
    if(request?.resultFile){
      let state=request.state;try{state=loadVoiceFactory(voiceFactoryPaths(request),request) || state;}catch{/* preserve original binding */}
      // A product Trial rule carries a host-authored sentence naming what to correct.
      const rule=/^factory_product_trial_[a-z_]+$/.test(error.code || '') && typeof error.detail==='string'?' '+error.detail:'';
      atomicWriteFile(request.resultFile,JSON.stringify({version:1,operationId:request.input.operation_id,ok:false,state,value:{error:/^[a-z_]{1,80}$/.test(error.code || '')?error.code:'factory_step_failed'},diagnostic:redactSensitiveText(String(error.message)+rule).slice(0,5000)}));
    }
    process.exitCode=1;
  }
}
