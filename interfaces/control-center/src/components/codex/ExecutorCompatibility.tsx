"use client";
import type {TaskFit,TaskNeeds} from '@/lib/codex-chat/types';

type Props={
  fit:TaskFit;needs:TaskNeeds;disabled:boolean;fresh:boolean;accepted:boolean;
  onChange:(needs:TaskNeeds)=>void;onAccept:(checked:boolean)=>void;
};

export function ExecutorCompatibility({fit,needs,disabled,fresh,accepted,onChange,onAccept}:Props){
  const required=needs.required || [];
  const pinned=(id:string)=>id==='image' && Boolean(needs.images) || id==='file' && Boolean(needs.files) || id==='chain' && (needs.minCalls || 0)>1;
  return <section className="executor-fit" aria-label="Task compatibility">
    <h3>Task compatibility</h3>
    <strong role="status">{fit.status==='ready'?'The checked requirements fit':fit.status==='blocked'?'This destination cannot take the next step':'Review destination limitations'}</strong>
    <dl className="executor-details">
      <dt>Input budget</dt><dd>{fit.availableBytes.toLocaleString()} conservative bytes available for the handoff · {fit.window?fit.window.toLocaleString()+'-token window':'window unverified'}{fit.remainingBytes!=null?' · '+fit.remainingBytes.toLocaleString()+' bytes after the packet':''}</dd>
      <dt>Output per response</dt><dd>{fit.maxOutput==null?'Limit unverified':fit.maxOutput.toLocaleString()+' tokens'}{fit.observedOutput>0?' · previous peak '+fit.observedOutput.toLocaleString()+' tokens':''}</dd>
      <dt>Tool calls per turn</dt><dd>{fit.maxCalls==null?'Limit unverified':fit.maxCalls+' allowed'} · {fit.observedCalls} observed at most · {fit.recipientCalls} completed together on this destination</dd>
    </dl>
    {fit.issues.length>0 && <ul>{fit.issues.map(issue=><li key={issue.text}><span>{issue.severity==='blocked'?'Blocked':'Review'}</span>{issue.text}</li>)}</ul>}
    <details><summary>Requirements for the next step</summary>
      <fieldset disabled={disabled}><legend>Required capabilities</legend>
        {fit.checks.map(check=><label key={check.id}><input type="checkbox" checked={required.includes(check.id) || pinned(check.id)}
          disabled={pinned(check.id)}
          onChange={event=>onChange({...needs,required:event.target.checked?[...required,check.id]:required.filter(id=>id!==check.id)})}/>
          <span>{check.label} · {check.state}{check.usedByRecipient?' · completed on this destination':check.observed?' · seen in this thread':''}{check.inDraft?' · in the draft':''}</span></label>)}
        <label>Minimum tool calls in one turn <input type="number" min="0" max="10000" value={needs.minCalls || ''}
          onChange={event=>onChange({...needs,minCalls:Math.min(10000,Math.max(0,Math.floor(Number(event.target.value)||0)))})}/></label>
        <label>Minimum output tokens <input type="number" min="0" max="10000000" value={needs.minOutput || ''}
          onChange={event=>onChange({...needs,minOutput:Math.min(10000000,Math.max(0,Math.floor(Number(event.target.value)||0)))})}/></label>
      </fieldset>
    </details>
    {fit.status==='review' && <label><input type="checkbox" disabled={disabled || !fresh} checked={accepted} onChange={e=>onAccept(e.target.checked)}/> I accept these limitations for this switch</label>}
  </section>;
}
