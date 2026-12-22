"use client";

import {useEffect,useState} from 'react';
import type {HandoffSummaryView} from '../../../../../scripts/lib/task-conversations.mjs';

const deliveryLabels:Record<string,string>={delivered:'Context delivered',rejected:'The selected route rejected the handoff. You can return to the original session.'};
const sections={requirements:'Requirements',decisions:'Decisions',openQuestions:'Open questions'} as const;
const states:Record<string,string>={pending:'Preparing summary',awaiting:'Waiting for your approval',approved:'Approved for the next send',
  sending:'Summary request dispatched',ready:'Saved summary',failed:'Summary unavailable'};

export function ThreadHandoffSummary({chatId}:{chatId:string}) {
  const url='/api/codex-chat/v1/threads/'+encodeURIComponent(chatId)+'/handoff-summary';
  const [offset,setOffset]=useState(0),[refresh,setRefresh]=useState(0),[view,setView]=useState<HandoffSummaryView|null>(null);
  const [marked,setMarked]=useState<string[]>([]),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const [source,setSource]=useState(''),[original,setOriginal]=useState('');
  useEffect(()=>{
    const controller=new AbortController();
    void fetch(url+'?offset='+offset,{signal:controller.signal,cache:'no-store'}).then(async response=>{
      const result=await response.json();
      if (!response.ok) throw Error(result.error?.message || 'Could not load the handoff.');
      if (result.data!==null && (!Array.isArray(result.data?.choices) || !Number.isSafeInteger(result.data.revision))) throw Error('Could not read the handoff.');
      if (!controller.signal.aborted) setView(result.data);
    }).catch(error=>{if(!controller.signal.aborted)setNotice(error.message);});
    return ()=>controller.abort();
  },[url,offset,refresh]);
  useEffect(()=>{
    setOriginal('');
    if (!source) return;
    const controller=new AbortController();
    void fetch(url+'?source='+encodeURIComponent(source),{signal:controller.signal,cache:'no-store'}).then(async response=>{
      const result=await response.json();
      if (!response.ok) throw Error(result.error?.message || 'Could not load the source.');
      if (!controller.signal.aborted) setOriginal(result.data.text+(result.data.truncated?' …':''));
    }).catch(error=>{if(!controller.signal.aborted)setNotice(error.message);});
    return ()=>controller.abort();
  },[source,url]);
  async function save(change:Record<string,unknown>) {
    if (!view) return;
    setBusy(true);setNotice('');
    try {
      const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({revision:view.revision,version:view.version,...change})});
      const result=await response.json();
      if(!response.ok) throw Error(result.error?.message || 'Could not update the handoff.');
      setView(result.data);setOffset(0);setMarked([]);setSource('');
      setNotice('Saved. Send your draft to continue.');
    } catch(error) {setNotice(error instanceof Error ? error.message : 'Could not update the handoff.');}
    finally {setBusy(false);}
  }
  if (!view) return notice ? <p role="status">{notice}</p> : null;
  const job=view.summary;
  return <section aria-label="Context Handoff summary">
    <h4>Handoff for this route</h4>
    {job && <><p>{states[job.state]} · {job.model} · {job.inputCount} earlier messages · {job.inputBytes} input bytes</p>
      {job.usage && <p>Summary usage · {job.usage.inputTokens} input tokens · {job.usage.outputTokens} output tokens</p>}
      {job.error && <p role="status">Request ended with {job.error}. Choose messages to continue.</p>}
      {job.body && (Object.keys(sections) as (keyof typeof sections)[]).map(section=>job.body![section].length>0 &&
        <div key={section}><strong>{sections[section]}</strong><ul>{job.body![section].map((item,index)=>
          <li key={index}>{item.quote} <button type="button" onClick={()=>setSource(item.messageId)}>View source</button></li>)}</ul></div>)}
      {!view.delivery && job.state==='awaiting' && <button type="button" disabled={busy}
        onClick={()=>void save({action:'approve',job:job.id,reviewId:job.reviewId,confirm:true})}>Approve selected dialogue for {job.model}</button>}
    </>}
    {view.delivery ? <p>{deliveryLabels[view.delivery] || 'Delivery awaiting confirmation'}</p> :
      <details><summary>Choose source messages</summary>
        <p>Mark messages, then choose which ones to share. The most recent selected messages go directly to the receiving session.</p>
        <ul>{view.choices.map(row=><li key={row.id}><label><input type="checkbox" checked={marked.includes(row.id)}
          onChange={event=>setMarked(event.currentTarget.checked?[...marked,row.id]:marked.filter(id=>id!==row.id))}/>
          {row.role} · {row.preview} · {row.included?(job?.recentIds.includes(row.id)?'verbatim':'included'):'excluded'}</label>{' '}
          <button type="button" onClick={()=>setSource(row.id)}>Read message</button></li>)}</ul>
        {offset>0 && <button type="button" onClick={()=>setOffset(offset-40)}>Previous messages</button>}
        {view.more && <button type="button" onClick={()=>setOffset(offset+40)}>More messages</button>}
        <p>{marked.length} marked</p>
        <button type="button" disabled={busy||!marked.length} onClick={()=>void save({action:'select',messages:marked})}>Keep only marked</button>
        <button type="button" disabled={busy||!marked.length} onClick={()=>void save({action:'exclude',messages:marked})}>Exclude marked</button>
      </details>}
    {source && <div><strong>Original message</strong><p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{original}</p>
      <button type="button" onClick={()=>setSource('')}>Close source</button></div>}
    <button type="button" disabled={busy} onClick={()=>setRefresh(n=>n+1)}>Refresh handoff</button>
    {notice && <p role="status">{notice}</p>}
  </section>;
}
