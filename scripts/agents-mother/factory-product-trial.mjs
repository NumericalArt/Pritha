import {hasDirectPeers,validateDirectPeer,directPeerVerifier} from './direct-peer-trial.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { atomicCompareAndSwapFile } from '../lib/atomic-file.mjs';
import { privateStateDirectory, privateStateFile } from '../lib/private-state-path.mjs';
import { parseBoundedJson } from '../lib/bounded-json.mjs';
import { redactSensitiveText } from '../lib/redaction.mjs';
import { renderOutcomeSpecFromContract, validateOutcomeSpecText } from './outcome-spec.mjs';
import { preparedTrialInputFiles } from './prepared-trial-inputs.mjs';
import {factoryTrialInputRoot} from './factory-proposal-revision.mjs';
import { safeTrialInputPath } from './trial-input-declarations.mjs';
import { scaffoldCapability } from './scaffold/capabilities.mjs';
import { apiProcessPortConfiguration } from './scaffold/api-process.mjs';
import {LOCAL_APPLICATION_POLICY,LOCAL_APPLICATION_TEXT} from './factory-local-application-policy.mjs';
import {childProviderConfiguration} from '../lib/managed-child-configuration.mjs';
import {childModelSourceFiles} from '../lib/child-model-sources.mjs';
import {delegatesToPeers} from './communication.mjs';
import {childCommunicationConfiguration} from './scaffold/peer-client.mjs';
import {peerClientSourceFiles} from '../lib/peer-client-sources.mjs';
import {readEnrollments} from '../agent-communication/directory.mjs';
import {validateAgainstSchema} from '../agent-communication/contracts.mjs';

const verifierPath = 'verification/product.mjs';
const provenance = 'host-template:api-cli-product-v2';
// The verifier of an agent that delegates to another agent: the same checks,
// and a local responder that answers as the host's peer route does.
const peerProvenance = 'host-template:api-cli-product-v3';
const provenanceOf = (data,trial) => hasDirectPeers(trial) || data.fm?.factory_configuration_revision ? 'host-template:api-cli-product-v4' : delegatesToPeers(data.communication) ? peerProvenance : provenance;
const stopPath = 'verification/managed-stop.mjs';
const stopProvenance = 'host-template:api-managed-stop-v1';
export const PRODUCT_HOST_CHECKS = Object.freeze({
  model_connection: 'Without a model connection, health remains available and a valid product request returns an explicit JSON service error without calling a model.',
  managed_start: 'Managed Start forwards the approved model URL, token and port to its server without logging the connection.',
  managed_stop: 'Managed Stop proves process ownership, preserves foreign processes and unrelated state, and supports repeated Stop without a model connection.',
});
const productCases = trial => [...(trial.http || []), ...(trial.cli || [])];
const sha256 = content => createHash('sha256').update(content).digest('hex');
// `detail` is a host-authored sentence naming the violated rule. It never
// quotes example content, so it is safe to return to the builder model.
const fail = (code, detail) => { throw Object.assign(new Error('Prepare and review an independent HTTP/CLI product Trial before approving this Outcome.'), detail ? { code, detail } : { code }); };
export const PRODUCT_MODEL_ERRORS = Object.freeze(['provider_pending_auth','provider_unavailable','provider_rate_limited','provider_timeout']);
const MODEL_ERRORS = PRODUCT_MODEL_ERRORS;
/** The verifier replaces this text in `peer_output` with fresh text on every
 * run, so an answer that carries it can only come from the other agent. */
export const PEER_TEXT = '__PRITHA_PEER_TEXT__';
/** The `peer_error` values of an example, and how the local responder shows
 * each one, as the host does: no candidate at discover, a refusal of the
 * delegation with an HTTP status, a task that ends in its receipt, or a task
 * that ends in its result. The third value is the error's reason. */
