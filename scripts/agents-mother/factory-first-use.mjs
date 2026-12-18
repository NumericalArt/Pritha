import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {factoryArtifact,factoryRead} from './voice-factory-state.mjs';
import {verifyTrialResultFreshness} from './trial-runner.mjs';
import {familyGrantInstructions} from '../family-memory/policy.mjs';
import {contractData} from './contract.mjs';
import {validateOutcomeSpecText} from './outcome-spec.mjs';
import {firstUseExamples,validateProductTrial,verifierPeerCapabilities,PEER_TEXT} from './factory-product-trial.mjs';
import {delegatesToPeers} from './communication.mjs';
import {createHash} from 'node:crypto';

/** Whether the observed output is the example with each placeholder replaced
 * by one run's 40-character text from the other agent. */
export function matchesExample(actual,expected){
  const nonces={};
  const visit=(a,b)=>{
    if(typeof b==='string' && b.includes(PEER_TEXT)){
      if(typeof a!=='string')return false;
      const parts=b.split(/(__PRITHA_PEER_TEXT__)/),escape=text=>text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
      const placeholders=parts.filter((_part,index)=>index%2);
      const match=new RegExp('^'+parts.map((part,index)=>index%2?'([a-f0-9]{40})':escape(part)).join('')+'$').exec(a);
      if(!match)return false;
      return placeholders.every((name,index)=>(nonces[name] ||= match[index+1])===match[index+1]);
    }
    if(b && typeof b==='object')return a && typeof a==='object' && Array.isArray(a)===Array.isArray(b) && isDeepStrictEqual(Object.keys(a).sort(),Object.keys(b).sort()) && Object.keys(b).every(key=>visit(a[key],b[key]));
    return isDeepStrictEqual(a,b);
  };
  return visit(actual,expected) && Object.keys(nonces).length>0;
}

/** Only a v2 protected verifier, or the v3 one of an agent that delegates, can
 * attest these command/output pairs. Render no command supplied by product
 * stdout. Older Outcomes retain their locks. */
export function verifiedFirstUse(p,s,result){
  if(!['verified','awaiting_acceptance','accepted'].includes(result.state.status))return null;
  const ref=result.state.last_trial_result,dir=result.worktree?.worktree;
  if(!dir || !result.runRoot || dir!==path.join(result.runRoot,'worktree') || !/^trial-results\/verification-\d+\.json$/.test(ref?.path))return null;
  const spec=factoryArtifact(p,s,'outcome');
  const checked=validateOutcomeSpecText(spec.text,{root:p.root});
  const trial=checked.parsed.trials.find(t=>t.id==='product-http-cli');
  const verifier=trial?.verifierInputs?.find(v=>v.path==='verification/product.mjs' && ['host-template:api-cli-product-v2','host-template:api-cli-product-v3'].includes(v.provenance));
  if(!verifier)return null;
  const content=factoryRead(path.join(dir,verifier.path),dir,128000);
  if('sha256:'+createHash('sha256').update(content).digest('hex')!==verifier.hash)return null;
  const match=/^const checks = JSON\.parse\(([^\n]+)\);\n/.exec(content);
  if(!match)return null;
  const cases=JSON.parse(JSON.parse(match[1])),data=contractData(s.contract,{root:p.root}),peerProof=delegatesToPeers(data.communication);
  // The examples are judged against the capability declarations this verifier was prepared with.
  validateProductTrial(cases,data,peerProof?{peerCapabilities:verifierPeerCapabilities(content) ?? null}:{});
  const receipt=JSON.parse(factoryRead(path.join(result.runRoot,ref.path),result.runRoot,2*1024*1024));
  if(receipt.evidence_lock!==ref.evidence_lock || receipt.spec_id!==result.state.spec.id || receipt.document_lock!==result.state.spec.document_lock)return null;
  const fresh=verifyTrialResultFreshness(receipt,dir,{root:p.root,stateRoot:p.stateRoot,outcomeSpecPath:s.outcome});
  if(!fresh.ok || !fresh.current?.head || fresh.current.dirty!==false)return null;
  const row=receipt.trials.find(t=>t.id===trial.id && t.status==='passed');
  let demo;try {demo=JSON.parse(row.execution.stdout.trim());}catch{return null;}
  if(peerProof && (verifier.provenance!=='host-template:api-cli-product-v3' || demo.peerVerification!=='protected-local-responder' || demo.livePeerVerified!==false))return null;
  const observed=demo.observed;
  if(!observed || Object.keys(cases).some(k=>{
    const expected=cases[k].find(c=>(c.expected_exit??0)===0 && (c.expected_status??200)===200).expected_json;
    return !(peerProof && JSON.stringify(expected).includes(PEER_TEXT)?matchesExample:isDeepStrictEqual)(observed[k],expected);
  }))return null;
  const application=s.localApplication?.status==='applied' && s.localApplication.to===fresh.current.head;
  if(application && !verifyTrialResultFreshness(receipt,p.target,{root:p.root,stateRoot:p.stateRoot,outcomeSpecPath:s.outcome}).ok)return null;
  const applied=Boolean(application);
  return {...familyGrantInstructions(data),...(peerProof?{peerVerification:'protected-local-responder',livePeerVerified:false}:{}),directory:applied?p.target:dir,commit:fresh.current.head,commands:firstUseExamples(cases,data),observed,
    disposition:applied?'applied-local-project':'verified-worktree',acceptance:result.state.accepted_by==='user'?'accepted':'pending'};
}
