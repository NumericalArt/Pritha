"use client";
import {useEffect,useImperativeHandle,useMemo,useRef,useState,type Ref} from 'react';
import {ArrowLeftRight,X} from 'lucide-react';
import {controlCenterRequest as api,ControlCenterRequestError} from '@/lib/control-center-request';
import {PROVIDER_LABELS,TASK_TRANSPORTS,DIRECT_CHAT_TRANSPORT} from '@/lib/settings/provider-profile';
import type {BranchAnchor,BranchPoint,ContextSelection,RecoveryChoice,RuntimeStatus,SessionReceipt,TaskNeeds,ThreadDetail,TransitionPreview,TransitionRoute} from '@/lib/codex-chat/types';
import type {DraftProviderSelection} from '@/lib/codex-chat/draft-session';
import {NewChatProviderSelector} from './NewChatProviderSelector';
import {ExecutorCompatibility} from './ExecutorCompatibility';
import {BranchFileSelection,SessionRecovery} from './SessionRecovery';
import {dialogueNeeds} from '../../../../../scripts/lib/task-dialogue-needs.mjs';

const json={'Content-Type':'application/json'};
const limits={timeoutMs:45000,maxBodyBytes:512*1024};
const initialContext=(textOnly=false):ContextSelection=>({messages:'visible',commandResults:!textOnly,workspaceObservations:!textOnly});
type Pending={id:string;version:string;acceptLimitations?:string};
type SelectedMessage=BranchAnchor & Pick<BranchPoint,'role'|'preview'>;
export type BranchControl={open:(message:SelectedMessage)=>void};
type Props={detail:ThreadDetail;runtime:RuntimeStatus|null;blocked:boolean;draft:string;attachments:{kind:string;size:number}[];branchControl:Ref<BranchControl>;onReload:()=>Promise<void>;onBranch:(chat:string,copyDraft:boolean)=>void};
const errorText=(error:unknown)=>error instanceof Error?error.message:'Could not check the switch.';
function readPending(key:string):Pending|null {
  try {
    const saved=JSON.parse(sessionStorage.getItem(key) || 'null');
    return saved && /^[a-zA-Z0-9_-]{8,128}$/.test(saved.id) && /^[a-f0-9]{64}$/.test(saved.version)?
      {id:saved.id,version:saved.version,...(saved.acceptLimitations===saved.version?{acceptLimitations:saved.version}:{})}:null;
  } catch{return null;}
}

