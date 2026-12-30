"use client";
import {useCallback,useEffect,useState} from 'react';
import {DIRECT_AGENT_TRANSPORT,DIRECT_CHAT_TRANSPORT,supportsDirectChat,TASK_TRANSPORTS,PROVIDER_CONNECTOR_IDS,PROVIDER_LABELS,type ProviderConnectorId,type ProviderSettings} from '@/lib/settings/provider-profile';
import type {DraftProviderSelection} from '@/lib/codex-chat/draft-session';
import type {RuntimeStatus} from '@/lib/codex-chat/types';

const EFFORT_RANK=['none','minimal','low','medium','high','xhigh','max','ultra'];
/** The strongest offered level that does not exceed the chosen one, or the
 * lowest offered level when none does. A non-ranked choice such as "default"
 * becomes the model's own default. */
export function supportedEffort(effortIds:string[],current:string|undefined,modelDefault?:string|null){
  if(!effortIds.length || !current || effortIds.includes(current))return current;
  const ranked=effortIds.filter(id=>EFFORT_RANK.includes(id)).sort((a,b)=>EFFORT_RANK.indexOf(a)-EFFORT_RANK.indexOf(b));
  if(!EFFORT_RANK.includes(current))return modelDefault && effortIds.includes(modelDefault)?modelDefault:effortIds[0];
  return ranked.filter(id=>EFFORT_RANK.indexOf(id)<=EFFORT_RANK.indexOf(current)).at(-1) ?? ranked[0] ?? effortIds[0];
}

/** Per-draft selection. Reading readiness or choosing here never writes global
 * settings or changes the binding of an existing chat. */
