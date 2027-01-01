"use client";

import {ThreadHandoffSummary} from './ThreadHandoffSummary';
import {useCallback,useEffect,useId,useState} from 'react';
import {DIRECT_AGENT_TRANSPORT,DIRECT_CHAT_TRANSPORT,supportsDirectChat,supportsVoiceQuestionSandbox,voiceTaskTransports,PROVIDER_CONNECTOR_IDS,PROVIDER_LABELS,TASK_TRANSPORTS,type ProviderConnectorId,type TaskRoute} from '@/lib/settings/provider-profile';
import type {AssignmentPatch,AssignmentView,ConsentLevel,ConsentMode,ConsentPatch} from '../../../../../scripts/lib/task-assignments.mjs';
import {TEXT_FUNCTIONS,TEXT_TRANSPORTS,TEXT_TRANSPORT_LABELS,type TextFunction,type TextProvider,type TextTransport} from '../../../../../scripts/lib/assistant-text-routes.mjs';
import {connections} from '@/lib/assistant-guide';

const settingsUrl='/api/task-runtime/assignments';
const labels:Record<ConsentMode|'inherit',string>={inherit:'Inherit',ask:'Ask every time',remember:'Remember first approval for this project',automatic:'Allow this exact destination automatically',deny:'Block transfer'};
const transports:Record<string,string>={'codex-app':'Codex App','deepseek-harness':'DeepSeek Harness','codex-app-server':'Codex App Server','codex-cli':'Codex CLI','claude-code':'Claude Code','antigravity-cli':'Antigravity CLI (ACP)','chat-completions':'Chat Completions API'};
type View=AssignmentView & {profileDefault?:TaskRoute};
type Change=Omit<AssignmentPatch,'expectedRevision'>|Omit<ConsentPatch,'expectedRevision'>;

function useAssignments(url:string) {
  const [view,setView]=useState<View|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[conflict,setConflict]=useState(false);
  const load=useCallback(async(signal?:AbortSignal)=>{
    try {
      const response=await fetch(url,{cache:'no-store',signal}),value=await response.json();
      if (!response.ok || !value.ok) throw Error();
      if (!signal?.aborted) {setView(value.data);setConflict(false);}
    } catch { if (!signal?.aborted) setNotice('Could not load the current assignments.'); }
  },[url]);
  useEffect(()=>{const controller=new AbortController();void load(controller.signal);return ()=>controller.abort();},[load]);
  async function save(change:Change) {
    if (!view || busy || conflict) return false;
    setBusy(true);setNotice('');
    try {
      const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...change,expectedRevision:view.revision})});
      const value=await response.json();
      if (!response.ok || !value.ok) {
        setConflict(response.status===409);
        setNotice(response.status===409?'Settings changed in another window. Your draft is here. Review current settings before saving again.':value.message || 'The change could not be saved.');
        return false;
      }
      setView(current=>({...current,...value.data}));setNotice('Saved.');
      window.dispatchEvent(new Event('pritha-function-assignment-changed'));
      if ('function' in change && change.function==='task.chat') window.dispatchEvent(new Event('pritha-task-provider-settings-changed'));
      return true;
    } catch {setNotice('Saving could not be confirmed. Reload to check the saved rule.');setConflict(true);return false;}
    finally {setBusy(false);}
  }
  return {view,save,disabled:busy||conflict,notice,reload:<button className="outline-button" type="button" disabled={busy} onClick={()=>{void load();setNotice('Review the saved values before applying your draft.');}}>Review current settings</button>};
}
type FormState=ReturnType<typeof useAssignments>;
const scopeName:Record<ConsentLevel,string>={global:'Instance',project:'Project',thread:'Thread'};