export const PRODUCT_PEER_FAILURES = Object.freeze({
  peer_no_match: ['discover'],
  peer_authorization_denied: ['delegate', 403, 'grant_revoked'],
  peer_budget_exhausted: ['delegate', 429, 'quota'],
  peer_evidence_stale: ['delegate', 409],
  peer_busy: ['receipt', 'rejected', 'provider_busy'],
  peer_unavailable: ['receipt', 'rejected', 'not_running'],
  peer_deadline_exceeded: ['result', 'failed'],
  peer_executor_error: ['result', 'failed'],
  peer_result_invalid: ['result', 'failed', 'response_invalid'],
  peer_outcome_unknown: ['result', 'outcome_unknown'],
});
export const PRODUCT_PEER_ERRORS = Object.freeze(Object.keys(PRODUCT_PEER_FAILURES));
const PEER_FIELDS = Object.freeze(['peer_output', 'peer_error', 'peer_capability']);
const MAX_PEER_PROOF_BYTES = 48000;
const plainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const peerUnavailable = detail => fail('factory_product_trial_peer_capability_unavailable', detail);

/**
 * The declared interface of every capability a delegating agent consumes, read
 * from the user-reviewed enrollments of the selected instance: `[{ reference,
 * portable }]` in the order of the references, `portable` without the
 * provider's agent ID. Empty for every other agent. A protected Trial can
 * verify a caller only against one declared interface, so a capability that
 * is not enrolled, or that agents of this instance declare differently, is
 * refused. Nothing here says that the provider is verified, running or
 * granted: those are decided when the agent delegates.
 */
export function consumedPeerCapabilities(data, paths) {
  if (!delegatesToPeers(data.communication)) return [];
  if (!paths?.root || !paths?.stateRoot) peerUnavailable('The capabilities this agent consumes are read from the capability directory of the selected Pritha instance, and this step did not name the instance.');
  const { records } = readEnrollments({ root: paths.root, stateRoot: paths.stateRoot });
  const capabilities = childCommunicationConfiguration(data).consumes.map(reference => {
    const [id, major] = reference.split('@');
    const declared = new Map();
    for (const { portable } of records) {
      if (portable.capability_id !== id || portable.capability_version.split('.')[0] !== major) continue;
      const { agent_id: _provider, ...shared } = portable;
      declared.set(canonical(shared), shared);
    }
    if (!declared.size) peerUnavailable('No agent of this Pritha instance is enrolled for the capability ' + reference + '. Consume an enrolled capability, or implement the function in this agent.');
    if (declared.size > 1) peerUnavailable('Agents of this Pritha instance declare the capability ' + reference + ' differently, so one protected Trial cannot verify a caller of it.');
    return { reference, portable: [...declared.values()][0] };
  });
  const text = JSON.stringify(capabilities);
  if (Buffer.byteLength(text) > MAX_PEER_PROOF_BYTES || redactSensitiveText(text) !== text) peerUnavailable('The declaration of a consumed capability is too large for a protected Trial or contains text that resembles a private value.');
  return capabilities;
}

/** The capabilities a Trial is checked against: the ones a hash-pinned
 * verifier already carries (`context.peerCapabilities`), or the current
 * enrollments of `context.paths`. */
function peerCapabilitiesOf(data, context) {
  if (!delegatesToPeers(data.communication)) return [];
  const given = context?.peerCapabilities;
  if (given === undefined) return consumedPeerCapabilities(data, context?.paths);
  const consumes = childCommunicationConfiguration(data).consumes;
  if (!Array.isArray(given) || given.length !== consumes.length || given.some((item, index) => item?.reference !== consumes[index]
      || !plainObject(item.portable?.output_schema) || !plainObject(item.portable?.limits))) {
    peerUnavailable('The protected verifier was prepared for other capabilities than the Contract consumes now. Prepare the product Trial again.');
  }
  return given;
}

/** Checks the peer fields of one http example of a delegating agent. Returns
 * true for a successful example that shows a delegation. */
