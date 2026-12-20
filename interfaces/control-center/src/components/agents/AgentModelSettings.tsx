"use client";
import {useState,type FormEvent,type SyntheticEvent} from "react";

type Change={provider:string;model:string};
type View={provider:string;model:string;canChangeModel:boolean;available:boolean;phase:string;contract:string;pending:Change|{port:number}|null};
export function AgentModelSettings({id,provider,model}:{id:string;provider:string;model:string}) {
  const [view,setView]=useState<View|null>(null),[selection,setSelection]=useState<Change>({provider,model});
  const [credential,setCredential]=useState(""),[message,setMessage]=useState(""),[busy,setBusy]=useState(false);
  const url="/api/agents/"+encodeURIComponent(id)+"/configuration";
  async function load(){
    const response=await fetch(url,{cache:"no-store"});
    if(!response.ok){setView(null);setMessage("Verified factory revision unavailable for this project.");return;}
    const value=await response.json() as View;setView(value);
    setSelection(value.pending && "model" in value.pending ? value.pending : {provider:value.provider,model:value.model});
  }
  function toggle(event:SyntheticEvent<HTMLDetailsElement>){
    if(event.currentTarget.open)void load().catch(()=>setMessage("Could not read the applied contract."));
    else setCredential("");
  }
  async function submit(event:FormEvent,withdraw=false){
    event.preventDefault();if(!view || busy)return;
    setBusy(true);setMessage("Factory verification in progress.");
    try {
      const response=await fetch(url,{method:"POST",headers:{"content-type":"application/json",authorization:"Operator "+credential},
        body:JSON.stringify({action:withdraw?"withdraw":view.pending?"resume":"apply",change:selection,contract:view.contract})});
      const result=await response.json();setMessage(result.error || (result.withdrawn?"Restored the applied configuration.":result.applied?"Verified revision applied. Start the agent to connect its new model.":result.reason==="service_record_present"?"Stop the running agent, then resume to install the verified revision.":result.reason || result.phase));
      if(result.applied || result.withdrawn)window.dispatchEvent(new Event("pritha:status-refresh"));
      await load();
    }catch{setMessage("Connection interrupted. Reopen to check the saved revision.");}
    finally{setBusy(false);setCredential("");}
  }
  return <details onToggle={toggle} className="agent-model-settings"><summary>Change model</summary>
    {view?.canChangeModel && (view.available || (view.pending && "model" in view.pending))?<form onSubmit={submit}>
      <label>Provider<select disabled={!!view.pending || busy} value={selection.provider} onChange={e=>setSelection({...selection,provider:e.target.value})}>
        {["openai","claude","neuraldeep","openrouter","local"].map(v=><option key={v}>{v}</option>)}</select></label>
      <label>Model ID<input required maxLength={192} disabled={!!view.pending || busy} value={selection.model} onChange={e=>setSelection({...selection,model:e.target.value})}/></label>
      <label>Owner session<input required type="password" autoComplete="off" value={credential} onChange={e=>setCredential(e.target.value)}/></label>
      <small>Get a local owner session with <code>node scripts/pritha.mjs communication operator-session</code>.</small>
      <button disabled={busy || (!view.pending && selection.provider===view.provider && selection.model===view.model)}>{view.pending?"Resume verification":"Verify and apply model"}</button>
      {view.pending?<button disabled={busy || !credential} type="button" onClick={event=>void submit(event,true)}>Discard pending revision</button>:null}
    </form>:view?<small>{view.pending && "port" in view.pending ? "A port revision is in progress in the factory." : !view.canChangeModel ? "Model changes require a Pritha-managed connection." : view.phase}</small>:null}
    <span role="status">{message}</span>
  </details>;
}