function ConsentRule({state,level}:{state:FormState;level:ConsentLevel}) {
  const {view}=state, [draft,setDraft]=useState<ConsentMode|'inherit'|null>(null);
  if (!view) return null;
  const saved=view.rules[level],selected=draft??saved;
  const enabled=level==='global' || (level==='thread'?view.threadVerified:view.projectVerified);
  return <div className="settings-rowline">
    <label>{scopeName[level]} rule <select aria-label={scopeName[level]+' summary consent'} value={selected} disabled={!enabled||state.disabled}
      onChange={event=>setDraft(event.currentTarget.value as ConsentMode|'inherit')}>
      {Object.entries(labels).filter(([mode])=>level!=='global'||mode!=='inherit').map(([mode,label])=><option key={mode} value={mode} disabled={mode==='automatic'&&!view.summary}>{label}</option>)}
    </select></label>
    <button className="outline-button" type="button" disabled={!enabled||state.disabled||(selected===saved && !(selected==='automatic' && !view.destinationApproved))}
      onClick={async()=>{if(await state.save({level,mode:selected}))setDraft(null);}}>Save {level} rule</button>
    {draft!==null && saved!==draft && <small>Saved rule · {labels[saved]}</small>}
  </div>;
}
function PolicyStatus({view}:{view:View}) {
  if (!view.projectVerified) return <p role="status">The original project could not be verified. Sharing is unavailable.</p>;
  const target=view.summary;
  return <div><p>Effective consent · {labels[view.effective.mode]} ({scopeName[view.effective.source].toLowerCase()} rule, version {view.effective.version})</p>
    {target?<small>{PROVIDER_LABELS[target.connectorId]} · {transports[target.transport]} · {target.modelId} · {target.maxInputBytes} input bytes · {target.maxOutputTokens} output tokens
      {view.effective.mode==='automatic' && !view.destinationApproved?' · Review the changed destination before sharing.':''}
      {view.remembered?' · Project approval recorded.':''}</small>:<small>Shorten the dialogue manually or <a href="/settings#providers">choose a Context Handoff model in Settings</a>.</small>}</div>;
}
function Notes({state}:{state:FormState}) {
  return <div className="settings-action-row">{state.notice && <span role="status">{state.notice}</span>}{state.reload}</div>;
}

function ThreadRules({chatId}:{chatId:string}) {
  const state=useAssignments('/api/codex-chat/v1/threads/'+encodeURIComponent(chatId)+'/context-consent');
  return <div>{state.view && <><PolicyStatus view={state.view}/><ConsentRule state={state} level="thread"/></>}<Notes state={state}/><ThreadHandoffSummary chatId={chatId}/></div>;
}
export function ThreadSummaryConsent({chatId}:{chatId:string}) {
  const [open,setOpen]=useState(false);
  return <details onToggle={event=>setOpen(event.currentTarget.open)}><summary>Summary consent</summary>{open && <ThreadRules key={chatId} chatId={chatId}/>}</details>;
}