function validatePeerExample(check, at, success, status, peers) {
  const has = key => check[key] !== undefined;
  if (!has('peer_output') && !has('peer_error')) {
    if (has('peer_capability')) fail('factory_product_trial_invalid', at + 'peer_capability belongs to an example with peer_output or peer_error.');
    return false;
  }
  if (has('peer_output') && has('peer_error')) fail('factory_product_trial_invalid', at + 'use peer_output for the answer of the other agent or peer_error for its failure, not both.');
  const peer = has('peer_capability') ? peers.find(item => item.reference === check.peer_capability) : peers.length === 1 ? peers[0] : null;
  if (!peer) {
    fail('factory_product_trial_invalid', at + (has('peer_capability')
      ? 'peer_capability must be one of the capability references the Contract consumes.'
      : 'this agent consumes several capabilities, so the example must name one of them in peer_capability.'));
  }
  if (!success && (status < 500 || !Object.hasOwn(check, 'expected_json'))) {
    fail('factory_product_trial_invalid', at + 'an example in which the other agent fails or its answer is refused is the fallback: expected_status 500–599 with the expected_json of that error.');
  }
  if (has('peer_error')) {
    if (!PRODUCT_PEER_ERRORS.includes(check.peer_error) || success) fail('factory_product_trial_invalid', at + 'peer_error is one of ' + PRODUCT_PEER_ERRORS.join(', ') + ' and belongs to an error example.');
    return false;
  }
  if (!plainObject(check.peer_output)) fail('factory_product_trial_invalid', at + 'peer_output must be a JSON object: the result the other agent returns.');
  const text = JSON.stringify(check.peer_output);
  if (success && (!text.includes(PEER_TEXT) || !JSON.stringify(check.expected_json).includes(PEER_TEXT) && check.model_output === undefined)) {
    fail('factory_product_trial_peer_proof_required', at + 'peer_output of a successful example must contain ' + PEER_TEXT + ', and expected_json must contain it too unless the example has model_output. The host replaces it with fresh text on every run, which shows that the answer comes from the other agent.');
  }
  const sample = JSON.parse(text.replaceAll(PEER_TEXT, 'a'.repeat(40)));
  if (validateAgainstSchema(peer.portable.output_schema, sample).length || Buffer.byteLength(canonical(sample)) > peer.portable.limits.max_output_bytes) {
    fail('factory_product_trial_invalid', at + 'peer_output must satisfy the output schema of ' + peer.reference + ', with ' + PEER_TEXT + ' standing for 40 letters and digits: the host delivers no other result.');
  }
  return success;
}

export function managedStopVerifier(data) {
  const template = fs.readFileSync(new URL('./scaffold/templates/managed-stop-trial.mjs.tmpl', import.meta.url), 'utf8');
  return 'const managedStop = '+JSON.stringify({portVariable:apiProcessPortConfiguration(data).variable})+';\n'+template;
}

// Read data from our template prefix without evaluating verifier code.
export function productExamples(content){
  const match=/^const checks = JSON\.parse\(([^\n]+)\);\n/.exec(content);
  if(!match)return [];
  try{
    const checks=JSON.parse(JSON.parse(match[1]));
    return Object.entries(checks).filter(([k])=>['http','cli'].includes(k)).flatMap(([kind,values])=>(Array.isArray(values)?values:[values]).map(c=>({interface:kind,input:kind==='cli'?c.argv.slice(2):c.input_json,expected:c.expected_json})));
  }catch{return [];}
}

function nodeCommand(argv) {
  if (!Array.isArray(argv) || argv.length < 2 || argv.length > 24 || argv[0] !== 'node'
      || !safeTrialInputPath(argv[1]) || !argv[1].startsWith('scripts/') || !argv[1].endsWith('.mjs')
      || argv.some(value => typeof value !== 'string' || value.length > 2000 || /[\x00-\x1f]/.test(value))) {
    fail('factory_product_trial_invalid', 'A command must be ["node","scripts/<file>.mjs", ...] with at most 24 plain text arguments.');
  }
}

/**
 * Checks product examples against the Contract data. `context` matters only
 * for an agent that delegates to another agent: `{ paths }` names the instance
 * whose enrollments declare the consumed capabilities, or `{ peerCapabilities }`
 * gives the declarations a hash-pinned verifier carries.
 */
