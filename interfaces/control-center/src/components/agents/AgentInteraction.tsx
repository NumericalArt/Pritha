"use client";

import {useEffect,useState} from 'react';
import type {ControlCenterOperatorActionPlan} from '@/lib/control-center/types';

type Plan={examples:Record<string,unknown>[];running:boolean;verified:boolean};
const messages:Record<string,string>={
  agent_verification_required:'The agent is still being verified. Pritha will make this form available when the checks pass.',
  agent_verification_changed:'The project changed after verification. Open its Task Chat to check the current version.',
  agent_runtime_unavailable:'The agent is stopped or unavailable. Start it and send the request again.',
  agent_runtime_unverified:'The running process does not match this agent. Pritha did not send your input to it.',
  agent_request_timeout:'The agent did not finish within the request time. The request will not repeat automatically.',
  agent_input_invalid:'Check the input fields and keep the request below 16 KB.',
  peer_unavailable:'The specialist is unavailable. Check the caller’s grant and the specialist’s status before trying again.',
  peer_authorization_denied:'Review the caller’s capability grant before trying again.',
  peer_busy:'The specialist is busy. You can try again when it has capacity.',
};
export function AgentInteraction({agentId}:{agentId:string}){
  const [plan,setPlan]=useState<Plan|null>(null),[startPlan,setStartPlan]=useState<ControlCenterOperatorActionPlan|null>(null);
  const [input,setInput]=useState<Record<string,unknown>>({}),[json,setJson]=useState('{}'),[busy,setBusy]=useState(false),[status,setStatus]=useState(''),[output,setOutput]=useState<unknown>(undefined);
  useEffect(()=>{
    const controller=new AbortController();
    void fetch('/api/agents/'+encodeURIComponent(agentId)+'/interact',{signal:controller.signal}).then(async response=>{
      if(!response.ok)return;const next:Plan=await response.json();setPlan(next);setInput(next.examples[0]);setJson(JSON.stringify(next.examples[0],null,2));
      if(!next.running){const response=await fetch('/api/agents/'+encodeURIComponent(agentId)+'/actions/start/plan',{signal:controller.signal});if(response.ok)setStartPlan(await response.json());}
    }).catch(()=>{});
    return()=>controller.abort();
  },[agentId]);
  if(!plan)return null;
  const simple=Object.values(plan.examples[0]).every(v=>typeof v==='string');
  async function send(){
    if(!plan || busy)return;setBusy(true);setOutput(undefined);setStatus(plan.running?'The agent is working…':'Starting the agent…');
    try{
      const body=simple?input:JSON.parse(json);
      if(!plan.running){
        if(!startPlan?.actionEnabled)throw Error('agent_runtime_unavailable');
        const started=await fetch('/api/agents/'+encodeURIComponent(agentId)+'/actions/start',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({confirmation:startPlan.confirmation?.requiredPhrase || ''})});
        const result=await started.json();if(!started.ok || !result.ok || result.status!=='running')throw Error('agent_runtime_unavailable');
        setPlan({...plan,running:true});setStatus('The agent is working…');
      }
      const response=await fetch('/api/agents/'+encodeURIComponent(agentId)+'/interact',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
      const result=await response.json();if(!response.ok)throw Error(result.error);
      setOutput(result.output);
      const error=result.output && typeof result.output==='object'?result.output.error:undefined;
      setStatus(result.ok?'Response received.':messages[error] || 'The agent could not complete this request. Its response is shown below.');
    }catch(error){
      const code=error instanceof Error?error.message:'';
      setStatus(messages[code] || 'The request could not complete. Check the input and the agent status.');
      if(code==='agent_runtime_unavailable'){
        setPlan({...plan,running:false});setStartPlan(null);
        try{const response=await fetch('/api/agents/'+encodeURIComponent(agentId)+'/actions/start/plan');if(response.ok)setStartPlan(await response.json());}catch{/* Keep the input and diagnosis if the service itself is unavailable. */}
      }
    }
    finally{setBusy(false);}
  }
  return <section className="agent-status-note agent-interaction" aria-label="Try this agent" id="try-agent">
    <h2>Try this agent</h2>
    <p>Send an input to the agent’s verified local endpoint.</p>
    {!plan.verified?<p>{messages.agent_verification_required}</p>:null}
    <form onSubmit={event=>{event.preventDefault();void send();}}>
      {simple?Object.keys(input).map(key=><label key={key}>{key}<textarea aria-label={key} value={String(input[key]??'')} onChange={event=>setInput({...input,[key]:event.target.value})} rows={3} maxLength={16000} disabled={busy}/></label>):<label>Input JSON<textarea aria-label="Input JSON" value={json} onChange={event=>setJson(event.target.value)} rows={6} maxLength={16000} disabled={busy}/></label>}
      <button className="agent-status-primary-link" type="submit" disabled={busy || !plan.verified || !plan.running && !startPlan?.actionEnabled}>{busy?'Working…':plan.running?'Send':'Start agent and send'}</button>
    </form>
    {!plan.running?<p>This starts the local agent and sends the input above.</p>:null}
    <p role="status" aria-live="polite">{status}</p>
    {output!==undefined?<pre aria-label="Agent response">{typeof output==='string'?output:JSON.stringify(output,null,2)}</pre>:null}
  </section>;
}