export function SwitchExecutor({detail,runtime,blocked,draft,attachments,branchControl,onReload,onBranch}:Props) {
  const chat=detail.thread.chatId,revision=detail.conversation?.revision || 1;
  const connector=detail.thread.runtime.connectorId || 'codex';
  const base='/api/task-chat/v2/threads/'+encodeURIComponent(chat)+'/transitions/';
  const storage='pritha.task-chat.switch.'+chat;
  const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[reviewing,setReviewing]=useState(false);
  const [selection,setSelection]=useState<DraftProviderSelection>({connectorId:connector});
  const [catalog,setCatalog]=useState<RuntimeStatus|null>(null),[catalogError,setCatalogError]=useState('');
  const [context,setContext]=useState<ContextSelection>(()=>initialContext(detail.textOnlyHandoff)),[excluded,setExcluded]=useState<string[]>([]);
  const [requirements,setRequirements]=useState<TaskNeeds>({}),[accepted,setAccepted]=useState('');
  const [offset,setOffset]=useState(0),[sourceId,setSourceId]=useState(''),[tick,setTick]=useState(0);
  const [showPacket,setShowPacket]=useState(false);
  const [expired,setExpired]=useState(false);
  const [preview,setPreview]=useState<TransitionPreview|null>(null),[checking,setChecking]=useState(false),[notice,setNotice]=useState('');
  const [canNarrow,setCanNarrow]=useState(false);
  const [conflict,setConflict]=useState('');
  const [pending,setPending]=useState<Pending|null>(null),[canRetry,setCanRetry]=useState(false);
  const [actionLabel,setActionLabel]=useState('Switch executor');
  const [missing,setMissing]=useState<number|null>(null),[recovery,setRecovery]=useState<RecoveryChoice>();
  const [evidence,setEvidence]=useState<{commands:number;lastExitCode:number|null}|null>(null);
  const [branchSetup,setBranchSetup]=useState(false);
  const [message,setMessage]=useState<SelectedMessage>();
  const [branchFiles,setBranchFiles]=useState<string[]>([]);
  const [mode,setMode]=useState<''|'shared'|'clean'|'selected'>('');
  const dialog=useRef<HTMLDialogElement>(null),operation=useRef(''),mutation=useRef(false);
  const lastKey=useRef(''),alive=useRef(true);
  const openedRevision=useRef(revision);
  const reload=useRef(onReload);reload.current=onReload;
  const segments=detail.conversation?.segments || [];
  const previous=segments.filter((row,index)=>row.revision!==revision && !segments.slice(index+1).some(later=>
    later.connectorId===row.connectorId && later.transport===row.transport && later.modelId===row.modelId));
  const saved=branchSetup?undefined:previous.find(row=>row.connectorId===selection.connectorId && row.transport===selection.transport && row.modelId===selection.modelId);
  const currentTransport=runtime?.selected.transport || segments.at(-1)?.transport || TASK_TRANSPORTS[connector];
  const currentModel=detail.thread.runtime.modelId || runtime?.selected.modelId || '';
  const transport=selection.transport || TASK_TRANSPORTS[selection.connectorId];
  const model=saved?.modelId || catalog?.selected.modelId;
  const route= {connectorId:selection.connectorId,transport,modelId:model} as TransitionRoute;
  const same=connector===route.connectorId && currentTransport===transport && currentModel===model;
  const supported=!detail.textOnlyHandoff || route.connectorId==='neuraldeep' || Boolean(saved && route.connectorId==='codex');
  const canReview=Boolean(supported && model && (branchSetup || !same) && transport!==DIRECT_CHAT_TRANSPORT && (saved || catalog?.availability==='ready'));
  const draftInfo=useMemo(()=>({draftHints:open?dialogueNeeds(draft):[],draftBytes:open && draft?new TextEncoder().encode(JSON.stringify([{type:'text',text:draft.trim(),text_elements:[]}])).length:0}),[open,draft]);
  const needs=message?requirements:{...requirements,...draftInfo,images:attachments.filter(row=>row.kind==='image').length,files:attachments.filter(row=>row.kind==='file').length,
    attachmentBytes:attachments.reduce((n,row)=>n+row.size,0)};
  const branch=message && mode?{turnId:message.turnId,messageId:message.messageId,headerItemId:message.headerItemId,mode,files:branchFiles}:undefined;
  const query=JSON.stringify({id:operation.current,revision,route,context,excluded,needs,recovery,branch});
  const key=JSON.stringify([query,offset,sourceId,showPacket,tick]);
  const fresh=!checking && !expired && lastKey.current===key && preview?.revision===revision;
  const view=preview?.context;
  useEffect(()=>setAccepted(''),[query]);

  useEffect(()=>{
    alive.current=true;
    const saved=readPending(storage) || detail.conversation?.pendingRecovery;
    if(saved){setPending(saved);setNotice('A confirmed switch is awaiting verification.');}
    try {
      const last=JSON.parse(sessionStorage.getItem(storage+'.return') || 'null');
      const segment=detail.conversation?.segments?.find(row=>row.revision===last?.missing && row.connectorId==='codex');
      if(!saved && segment && last.revision===revision){
        operation.current=crypto.randomUUID();setSelection({connectorId:'codex',transport:segment.transport,modelId:segment.modelId});
        setReviewing(true);setOpen(true);
      }
    } catch{}
    if(navigator.language.toLowerCase().startsWith('ru'))setActionLabel('Сменить исполнителя');
    return ()=>{alive.current=false;};
  },[storage]);
  useEffect(()=>{
    if(open && !dialog.current?.open)dialog.current?.showModal();
    else if(!open && dialog.current?.open)dialog.current.close();
  },[open]);
  useEffect(()=>{
    setExpired(false);
    if(!open || !preview)return;
    const timer=window.setTimeout(()=>setExpired(true),Math.max(0,preview.expires-Date.now()));
    return ()=>window.clearTimeout(timer);
  },[open,preview]);
  function remember(value:Pending|null) {
    setPending(value);
    try {if(value) sessionStorage.setItem(storage,JSON.stringify(value));else sessionStorage.removeItem(storage);}catch{}
  }
  function begin(point?:SelectedMessage) {
    operation.current=crypto.randomUUID();lastKey.current='';
    openedRevision.current=revision;setConflict('');
    setRequirements({});setAccepted('');resetRecovery();
    if(point){setMessage(point);setBranchSetup(true);}
    setSelection({connectorId:connector,transport:currentTransport,modelId:currentModel});
    setContext(initialContext(detail.textOnlyHandoff));setExcluded([]);setOffset(0);setSourceId('');setPreview(null);
    setReviewing(false);setShowPacket(false);setNotice('');setOpen(true);
  }
  useImperativeHandle(branchControl,()=>({open:begin}));
  function resetRecovery(){
    setMissing(null);setRecovery(undefined);setEvidence(null);setBranchSetup(false);setMode('');setMessage(undefined);setBranchFiles([]);
    try{sessionStorage.removeItem(storage+'.return');}catch{}
  }
  function close(){resetRecovery();setOpen(false);}
  function continueWith(action:'replace'|'branch'|'other'|'stay'){
    if(!missing)return;
    operation.current=crypto.randomUUID();lastKey.current='';setAccepted('');setPreview(null);setNotice('');
    if(action==='stay'){close();return;}
    if(action==='replace'){setRecovery({action,missingRevision:missing});return;}
    setReviewing(false);
    if(action==='branch'){setBranchSetup(true);setMode('');}
    else {resetRecovery();choose({connectorId:connector,transport:currentTransport,modelId:currentModel});}
  }
  useEffect(()=>{
    if(!open || pending || openedRevision.current===revision)return;
    openedRevision.current=revision;operation.current=crypto.randomUUID();lastKey.current='';
    if(!message)resetRecovery();
    setPreview(null);setReviewing(false);setConflict('The active executor changed in another window. Review the destination again.');
  },[open,pending,revision]);
  useEffect(()=>{
    if(!open || reviewing || pending)return;
    const controller=new AbortController();
    const params=new URLSearchParams({connectorId:selection.connectorId,transport,...(selection.modelId?{modelId:selection.modelId}:{})});
    if(selection.connectorId==='codex'){
      if(selection.effortId)params.set('effortId',selection.effortId);
      if(selection.serviceTierId)params.set('serviceTierId',selection.serviceTierId);
    }
    setCatalog(null);setCatalogError('');
    void api<RuntimeStatus>('/api/codex-chat/v1/runtime?'+params,{signal:controller.signal},limits)
      .then(({data})=>{if(!controller.signal.aborted)setCatalog(data);})
      .catch(error=>{if(!controller.signal.aborted)setCatalogError(errorText(error));});
    return ()=>controller.abort();
  },[open,reviewing,pending,selection.connectorId,selection.modelId,selection.effortId,selection.serviceTierId,transport]);
  useEffect(()=>{
    if(!open || !reviewing || pending)return;
    const controller=new AbortController(),params=new URLSearchParams({offset:String(offset)});
    if(sourceId)params.set('source',sourceId);
    if(showPacket)params.set('packet','1');
    setChecking(true);setNotice('');setCanNarrow(false);
    void api<TransitionPreview>(base+'preview?'+params,{method:'POST',headers:json,body:query,signal:controller.signal},limits)
      .then(({data})=>{if(!controller.signal.aborted){lastKey.current=key;setPreview(data);}})
      .catch(error=>{if(!controller.signal.aborted){
        lastKey.current='';setPreview(null);
        const info=error instanceof ControlCenterRequestError?error.details:null;
        const lost=typeof info?.missingRevision==='number'?info.missingRevision:saved?.revision;
        if(error instanceof ControlCenterRequestError && error.code==='codex_recovery_available' && lost){
          setMissing(lost);setNotice('');
          if(typeof info?.commands==='number')setEvidence({commands:info.commands,lastExitCode:typeof info.lastExitCode==='number'?info.lastExitCode:null});
          try{sessionStorage.setItem(storage+'.return',JSON.stringify({revision,missing:lost}));}catch{}
        }else {
          setMissing(recovery?.missingRevision ?? null);setNotice(errorText(error));
          setCanNarrow(error instanceof ControlCenterRequestError && ['handoff_selection_unavailable','handoff_context_too_large','context_transfer_denied'].includes(error.code));
        }
      }})
      .finally(()=>{if(!controller.signal.aborted)setChecking(false);});
    return ()=>controller.abort();
  },[open,reviewing,pending,base,key,query,offset,sourceId,showPacket]);
  function choose(value:DraftProviderSelection) {
    setCatalog(null);setSelection(value);setPreview(null);setNotice('');setAccepted('');
  }
  function toggle(id:string) {
    const toggleId=(ids:string[])=>ids.includes(id)?ids.filter(row=>row!==id):[...ids,id];
    if(context.messages==='visible')setExcluded(toggleId);
    else setContext({...context,messages:toggleId(context.messages)});
  }
  async function complete(receipt:SessionReceipt) {
    if(!alive.current)return;
    remember(null);setCanRetry(false);close();setReviewing(false);
    if(receipt.chatId!==chat){onBranch(receipt.chatId,!receipt.branchPoint);return;}
    await reload.current();
  }
  async function run(work:()=>Promise<void>) {
    if(mutation.current)return;
    mutation.current=true;setBusy(true);setNotice('');
    try{await work();}catch(error){if(alive.current)setNotice(errorText(error));}
    finally{mutation.current=false;if(alive.current)setBusy(false);}
  }
  async function checkStatus(p:Pending) {
    const {data}=await api<{state:string;receipt:SessionReceipt|null}>(base+p.id);
    if(!alive.current)return;
    if(data.state==='committed' && data.receipt)return complete(data.receipt);
    if(data.state==='expired'){remember(null);setPreview(null);setReviewing(false);setNotice('The review expired. Choose the destination again.');return;}
    setCanRetry(true);setNotice(data.state==='reserved'?'The server reserved this switch. Retry the same operation to reconcile its result.':'The switch is still awaiting confirmation. You can retry it with the same ID.');
  }
  async function commit(p:Pending) {
    remember(p);setCanRetry(false);
    try {
      const {data}=await api<SessionReceipt>(base+'commit',{method:'POST',headers:{...json,'Idempotency-Key':p.id},body:JSON.stringify({...p,confirm:true})},limits);
      await complete(data);
    } catch(error) {
      if(!alive.current)return;
      if(error instanceof ControlCenterRequestError && error.httpStatus && error.httpStatus>=400 && error.httpStatus<500 &&
          !/unknown|unconfirmed|pending|binding_busy|conversation_route_busy/.test(error.code)){
        if(recovery || message || detail.conversation?.pendingRecovery){
          const {data}=await api<{recoveryPending?:boolean;receipt:SessionReceipt|null}>(base+p.id);
          if(data.receipt)return complete(data.receipt);
          if(data.recoveryPending){setCanRetry(true);setNotice(errorText(error));return;}
        }
        remember(null);setPreview(null);setCanRetry(false);lastKey.current='';setConflict(errorText(error));
        operation.current=crypto.randomUUID();setTick(n=>n+1);await reload.current();
        setNotice(errorText(error));return;
      }
      await checkStatus(p);
    }
  }
  async function summarize(approval?:string) {
    if(!preview || !fresh)return;
    const {data}=await api<TransitionPreview>(base+'summary',{method:'POST',headers:json,
      body:JSON.stringify({id:preview.id,version:preview.version,approval})},{...limits,timeoutMs:120000});
    if(alive.current){setPreview(data);setTick(n=>n+1);}
  }
  async function inherit() {
    const url='/api/codex-chat/v1/threads/'+encodeURIComponent(chat)+'/context-consent';
    const current=await fetch(url,{cache:'no-store'}).then(r=>r.json());
    if(!current.ok)throw Error('Could not read the thread consent rule.');
    const result=await fetch(url,{method:'POST',headers:json,body:JSON.stringify({level:'thread',mode:'inherit',expectedRevision:current.data.revision})}).then(r=>r.json());
    if(!result.ok)throw Error(result.error?.message || 'Could not change the consent rule.');
    setTick(n=>n+1);
  }
  const routeText=(r:{connectorId:keyof typeof PROVIDER_LABELS;modelId:string;transport:string|null})=>[PROVIDER_LABELS[r.connectorId],r.transport,r.modelId].filter(Boolean).join(' · ');
  const dialogTitle=message?(actionLabel==='Сменить исполнителя'?'Создать ветку':'Create branch'):actionLabel;
  const boundary=preview?.branchPoint || message;
  return <>
    <button className="codex-text-action switch-executor-trigger" type="button" disabled={blocked && !pending} onClick={()=>begin()}
      title={blocked?'Finish the active work and pending requests before switching.':actionLabel}><ArrowLeftRight size={15}/>{actionLabel}{pending?' · Check status':''}</button>
    <dialog ref={dialog} className="executor-dialog" aria-label={dialogTitle} onCancel={event=>{event.preventDefault();if(!busy)close();}}>
      {open && <><header><h2>{dialogTitle}</h2><button type="button" aria-label="Close dialog" disabled={busy} onClick={close}><X size={18}/></button></header>
        {boundary && !pending && <section aria-label="Branch history"><strong>History through this message, inclusive</strong>
          <p>{boundary.role==='user'?'You':'Assistant'} · {boundary.preview}</p>
          <p>Turn-level test receipts come from earlier turns. The workspace uses the current files or commit.</p></section>}
        {pending ? <div><p>Verifying the previously confirmed switch.</p><button disabled={busy} onClick={()=>void run(()=>checkStatus(pending))}>Check switch status</button>
          {canRetry && <button disabled={busy} onClick={()=>void run(()=>commit(pending))}>Retry confirmed switch</button>}</div> :
        missing && !recovery && !branchSetup && reviewing ? <SessionRecovery russian={actionLabel==='Сменить исполнителя'} executor={PROVIDER_LABELS[connector]} evidence={evidence} onSelect={continueWith}/> :
        !reviewing ? <>
          <p>Current executor · {routeText({connectorId:connector,transport:currentTransport,modelId:currentModel})}</p>
          {detail.textOnlyHandoff && <p>This read-only thread shares selected messages. NeuralDeep runs without project files or tools. You can return to the original Codex session.</p>}
          <NewChatProviderSelector purpose="switch" allowedProviders={detail.textOnlyHandoff?['codex','neuraldeep']:undefined} value={selection} runtime={catalog} disabled={busy} onChange={choose}/>
          {branchSetup && <label>Branch workspace <select value={mode} onChange={e=>{setMode(e.target.value as typeof mode);setBranchFiles([]);}}>
            <option value="">Choose a workspace</option><option value="shared">Share current folder</option><option value="clean">Clean copy at current commit</option>
            <option value="selected">Copy selected changes</option></select></label>}
          {!branchSetup && previous.length>0 && <div className="executor-saved"><strong>Previous sessions</strong>{previous.map(r=><button type="button" key={r.revision}
            onClick={()=>choose({connectorId:r.connectorId,modelId:r.modelId,transport:r.transport})}>Resume {routeText(r)}</button>)}</div>}
          {catalogError && <p role="status">{catalogError}</p>}
          {message && blocked && <p role="status">Finish the active work and pending requests before reviewing the branch.</p>}
          {catalog?.availability && catalog.availability!=='ready' && <p role="status">{catalog.providers.find(row=>row.warning)?.warning || 'This destination is unavailable.'}</p>}
          <footer><button onClick={close}>Cancel</button><button className="codex-button" disabled={!canReview || blocked || branchSetup && !mode} onClick={()=>{
            if(branchSetup && missing && mode)setRecovery({action:'branch',missingRevision:missing,mode,files:[]});setReviewing(true);
          }}>Review context</button></footer>
        </> : <>
          {view && preview && <>
            {recovery?.action==='replace' && <p>A new Codex session will open on this thread. Review the saved messages and verified results below. Native-only context from the unavailable session cannot be recovered.</p>}
            {branch && preview.branch && <BranchFileSelection files={branch.files} review={preview.branch} onChange={setBranchFiles}/>}
            {recovery?.action==='branch' && preview.branch && <BranchFileSelection files={recovery.files} review={preview.branch} latest onChange={files=>setRecovery({...recovery,files})}/>}
            <dl className="executor-details"><dt>From</dt><dd>{routeText(preview.current)}</dd><dt>To</dt><dd>{routeText(preview.destination)} · {preview.resumes?'Resume saved session':'New session'}</dd>
              <dt>Workspace</dt><dd>{preview.workspace.textOnly?'Text-only handoff · selected dialogue':<>{preview.workspace.branch || 'Task worktree'} · {preview.workspace.changedFiles} changed {preview.workspace.changedFiles===1?'file':'files'}</>}</dd>
              <dt>Permissions</dt><dd>{preview.permissions}</dd><dt>Billing</dt><dd>{preview.billing}</dd></dl>
            <ExecutorCompatibility fit={preview.fit} needs={needs} disabled={busy} fresh={fresh} accepted={fresh && accepted===preview.version}
              onChange={next=>{setRequirements({required:next.required,minCalls:next.minCalls,minOutput:next.minOutput});setAccepted('');}}
              onAccept={checked=>setAccepted(checked && fresh?preview.version:'')}/>
            <fieldset disabled={busy}><legend>Context to transfer</legend>
              <p>{view.selected} of {view.total} messages · {view.bytes.toLocaleString()} {view.direct?'packet bytes':'source bytes'}</p>
              <p>Attach any files you want to share to your next message.</p>
              <div className="executor-actions"><button onClick={()=>{setContext({...context,messages:'visible'});setExcluded([]);}}>Select all messages</button>
                <button onClick={()=>{setContext({...context,messages:[]});setExcluded([]);}}>Clear messages</button></div>
              <ul>{view.choices.map(row=><li key={row.id}><label><input type="checkbox" checked={context.messages==='visible'?!excluded.includes(row.id):context.messages.includes(row.id)}
                onChange={()=>toggle(row.id)}/><span><strong>{row.role==='user'?'You':'Assistant'}</strong> {row.preview}</span></label>
                <button aria-label={'Read message '+row.id} onClick={()=>setSourceId(row.id)}>Read</button></li>)}</ul>
              {view.source!==null && <div className="executor-source"><p>{view.source}</p>
                {view.sourceTruncated && <p>Partial preview. Read the full message in the thread history.</p>}
                <button onClick={()=>setSourceId('')}>Close message</button></div>}
              <div className="executor-actions">{offset>0 && <button onClick={()=>setOffset(Math.max(0,offset-40))}>Previous messages</button>}
                {view.more && <button onClick={()=>setOffset(offset+40)}>More messages</button>}</div>
              {!detail.textOnlyHandoff && <><label><input type="checkbox" checked={context.commandResults} onChange={e=>setContext({...context,commandResults:e.target.checked})}/> Verified command results ({view.commands})</label>
              <label><input type="checkbox" checked={Boolean(context.workspaceObservations)} onChange={e=>setContext({...context,workspaceObservations:e.target.checked})}/> Workspace observations ({view.observations})</label></>}
              {view.evidence.length>0 && <details><summary>Recorded evidence · first {view.evidence.length}</summary>{view.evidence.map((fact,i)=><p key={i}>{fact.kind.replaceAll('_',' ')} · {fact.preview}</p>)}</details>}
            </fieldset>
            {!view.direct && <section aria-label="Summary recipient"><h3>Context Handoff summary</h3>
              <p>{view.policy?.model ? [view.policy.connector,view.policy.model].join(' · ') : 'No summary model assigned'}</p>
              {view.policy && <p>Consent · {view.policy.mode} · {view.policy.source} rule. Budget · {view.policy.maxInputBytes || 0} input bytes · {view.policy.maxOutputTokens || 0} output tokens.</p>}
              {view.policy?.source==='thread' && <button disabled={busy} onClick={()=>void run(inherit)}>Inherit project rule</button>}
              {view.problem && <p role="status">{view.problem}</p>}
              {view.summary?.body && <ul>{Object.values(view.summary.body).flat().map((entry,i)=><li key={i}>{entry.quote}</li>)}</ul>}
              {view.summary?.usage && <p>{view.summary.usage.inputTokens} input tokens · {view.summary.usage.outputTokens} output tokens</p>}
              {view.summary?.error && <p role="status">{view.summary.error}</p>}
              {!view.problem && view.summary?.state!=='ready' && <button disabled={!fresh || busy || preview.fit.status==='blocked' || view.summary?.state==='sending' || view.summary?.state==='failed'}
                onClick={()=>void run(()=>summarize(view.summary?.reviewId || undefined))}>{view.summary?.state==='awaiting'?'Approve selected dialogue for '+view.policy?.model:'Prepare summary'}</button>}
            </section>}
            {(view.direct || view.summary?.state==='ready') && <div><button disabled={busy} onClick={()=>setShowPacket(!showPacket)}>{showPacket?'Hide outgoing context':'View outgoing context'}</button>
              {showPacket && view.outgoing && fresh && <pre className="executor-source" aria-label="Outgoing context">{JSON.stringify(view.outgoing,null,2)}</pre>}</div>}
          </>}
          {checking && <span role="status">Checking the handoff…</span>}
          {expired && <span role="status">The preview expired. Refresh it before confirming.</span>}
          {!preview && canNarrow && notice && !checking && <button onClick={()=>{setContext({messages:[],commandResults:false,workspaceObservations:false});setExcluded([]);setOffset(0);setSourceId('');}}>Review without previous context</button>}
          <footer><button disabled={busy} onClick={close}>Cancel</button><button disabled={busy} onClick={()=>{setPreview(null);setReviewing(false);if(!branchSetup)resetRecovery();}}>Change destination</button>
            {(!fresh && !checking || notice) && <button disabled={busy} onClick={()=>{lastKey.current='';setTick(n=>n+1);}}>Refresh preview</button>}
            <button className="codex-button" disabled={busy || blocked || !fresh || !preview || !view || preview.fit.status==='blocked' ||
                preview.fit.status==='review' && accepted!==preview.version || !view.direct && view.summary?.state!=='ready'}
              onClick={()=>preview && void run(()=>commit({id:preview.id,version:preview.version,...(preview.fit.status==='review'?{acceptLimitations:accepted}:{})}))}>{branchSetup?'Create reviewed branch':'Confirm switch'}</button></footer>
        </>}
        {conflict && <p role="alert">{conflict}</p>}
        {notice && notice!==conflict && <p role="status">{notice}</p>}
      </>}
    </dialog>
  </>;
}