export function validateProductTrial(trial, data, context = {}) {
  const provider=childProviderConfiguration(data),llm=provider?.connection==='pritha',modelLed=data.outcomeApprovalPolicy==='request-delegated-local-v1';
  const delegating=delegatesToPeers(data.communication);
  let json;
  try {
    json = JSON.stringify(trial);
    parseBoundedJson(json, { maxBytes: 12000, maxDepth: 8, maxNodes: 500 });
  } catch { fail('factory_product_trial_invalid', 'The product examples must be JSON of at most 12 KB, 8 nesting levels and 500 values.'); }
  if (!trial || Array.isArray(trial) || Object.keys(trial).some(key => !['cli', 'http', 'host_checks'].includes(key))) fail('factory_product_trial_invalid', 'Product examples are an object that contains only http, cli and host_checks.');
  if (!trial.cli && !trial.http) fail('factory_product_trial_invalid', 'Provide at least one http or cli example.');
  if (redactSensitiveText(json) !== json) fail('factory_product_trial_invalid', 'An example contains text that resembles a credential or another private value. Use neutral sample text.');
  const capability = scaffoldCapability(data);
  if (capability.adapter !== 'api-process-v1') fail('factory_product_trial_interfaces', 'Product examples are supported for a local API process (runtimeFamily=api, serviceMode=process, primaryInterface=api).');
  if (!trial.http) fail('factory_product_trial_interfaces', 'A local API process needs at least one http example.');
  const peers=peerCapabilitiesOf(data,context);
  let delegated=0;
  if (capability.interfaces.includes('cli') !== Boolean(trial.cli)) {
    fail('factory_product_trial_interfaces', trial.cli
      ? 'The Contract declares no CLI interface. Remove the cli examples, or declare secondaryInterfaces=CLI with a cliEntrypoint in the brief.'
      : 'The Contract declares a CLI interface, so cli examples are required. For an HTTP-only product set secondaryInterfaces=none and omit cliEntrypoint in the brief.');
  }
  if (trial.host_checks !== undefined && (!trial.host_checks || Array.isArray(trial.host_checks)
      || typeof trial.host_checks !== 'object' || Object.entries(trial.host_checks).some(([kind,ids]) =>
        !Object.hasOwn(PRODUCT_HOST_CHECKS,kind) || kind!=='managed_stop' && !llm && !(delegating && kind==='managed_start')
        || !Array.isArray(ids) || !ids.length || ids.length>32 || ids.some(id=>typeof id!=='string' || !id || id.length>200)))) {
    fail('factory_product_trial_coverage_invalid', 'host_checks accepts managed_stop and, for a Pritha model connection, model_connection and managed_start; each needs a non-empty list.');
  }
  for (const [kind, cases] of Object.entries(trial).filter(([kind])=>kind==='cli' || kind==='http')) {
    if (!Array.isArray(cases) || cases.length < (modelLed?1:2) || cases.length > 8) fail('factory_product_trial_variants_required', 'Provide between '+(modelLed?1:2)+' and 8 '+kind+' examples.');
    const signatures = new Map(), outputs = new Set();
    for (const [index, check] of cases.entries()) {
      const at = kind+'['+index+']: ';
      const fields = kind === 'cli' ? ['argv','expected_exit'] : ['argv','port_variable','path','input_json','expected_status','peer_mocks',...PEER_FIELDS];
      if (plainObject(check) && !(delegating && kind==='http') && PEER_FIELDS.some(key=>Object.hasOwn(check,key))) {
        fail('factory_product_trial_invalid', at+'peer_output, peer_error and peer_capability belong to an http example of an agent with communication mode client or both.');
      }
      if (!check || Array.isArray(check) || Object.keys(check).some(key => ![...fields,'expected_json','covers',...(llm?['model_output','model_error']:[])].includes(key))) {
        fail('factory_product_trial_invalid', at+'an example is an object with only its documented fields'+(llm?'.':'; model_output and model_error need a Pritha model connection.'));
      }
      if (!Array.isArray(check.covers) || !check.covers.length || check.covers.some(id=>typeof id!=='string' || id.length>200)) fail('factory_product_trial_invalid', at+'name at least one product function that this example demonstrates.');
      nodeCommand(check.argv);
      if (kind==='cli' && check.argv[1] !== (data.cliEntrypoint || 'scripts/agent-cli.mjs')) fail('factory_product_trial_interfaces', at+'a cli example must run the Contract CLI entrypoint.');
      const status=kind==='cli'?(check.expected_exit??0):(check.expected_status??200);
      const success=status===(kind==='cli'?0:200);
      if(check.peer_mocks!==undefined){
        if(kind!=='http' || delegating)fail('factory_product_trial_invalid','Direct HTTP peer fixtures belong to direct HTTP product examples.');
        validateDirectPeer(check);
      }
      const maxStatus=llm || delegating || check.peer_mocks?599:499;
      if (!Number.isInteger(status) || !success && (kind==='cli'?status<1 || status>125:status<400 || status>maxStatus)) {
        fail('factory_product_trial_invalid', at+(kind==='cli'?'expected_exit is 0 for success or 1–125 for an error.':'expected_status is 200 for success or 400–'+maxStatus+' for an error.'));
      }
      if ((success || Object.hasOwn(check,'expected_json')) && (!check.expected_json || Array.isArray(check.expected_json) || typeof check.expected_json!=='object')) fail('factory_product_trial_invalid', at+'expected_json must be a JSON object, not an array, text or null.');
      if (kind==='http' && check.port_variable!==capability.apiPort.variable) {
        throw Object.assign(new Error('The HTTP Trial must use the Contract port variable.'), {code:'factory_product_trial_port_mismatch', expectedPortVariable:capability.apiPort.variable});
      }
      if (kind==='http' && (check.argv.length!==2 || check.argv[1]!=='scripts/server.mjs'
          || !/^\/[A-Za-z0-9/_-]{0,120}$/.test(check.path) || check.path.startsWith('//') || !check.input_json || Array.isArray(check.input_json) || typeof check.input_json!=='object')) {
        fail('factory_product_trial_invalid', at+'an http example needs a path such as /run (letters, digits, /, _ and - only) and an input_json object.');
      }
      if(llm){
        if(success && (check.model_output===undefined || !modelLed && (!JSON.stringify(check.expected_json).includes('__PRITHA_MODEL_TEXT__') || !JSON.stringify(check.model_output || '').includes('__PRITHA_MODEL_TEXT__')))) {
          fail('factory_product_trial_model_proof_required', at+(check.model_output===undefined?'a successful example of a model-connected product needs model_output, the simulated model answer.':'expected_json and model_output must both contain __PRITHA_MODEL_TEXT__.'));
        }
        if(check.model_error!==undefined && (!MODEL_ERRORS.includes(check.model_error) || success || check.model_output!==undefined)) {
          fail('factory_product_trial_invalid', at+'model_error is one of '+MODEL_ERRORS.join(', ')+' and belongs to an error example (status 400–599) without model_output.');
        }
        if(check.model_output!==undefined && typeof check.model_output!=='string' && (!check.model_output || typeof check.model_output!=='object' || Array.isArray(check.model_output)))fail('factory_product_trial_invalid', at+'model_output must be text or a JSON object.');
      }
      if(validatePeerExample(check,at,success,status,peers))delegated++;
      const signature=canonical(kind==='http'?[check.path,check.input_json]:check.argv);
      if(signatures.has(signature))fail('factory_product_trial_invalid', at+'this request repeats an earlier example; every example needs a different input.');
      signatures.set(signature,success);
      if(success)outputs.add(canonical(check.expected_json));
    }
    if([...signatures.values()].filter(Boolean).length<(modelLed?1:2) || !modelLed && outputs.size<2) {
      fail('factory_product_trial_variants_required', modelLed?'Include at least one successful '+kind+' example.':'Include at least two successful '+kind+' examples with different expected_json.');
    }
  }
  if(delegating && !delegated)fail('factory_product_trial_peer_proof_required', 'Include at least one successful http example with peer_output. Without it no example shows that the agent delegates to another agent.');
}