function TaskRouteForm({state}:{state:FormState}) {
  const view=state.view!, list=useId();
  const [choice,setChoice]=useState<ProviderConnectorId|'profile'|null>(null),[model,setModel]=useState<string|null>(null);
  const [models,setModels]=useState<string[]>([]),[suggested,setSuggested]=useState('');
  const provider=choice??view.taskChat?.connectorId??'profile';
  const [pickedTransport,setTransport]=useState<string|null>(null);
  const transport=pickedTransport ?? (provider===view.taskChat?.connectorId?view.taskChat.transport:provider!=='profile'?TASK_TRANSPORTS[provider]:'');
  useEffect(()=>{
    const controller=new AbortController();setModels([]);setSuggested('');
    if(provider!=='profile') void fetch('/api/codex-chat/v1/runtime?'+new URLSearchParams({connectorId:provider,...(supportsDirectChat(provider)?{transport}:{})}),{cache:'no-store',signal:controller.signal})
      .then(r=>r.json()).then(({data})=>{if(!controller.signal.aborted && data?.connectorId===provider){setModels(data.models.map((row:{id:string})=>row.id));setSuggested(data.selected.modelId??'');}}).catch(()=>{});
    return ()=>controller.abort();
  },[provider,transport]);
  const selected=model??(provider===view.taskChat?.connectorId?view.taskChat.modelId:suggested);
  return <fieldset disabled={state.disabled}><legend>Default route for new Task Chats</legend>
    <label>Connection <select value={provider} aria-label="Task Chat default connection" onChange={e=>{setChoice(e.currentTarget.value as typeof provider);setModel(null);setTransport(null);}}>
      <option value="profile">Follow provider profile</option>{PROVIDER_CONNECTOR_IDS.map(id=><option key={id} value={id}>{PROVIDER_LABELS[id]}</option>)}</select></label>
    {provider==='profile'?<p>{view.profileDefault ? PROVIDER_LABELS[view.profileDefault.connectorId]+' · '+view.profileDefault.modelId : 'Uses the active provider preset.'}</p>:<>
      {supportsDirectChat(provider)?<label>Transport <select aria-label="Task Chat default transport" value={transport} onChange={event=>setTransport(event.currentTarget.value)}>
        <option value={DIRECT_AGENT_TRANSPORT}>Lightweight agent · Files and commands</option><option value={DIRECT_CHAT_TRANSPORT}>Lightweight chat · Text only</option><option value={TASK_TRANSPORTS[provider]}>Codex CLI · Agent tools</option>
      </select></label>:<p>Transport · {transports[TASK_TRANSPORTS[provider]]}</p>}
      <label>Model <input aria-label="Task Chat default model" list={list} value={selected} maxLength={192} onChange={e=>setModel(e.currentTarget.value)}/></label>
      <datalist id={list}>{models.map(id=><option key={id} value={id}/>)}</datalist></>}
    <button type="button" className="outline-button" disabled={provider==='profile'?!view.taskChat:!selected || (provider===view.taskChat?.connectorId && selected===view.taskChat.modelId && transport===view.taskChat.transport)}
      onClick={async()=>{const route=provider==='profile'?null:{connectorId:provider,transport,modelId:selected};
        if(await state.save({function:'task.chat',route})){setChoice(null);setModel(null);setTransport(null);}}}>Save Task Chat default</button>
  </fieldset>;
}