export function NewChatProviderSelector({value,runtime,runtimeCurrent=false,disabled,onChange,purpose='new',allowedProviders}:{value?:DraftProviderSelection;runtime:RuntimeStatus|null;runtimeCurrent?:boolean;disabled:boolean;onChange:(value:DraftProviderSelection)=>void;purpose?:'new'|'switch';allowedProviders?:ProviderConnectorId[]}){
  const switching=purpose==='switch',label=switching?'Destination':'New chat';
  const [settings,setSettings]=useState<ProviderSettings|null>(null),[ready,setReady]=useState<ProviderConnectorId[]>([]),[checked,setChecked]=useState(false);
  const [textOnly,setTextOnly]=useState<ProviderConnectorId[]>([]);
  const [directOnly,setDirectOnly]=useState<ProviderConnectorId[]>([]);
  const [parallelLimits,setParallelLimits]=useState<Partial<Record<ProviderConnectorId,number>>>({});
  const load=useCallback(async(signal:AbortSignal)=>{try{
    const [configuration,health]=await Promise.all([fetch('/api/task-runtime/settings',{cache:'no-store',signal}),fetch('/api/task-runtime/providers',{cache:'no-store',signal})]);
    const [saved,status]=await Promise.all([configuration.json(),health.json()]);if(!configuration.ok || !health.ok || !saved.ok || !status.ok || !Array.isArray(status.providers))throw new Error();
    if(signal.aborted)return;
    const alternate=PROVIDER_CONNECTOR_IDS.filter(id=>status.providers.some((row:{connectorId:string;status:string;readyTransports?:string[]})=>row.connectorId===id && row.status!=='ready' && row.readyTransports?.includes(DIRECT_CHAT_TRANSPORT)));
    setSettings(saved.settings);setDirectOnly(alternate);
    setTextOnly(alternate.filter(id=>!status.providers.find((row:{connectorId:string})=>row.connectorId===id)?.readyTransports.includes(DIRECT_AGENT_TRANSPORT)));
    setReady(PROVIDER_CONNECTOR_IDS.filter(id=>alternate.includes(id) || status.providers.some((row:{connectorId:string;status:string})=>row.connectorId===id && row.status==='ready')));setChecked(true);
    setParallelLimits(Object.fromEntries(status.providers.filter((row:{connectorId:string;capabilities?:{parallelLimit?:number}})=>PROVIDER_CONNECTOR_IDS.includes(row.connectorId as ProviderConnectorId) && Number.isSafeInteger(row.capabilities?.parallelLimit) && Number(row.capabilities?.parallelLimit)>0).map((row:{connectorId:string;capabilities:{parallelLimit:number}})=>[row.connectorId,row.capabilities.parallelLimit])));
  }catch{if(!signal.aborted){setReady([]);setParallelLimits({});setChecked(true);}}},[]);
  useEffect(()=>{let controller=new AbortController();void load(controller.signal);const focus=()=>{controller.abort();controller=new AbortController();void load(controller.signal);};window.addEventListener('focus',focus);return()=>{controller.abort();window.removeEventListener('focus',focus);};},[load]);
  const connectorId=value?.connectorId || runtime?.connectorId || settings?.taskChat?.connectorId || settings?.activeConnectorId || 'codex';
  const transport=value?.transport || (runtime?.connectorId===connectorId?runtime.selected.transport:undefined) || (settings?.taskChat?.connectorId===connectorId?settings.taskChat.transport:TASK_TRANSPORTS[connectorId]);
  const requestedSelection:DraftProviderSelection={connectorId,...(connectorId==='cursor' || supportsDirectChat(connectorId)?{transport}:{}),...(runtime?.selected?.modelId?{modelId:runtime.selected.modelId}:{}),...(runtime?.selected?.effortId?{effortId:runtime.selected.effortId}:{}),...(connectorId==='codex' && runtime?.selected?.serviceTierId?{serviceTierId:runtime.selected.serviceTierId}:{}),...value};
  const visibleProviders = PROVIDER_CONNECTOR_IDS.filter(id => (switching || id === connectorId || ready.includes(id)) && (!allowedProviders || allowedProviders.includes(id)));
  const models=Array.isArray(runtime?.models)?runtime.models.filter(row=>row.id):[];
  // A ready preview belongs to this draft selection (the parent rejects stale
  // responses). Its canonical model can resolve a saved alias such as sonnet.
  const model=models.find(row=>row.id===requestedSelection.modelId) || (runtime?.availability==='ready' && runtime.connectorId===connectorId?models.find(row=>row.id===runtime.selected.modelId):undefined);
  const selection=model?{...requestedSelection,modelId:model.id}:requestedSelection;
  // Older catalogs can omit optional capability arrays. Missing metadata must
  // hide unsupported controls, not crash when returning to the new-chat draft.
  const effortIds=Array.isArray(model?.effortIds)?model.effortIds:[], serviceTierIds=Array.isArray(model?.serviceTierIds)?model.serviceTierIds:[];
  // What the composer will offer once a turn runs, read only from the ready
  // answer to this draft's exact selection (runtimeCurrent). A stale, loading or
  // degraded answer, or one without the capability, shows nothing. The buttons
  // of a running turn are decided by that turn's own controls, not by this hint.
  const steerCapability=!disabled && runtimeCurrent && runtime?.availability==='ready' && (runtime.connectorId || 'codex')===connectorId && Array.isArray(runtime.providers)?runtime.providers.find(row=>row.providerId===runtime.effectiveProvider)?.capabilities?.steerTurn:undefined;
  const steerTurn=typeof steerCapability==='boolean'?steerCapability:undefined;
  // A level saved for another model (xhigh for a model that offers up to
  // high) must not stay selected as "unsupported": a factory build inherited
  // it and stopped for an approval (observed 2026-11-15). Pick the nearest
  // offered level once the model's capabilities are known.
  const offeredEffort=model && effortIds.length?supportedEffort(effortIds,selection.effortId,model.defaultEffortId):selection.effortId;
  useEffect(()=>{if(!switching && !disabled && model && offeredEffort && offeredEffort!==selection.effortId)onChange({...selection,effortId:offeredEffort});},[switching,disabled,model,offeredEffort,selection,onChange]);
  function chooseProvider(next:ProviderConnectorId){
    if(!settings || !switching && !ready.includes(next))return;
    const preset=settings.providerPresets[next];
    const nextSelection:DraftProviderSelection={connectorId:next,...(preset.modelId?{modelId:preset.modelId}:{}),effortId:preset.reasoningEffort};
    if(switching || next==='cursor' || next==='deepseek')nextSelection.transport=TASK_TRANSPORTS[next];
    if(supportsDirectChat(next)){
      const assigned=settings.taskChat?.connectorId===next?settings.taskChat.transport:undefined;
      const recommended=next==='local' || directOnly.includes(next)?DIRECT_AGENT_TRANSPORT:TASK_TRANSPORTS[next];
      nextSelection.transport=textOnly.includes(next)?DIRECT_CHAT_TRANSPORT:assigned || recommended;
      if(directOnly.includes(next) && nextSelection.transport===TASK_TRANSPORTS[next])nextSelection.transport=recommended;
    }
    onChange(nextSelection);
  }
  useEffect(()=>{
    if(!value && !disabled && settings && !settings.taskChat && connectorId==='local' && ready.includes('local')){
      onChange({connectorId:'local',modelId:settings.providerPresets.local.modelId,effortId:settings.providerPresets.local.reasoningEffort,
        transport:textOnly.includes('local')?DIRECT_CHAT_TRANSPORT:DIRECT_AGENT_TRANSPORT});
    }
  },[value,disabled,settings,connectorId,ready,textOnly,onChange]);
  return <div className="new-chat-provider-selector" aria-label={label+' provider settings'}>
    <label>Provider<select aria-label={label+' provider'} value={connectorId} disabled={disabled || !settings || !checked} onChange={event=>chooseProvider(event.currentTarget.value as ProviderConnectorId)}>
      {visibleProviders.map(id => (
        <option key={id} value={id} disabled={!switching && !ready.includes(id)}>
          {PROVIDER_LABELS[id]}{!ready.includes(id) && (switching ? ' · check connection' : checked ? ' · not ready' : ' · checking')}
        </option>
      ))}
    </select></label>
    {connectorId==='deepseek'?<label>Transport<select aria-label={label+' transport'} value={transport} disabled={disabled} onChange={event=>onChange({...selection,transport:event.currentTarget.value})}>
      <option value="codex-cli">Codex CLI</option><option value="deepseek-harness">DeepSeek Harness · ACP</option></select></label>:null}
    {(connectorId==='cursor' || switching && connectorId!=='deepseek' && !supportsDirectChat(connectorId))?<label>Transport<select aria-label={label+' transport'} value={TASK_TRANSPORTS[connectorId]} disabled>
      <option value={TASK_TRANSPORTS[connectorId]}>{({cursor:'Grok Build CLI · ACP',codex:'Codex App Server',neuraldeep:'Codex CLI',google:'Antigravity CLI · ACP',claude:'Claude Code'} as Record<string,string>)[connectorId]}</option></select></label>:null}
    {supportsDirectChat(connectorId)?<label>Transport<select aria-label={label+' transport'} value={transport} disabled={disabled} onChange={event=>onChange({...selection,transport:event.currentTarget.value})}>
      <option value={DIRECT_AGENT_TRANSPORT} disabled={textOnly.includes(connectorId)}>Lightweight agent · Files and commands</option>
      <option value={DIRECT_CHAT_TRANSPORT} disabled={switching}>Lightweight chat · {switching?'No workspace tools':'Text only'}</option>
      <option value={TASK_TRANSPORTS[connectorId]} disabled={directOnly.includes(connectorId)}>Codex CLI · Agent tools</option>
    </select></label>:null}
    <label>Model<select aria-label={label+' model'} value={selection.modelId || ''} disabled={disabled || !runtime || !models.length} onChange={event=>{
      const modelId=event.currentTarget.value,next=models.find(row=>row.id===modelId);
      if(switching && connectorId==='codex' && next){
        const effortId=supportedEffort(next.effortIds || [],selection.effortId,next.defaultEffortId);
        const serviceTierId=selection.serviceTierId && next.serviceTierIds?.includes(selection.serviceTierId)?selection.serviceTierId:next.serviceTierIds?.[0];
        onChange({...selection,modelId,effortId,serviceTierId});return;
      }
      onChange({...selection,modelId});
    }}>
      {!model?<option value={selection.modelId || ''} disabled>{selection.modelId || 'Choose in Settings'}</option>:null}{models.map(row=><option key={row.id} value={row.id}>{row.label}</option>)}
    </select></label>
    {!switching && effortIds.length?<label>Reasoning<select aria-label="New chat reasoning" value={selection.effortId || ''} disabled={disabled} onChange={event=>onChange({...selection,effortId:event.currentTarget.value})}>
      {!effortIds.includes(selection.effortId || '')?<option value={selection.effortId || ''} disabled>{selection.effortId || 'Choose'} · unsupported</option>:null}{effortIds.map(id=><option key={id} value={id}>{id==='default'?'Model default':id==='none'?'Off':id}</option>)}
    </select></label>:null}
    {!switching && connectorId==='codex' && serviceTierIds.length?<label>Service tier<select aria-label="New chat service tier" value={selection.serviceTierId || ''} disabled={disabled} onChange={event=>onChange({...selection,serviceTierId:event.currentTarget.value})}>{!serviceTierIds.includes(selection.serviceTierId || '')?<option value="" disabled>Choose</option>:null}{serviceTierIds.map(id=><option key={id} value={id}>{id}</option>)}</select></label>:null}
    <a href="/settings#providers">Configure providers</a>
    {parallelLimits[connectorId]?<small className="provider-parallel-limit">Provider parallel limit: {parallelLimits[connectorId]}</small>:null}
    {steerTurn===undefined?null:<small className="provider-steer-hint" role="note" data-testid="new-chat-steer-hint">While a turn is running, <strong>Queue</strong> puts your text in the queue for the next turn{steerTurn?<>. <strong>Steer now</strong> passes a clarification into the current turn</>:null}.</small>}
  </div>;
}