const canonical=value=>JSON.stringify(value,(_key,val)=>val && typeof val==='object' && !Array.isArray(val)?Object.fromEntries(Object.keys(val).sort().map(k=>[k,val[k]])):val);
const quote=value=>/^[a-zA-Z0-9_.:/-]+$/.test(value)?value:"'"+value.replaceAll("'","'\"'\"'")+"'";
export function firstUseExamples(trial,data){
  const cli=trial.cli?.find(c=>(c.expected_exit??0)===0),http=trial.http.find(c=>(c.expected_status??200)===200);
  const port=apiProcessPortConfiguration(data);
  return {...(cli?{cli:cli.argv.map(quote).join(' ')}:{}),
    server:port.variable+'='+port.port+' node scripts/server.mjs',
    http:'curl -sS -H '+quote('Content-Type: application/json')+' --data '+quote(JSON.stringify(http.input_json))+' '+quote('http://127.0.0.1:'+port.port+http.path)};
}
/** What the verifier of a delegating agent is bound to: the recorded
 * declaration, the reviewed peer client, how each failure is shown, and the
 * declared interface of every consumed capability. */
function peerTrialProof(data,capabilities){
  return {configuration:childCommunicationConfiguration(data),files:Object.fromEntries(peerClientSourceFiles().map(file=>[file.path,sha256(file.content)])),failures:PRODUCT_PEER_FAILURES,capabilities};
}
/** The `capabilities` a prepared verifier of a delegating agent carries, or
 * undefined when the text has no such line. */