function SummaryRouteForm({state}:{state:FormState}) {
  const saved=state.view!.summary;
  const [connection,setConnection]=useState<string|null>(null),[model,setModel]=useState<string|null>(null);
  const [input,setInput]=useState<string|null>(null),[output,setOutput]=useState<string|null>(null);
  const [models,setModels]=useState<string[]>([]),[catalogMessage,setCatalogMessage]=useState('');
  const provider=connection??saved?.connectorId??'',selected=model??saved?.modelId??'';
  const bytes=input??String(saved?.maxInputBytes??8192), tokens=output??String(saved?.maxOutputTokens??1024);
  useEffect(()=>{
    const controller=new AbortController();
    if(provider) void fetch(settingsUrl+'?models=summary',{cache:'no-store',signal:controller.signal}).then(r=>r.json()).then(result=>{
      if(controller.signal.aborted)return;
      const available=(result.data?.models??[]).map((row:{id:string})=>row.id);
      setModels(available);setCatalogMessage(available.length?'':'Connect NeuralDeep in Providers to load available text models.');
    }).catch(()=>{if(!controller.signal.aborted)setCatalogMessage('The model catalog is unavailable.');});
    return ()=>controller.abort();
  },[provider]);
  const changed=provider!== (saved?.connectorId??'') || selected!== (saved?.modelId??'') || (provider && (Number(bytes)!==saved?.maxInputBytes || Number(tokens)!==saved?.maxOutputTokens));
  return <fieldset disabled={state.disabled}><legend>Context Handoff model for summaries</legend>
    <label>Connection <select aria-label="Summary connection" value={provider} onChange={e=>setConnection(e.currentTarget.value)}>
      <option value="">Unassigned</option><option value="neuraldeep">NeuralDeep</option></select></label>
    {provider && <><p>Transport · Chat Completions API · text only</p>
      <label>Model <select aria-label="Summary model" value={selected} onChange={e=>setModel(e.currentTarget.value)}><option value="">Choose a model</option>
        {selected&&!models.includes(selected) && <option value={selected}>{selected} · saved</option>}{models.map(id=><option key={id} value={id}>{id}</option>)}</select></label>
      <label>Maximum input bytes <input aria-label="Summary input bytes" type="number" min={128} max={32768} value={bytes} onChange={e=>setInput(e.currentTarget.value)}/></label>
      <label>Maximum output tokens <input aria-label="Summary output tokens" type="number" min={1} max={16384} value={tokens} onChange={e=>setOutput(e.currentTarget.value)}/></label>
      {catalogMessage && <small role="status">{catalogMessage}</small>}</>}
    <button className="outline-button" type="button" disabled={(!provider && !changed) || Boolean(provider && (!selected||!models.includes(selected)||!bytes||!tokens))}
      onClick={async()=>{const route=provider?{connectorId:'neuraldeep' as const,transport:'chat-completions' as const,modelId:selected,maxInputBytes:Number(bytes),maxOutputTokens:Number(tokens)}:null;
        if(await state.save({function:'context.summary',route})){setConnection(null);setModel(null);setInput(null);setOutput(null);}}}>{saved && !changed?'Reverify summary assignment':'Save summary assignment'}</button>
  </fieldset>;
}
function CatalogRouteForm({state,functionId}:{state:FormState;functionId:TextFunction|'voice.delegate'}) {
  const voice=functionId==='voice.delegate';
  const {field,label}=voice ? {field:'voiceDelegate' as const,label:'Voice Control tasks'} : TEXT_FUNCTIONS[functionId];
  const providers=voice ? PROVIDER_CONNECTOR_IDS.filter(id=>voiceTaskTransports(id).length).map(id=>[id,PROVIDER_LABELS[id]])
    : Object.entries(connections).map(([id,info])=>[id,info.name]);
  const saved=state.view![field];
  const [choice,setChoice]=useState<TextProvider|ProviderConnectorId|''|null>(null);
  const [protocol,setProtocol]=useState<string|null>(null);
  const [model,setModel]=useState<string|null>(null);
  const [readOnlyDraft,setReadOnlyDraft]=useState<boolean|null>(null);
  const [catalog,setCatalog]=useState<{url:string;models:string[];notice:string}|null>(null);
  const provider=choice ?? saved?.connectorId ?? '';
  const available=voice ? voiceTaskTransports(provider) : provider ? TEXT_TRANSPORTS[provider as TextProvider] : [];
  const transport=protocol ?? (provider && (provider===saved?.connectorId ? saved.transport : available[0]));
  const sameConnection=provider===saved?.connectorId && transport===saved?.transport;
  const selected=model ?? (sameConnection ? saved!.modelId : '');
  const supportsReadOnly=voice && supportsVoiceQuestionSandbox(provider,transport);
  const savedReadOnly=voice && state.view?.voiceDelegate?.questionSandbox==='read-only';
  const readOnly=supportsReadOnly && (readOnlyDraft ?? (sameConnection && savedReadOnly));
  const url=provider && transport ? settingsUrl+'?'+new URLSearchParams({models:functionId,provider,transport}) : '';
  useEffect(()=>{
    if (!url) return;
    const controller=new AbortController();
    void (async()=>{
      try {
        const response=await fetch(url,{cache:'no-store',signal:controller.signal});
        const result=await response.json();
        if (!response.ok || !result.ok) throw new Error(result.message || 'The model catalog is unavailable.');
        const models=result.data.models.map((row:{id:string})=>row.id);
        if (!controller.signal.aborted) setCatalog({url,models,notice:models.length?'':'This connection has no available models.'});
      } catch(error) {
        if (!controller.signal.aborted) setCatalog({url,models:[],notice:error instanceof Error?error.message:'Could not load text models.'});
      }
    })();
    return ()=>controller.abort();
  },[url]);
  const current=catalog?.url===url ? catalog : null;
  const changed=provider ? !sameConnection || selected!==saved?.modelId || readOnly!==savedReadOnly : Boolean(saved);
  return <fieldset disabled={state.disabled}><legend>{label} · {functionId}</legend>
    <label>Provider <select aria-label={label+' provider'} value={provider} onChange={event=>{
      setChoice(event.currentTarget.value as typeof provider);setProtocol(null);setModel(null);setCatalog(null);setReadOnlyDraft(null);
    }}><option value="">{voice?'Follow provider profile':'Use shared assistant'}</option>{providers.map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
    {provider && <><label>Transport <select aria-label={label+' transport'} value={transport} onChange={event=>{
      setProtocol(event.currentTarget.value);setModel('');setCatalog(null);setReadOnlyDraft(null);
    }}>{available.map(id=><option key={id} value={id}>{TEXT_TRANSPORT_LABELS[id as TextTransport] ?? transports[id] ?? id}</option>)}</select></label>
      <label>Model <select aria-label={label+' model'} value={selected} onChange={event=>setModel(event.currentTarget.value)}>
        <option value="">Choose a model</option>{selected && !current?.models.includes(selected) && <option value={selected}>{selected} · saved</option>}
        {current?.models.map(id=><option key={id} value={id}>{id}</option>)}</select></label>
      {(!current || current.notice) && <small role="status">{current?.notice || 'Loading models…'}</small>}
    </>}
    {supportsReadOnly && <label>Sandbox for new analysis questions
      <select value={readOnly ? 'read-only' : 'inherit'} onChange={event=>setReadOnlyDraft(event.currentTarget.value==='read-only')}>
        <option value="inherit">Use shared Codex sandbox</option>
        <option value="read-only">Read-only</option>
      </select>
    </label>}
    <p>{voice ? 'New tasks use this route. Tasks already started keep their original executor.' : functionId==='text.direct'
      ? (provider ? 'The direct chat sends its own conversation to this model.' : 'Connect & Chat uses your shared assistant connection and conversation.')
      : (provider ? 'Page Help uses a separate conversation. The offline guide is always available.' : 'Help uses the shared assistant. Without a connection, it opens the offline guide.')}</p>
    <button className="outline-button" type="button" disabled={provider ? !current?.models.includes(selected) : !changed}
      onClick={async()=>{const route=provider && transport ? (voice
        ? {connectorId:provider as ProviderConnectorId,transport,modelId:selected,...(readOnly ? {questionSandbox:'read-only' as const} : {})}
        : {connectorId:provider as TextProvider,transport:transport as TextTransport,modelId:selected}) : null;
        if(await state.save({function:functionId,route})){setChoice(null);setProtocol(null);setModel(null);setReadOnlyDraft(null);}}}>{saved && !changed ? 'Reverify' : 'Save'} {label} assignment</button>
  </fieldset>;
}
export function FunctionAssignments() {
  const state=useAssignments(settingsUrl);
  return <section className="settings-section function-assignments" aria-label="Function assignments"><h2>Function assignments</h2>
    {state.view && <><TaskRouteForm state={state}/><CatalogRouteForm state={state} functionId="voice.delegate"/><CatalogRouteForm state={state} functionId="text.direct"/><CatalogRouteForm state={state} functionId="help.page"/><SummaryRouteForm state={state}/><h3>Consent to share dialogue for a summary</h3>
      <ConsentRule state={state} level="global"/><ConsentRule state={state} level="project"/><PolicyStatus view={state.view}/></>}
    <Notes state={state}/></section>;
}