export function verifierPeerCapabilities(content){
  const match=/^const peerProof = ([^\n]+);\n/m.exec(content || '');
  if(!match)return undefined;
  try{return JSON.parse(match[1]).capabilities;}catch{return undefined;}
}
/** The protected verifier text. An agent that delegates gets the v3 template
 * and a `peerProof` line; for every other agent the text is the v2 one,
 * byte for byte. `context` is the one of `validateProductTrial`. */
export function productTrialVerifier(trial,data,context={}){
  const peers=peerCapabilitiesOf(data,context);
  validateProductTrial(trial,data,{peerCapabilities:peers});
  const firstUse=firstUseExamples(trial,data);
  const delegating=delegatesToPeers(data.communication);
  let template=fs.readFileSync(delegating?new URL('./scaffold/templates/product-trial-v3.mjs.tmpl',import.meta.url):new URL('./scaffold/templates/product-trial.mjs.tmpl',import.meta.url),'utf8');
  if(hasDirectPeers(trial))template=directPeerVerifier(template);
  if(data.fm?.factory_configuration_revision==='port'){
    const {variable,port}=apiProcessPortConfiguration(data);
    template += '\n'+[
      "const revisedManifest=JSON.parse(readFileSync('operations/manifest.json','utf8'));",
      "assert.equal(revisedManifest.agent_id,"+JSON.stringify(data.agentId)+");",
      "for(const value of [revisedManifest.health_url,revisedManifest.local_upstream_url]) { const url=new URL(value); assert.equal(url.protocol,'http:'); assert.ok(['127.0.0.1','localhost','[::1]'].includes(url.hostname)); assert.equal(Number(url.port),"+port+"); }",
      "assert.ok(readFileSync('.env.example','utf8').split(String.fromCharCode(10)).some(line=>line.trimEnd()==="+JSON.stringify(variable+'='+port)+"),'The environment example must declare the approved default port.');"
    ].join('\n')+'\n';
  }
  const provider=childProviderConfiguration(data);
  const modelProof=provider?.connection==='pritha'?{configuration:provider,files:Object.fromEntries(childModelSourceFiles(provider).map(file=>[file.path,sha256(file.content)]))}:null;
  return 'const checks = JSON.parse('+JSON.stringify(JSON.stringify(trial))+');\nconst firstUse = '+JSON.stringify(firstUse)+';\nconst modelProof = '+JSON.stringify(modelProof)+';\n'
    +(delegating?'const peerProof = '+JSON.stringify(peerTrialProof(data,peers))+';\n':'')+template;
}
export function prepareProductTrial(paths, outcome, data, trial) {
  const context={peerCapabilities:peerCapabilitiesOf(data,{paths})};
  validateProductTrial(trial, data, context);
  const checked = validateOutcomeSpecText(outcome.text, { root: paths.root });
  const cases=productCases(trial);
  const covers=[...new Set(cases.flatMap(c=>c.covers))];
  const host=trial.host_checks || {};
  if([...covers,...Object.values(host).flat()].some(id=>!checked.coverage.some(row=>row.id===id)))fail('factory_product_trial_coverage_invalid');
  // A JSON exchange cannot demonstrate process management or the delivery of another interface.
  // Keep such original obligations independent even if a proposed mapping mentions them.
  if(checked.coverage.some(r=>covers.includes(r.id) && /\b(?:start\s*\/\s*stop|managed (?:start|stop|service)|autostart|launchd|telegram|deployment)\b/i.test(r.statement)))fail('factory_product_trial_coverage_invalid');
  for(const id of [...(host.model_connection || []),...(host.managed_start || [])])if(!covers.includes(id))covers.push(id);
  const guide=checked.coverage.find(row=>row.statement.replace(/\.$/,'')==='Runnable project with a user guide and verification evidence');
  if(guide && !covers.includes(guide.id))covers.push(guide.id);
  const stopCovers=[...new Set([...(host.managed_stop || []),guide?.id || covers[0]])];
  const allCovers=new Set([...covers,...stopCovers]);
  const content=productTrialVerifier(trial,data,context);
  const stopContent = managedStopVerifier(data);
  const targets = [...new Set(cases.map(check => check.argv[1]))];
  const trialSection=text=>text.match(/^## Trials\n([\s\S]*?)(?=^## Demo script$)/m)?.[1] || '';
  const blocks=text=>trialSection(text).split(/(?=^### Trial: )/m).map(b=>b.trim()).filter(Boolean);
  const generated=new Set(blocks(renderOutcomeSpecFromContract(data)));
  const keep=blocks(outcome.text).filter(b=>{
    if(b.startsWith('### Trial: product-http-cli\n') && [provenance,peerProvenance].some(value=>b.includes(' :: '+value)))return false;
    if(b.startsWith('### Trial: managed-stop\n') && b.includes(' :: '+stopProvenance))return false;
    const ids=[...b.matchAll(/^- Covers: ([^\n]+)/gm)].map(m=>m[1]);
    return !generated.has(b) || data.outcomeApprovalPolicy!=="request-delegated-local-v1" && (!ids.length || !ids.every(id=>allCovers.has(id)));
  });
  const block = [
    '## Trials', '', '### Trial: product-http-cli', '',
    '- Statement: Each selected interface returns the approved JSON for different inputs, and the first-use commands are documented.'+(childProviderConfiguration(data)?.connection==='pritha'?' The protected verifier also checks missing model connection, health, and Managed Start connection forwarding and log privacy.':'')
      +(delegatesToPeers(data.communication)?' It answers delegated requests itself as a local responder and calls no other agent: it checks the task context, discovery before delegation, the declared input only, one task per example, the fallback when the other agent fails or the peer connection is missing, and that Managed Start forwards the peer connection without logging it.':''),
    '- Kind: automated', ...covers.map(id => '- Covers: ' + id),
    '- Isolation: none', '- When argv: ["node", "' + verifierPath + '"]', '- When cwd: .',
    '- Then exit code: 0', ...targets.map(target => '- Product target: ' + target),
    '- Verifier input: ' + verifierPath + ' :: sha256:' + sha256(content) + ' :: ' + provenanceOf(data,trial),
    '- Timeout ms: 120000', '',
    '### Trial: managed-stop', '',
    '- Statement: Stop preserves foreign processes and unrelated state, rejects corrupted ownership records, stops its own server and permits repeated Stop.',
    '- Kind: automated', ...stopCovers.map(id=>'- Covers: '+id), '- Isolation: none',
    '- When argv: ["node", "'+stopPath+'"]', '- When cwd: .', '- Then exit code: 0',
    '- Product target: scripts/service-control.mjs', '- Product target: scripts/server.mjs',
    '- Verifier input: '+stopPath+' :: sha256:'+sha256(stopContent)+' :: '+stopProvenance,
    '- Timeout ms: 120000', '', ...keep.map(b=>b+'\n'), '',
  ].join('\n');
  let next = outcome.text.replace(/## Trials\n[\s\S]*?(?=## Demo script)/, ()=>block);
  if(!/^local_application:/m.test(next))next=next.replace(/^---\n/,'---\nlocal_application: '+LOCAL_APPLICATION_POLICY+'\n');
  if(!next.includes(LOCAL_APPLICATION_TEXT))next+='\n## Local application\n\n'+LOCAL_APPLICATION_TEXT+'\n';
  const validation = validateOutcomeSpecText(next, { root: paths.root });
  if (validation.issues.some(issue => !['OS015', 'OS016'].includes(issue.code))) fail('factory_product_trial_invalid');
  const inputRoot = privateStateDirectory(paths.stateRoot, factoryTrialInputRoot(paths,data,outcome));
  const file = privateStateFile(paths.stateRoot, path.join(inputRoot, verifierPath));
  const previous = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  atomicCompareAndSwapFile(file, previous, content);
  const stopFile = privateStateFile(paths.stateRoot, path.join(inputRoot, stopPath));
  atomicCompareAndSwapFile(stopFile, fs.existsSync(stopFile)?fs.readFileSync(stopFile,'utf8'):null, stopContent);
  atomicCompareAndSwapFile(outcome.file, outcome.text, next);
  return { artifact: 'outcome', sha256: sha256(next), verifier: { path: verifierPath, sha256: sha256(content), provenance: provenanceOf(data,trial) },
    managedStopVerifier: {path:stopPath,sha256:sha256(stopContent),provenance:stopProvenance},
    checks: trial, hostChecks:PRODUCT_HOST_CHECKS, next: 'Read the updated Outcome and request its separate approval. Use trial.host_checks to bind model_connection, managed_start or managed_stop to their requiredCoverage IDs; do not claim lifecycle evidence using a JSON case alone. Product and managed Stop verifiers execute only during approved Trials. The server must support --managed-instance and expose that identity at /health; Stop must validate the record against the actual process before stopping it.' };
}

// Reused before showing an approval and immediately before its effect. Existing
// accepted documents are handled by their original locks, not a new approval.
export function reviewProductTrials(paths, outcome, data, { includeInputs = true } = {}) {
  const checked = validateOutcomeSpecText(outcome.text, { root: paths.root });
  if (checked.issues.some(issue => !['OS015', 'OS016'].includes(issue.code))) fail('factory_product_trial_invalid');
  const automated = checked.parsed.trials.filter(trial => trial.kind === 'automated' && trial.productTargets?.length);
  if (data.runtimeFamily === 'api' && data.serviceMode === 'process') {
    const targets = automated.flatMap(trial => trial.productTargets);
    if (outcome.frontmatter?.status==='draft' && automated.some(t=>t.verifierInputs?.some(v=>v.provenance==='host-template:api-cli-product-v1'))) fail('factory_product_trial_required');
    if (!targets.includes('scripts/server.mjs') || scaffoldCapability(data).interfaces.includes('cli')
        && !targets.includes(data.cliEntrypoint || 'scripts/agent-cli.mjs')) {
      fail('factory_product_trial_required');
    }
    // Existing approved evidence stays bound to its original document. Every
    // new approval includes the independent ownership regression test.
    if(outcome.frontmatter?.status==='draft'){
      const stop=automated.find(t=>t.id==='managed-stop');
      const expected=sha256(managedStopVerifier(data));
      if(!stop || !stop.productTargets.includes('scripts/service-control.mjs')
          || JSON.stringify(stop.argv)!==JSON.stringify(['node',stopPath]) || stop.cwd!=='.' || stop.thenExitCode!==0
          || !stop.verifierInputs?.some(v=>v.path===stopPath && v.hash==='sha256:'+expected && v.provenance===stopProvenance))fail('factory_managed_stop_trial_required');
    }
  }
  if (!includeInputs) return [];
  if (!checked.parsed.trials.some(trial => trial.verifierInputs || trial.productTargets)) return [];
  const inputRoot = privateStateDirectory(paths.stateRoot, factoryTrialInputRoot(paths,data,outcome), { create: false });
  if (!inputRoot) fail('factory_trial_inputs_missing');
  const files=preparedTrialInputFiles({ trials: checked.parsed.trials }, inputRoot).map(file => ({
    path: file.path, sha256: sha256(file.content), content: file.content.toString('utf8'),
  }));
  const delegating=delegatesToPeers(data.communication);
  if(outcome.frontmatter?.status==='draft' && (childProviderConfiguration(data)?.connection==='pritha' || delegating)){
    // A new approval binds the verifier the host would write now: the same
    // examples, the reviewed client files and, for an agent that delegates,
    // the capabilities as they are enrolled at this moment.
    const stale=delegating?'factory_product_trial_peer_proof_required':'factory_product_trial_model_proof_required';
    const content=files.find(file=>file.path===verifierPath)?.content;
    let trial;try{trial=JSON.parse(JSON.parse(content?.match(/^const checks = JSON\.parse\(([^\n]+)\);\n/)?.[1]));}catch{fail(stale);}
    if(content!==productTrialVerifier(trial,data,{paths}))fail(stale,delegating?'The protected verifier is not the one the host prepares now for these examples and the enrolled capabilities. Prepare the product Trial again.':undefined);
    const guide=checked.coverage.find(row=>row.statement.replace(/\.$/,'')==='Runnable project with a user guide and verification evidence');
    const host=trial.host_checks || {},covers=[...new Set([...productCases(trial).flatMap(c=>c.covers),...(host.model_connection || []),...(host.managed_start || []),...(guide?[guide.id]:[])])];
    const stopCovers=[...new Set([...(host.managed_stop || []),guide?.id || covers[0]])];
    const same=(actual,expected)=>Array.isArray(actual) && JSON.stringify([...new Set(actual)].sort())===JSON.stringify([...expected].sort());
    if(!same(automated.find(t=>t.id==='product-http-cli')?.covers,covers)
        || !same(automated.find(t=>t.id==='managed-stop')?.covers,stopCovers))fail('factory_product_trial_coverage_invalid');
  }
  return files;
}
