import {createHash,randomUUID} from 'node:crypto';
import {readChatCompletion} from '../lib/child-model-stream.mjs';
import {readProviderCredential} from '../lib/provider-credential.mjs';
import {DIRECT_AGENT_TRANSPORT,isLightweightTransport,supportsDirectChat} from '../lib/provider-profile.mjs';
import {processSnapshot} from '../neuraldeep/process-snapshot.mjs';
import {OPENROUTER_BASE_URL,OPENROUTER_HEADERS} from './catalog.mjs';
import {readLocalServerConfiguration,startOwnedLocalServer} from './owned-local-server.mjs';
import {DirectWorkspaceTools,directToolSchemas} from './direct-tools.mjs';

const fail=code=>Object.assign(new Error('The lightweight task could not finish.'),{code});
const count=value=>Number.isSafeInteger(value) && value>=0;
const MAX_TOOL_STEPS=8;
export const directAccountIdentity=key=>createHash('sha256').update('openrouter\0'+key).digest('hex');

function measuredUsage(raw){
  if(!count(raw?.prompt_tokens) || !count(raw?.completion_tokens) || raw.total_tokens!==raw.prompt_tokens+raw.completion_tokens)return null;
  return {inputTokens:raw.prompt_tokens,outputTokens:raw.completion_tokens,totalTokens:raw.total_tokens,
    ...(count(raw.prompt_tokens_details?.cached_tokens)?{cachedInputTokens:raw.prompt_tokens_details.cached_tokens}:{}),
    ...(count(raw.completion_tokens_details?.reasoning_tokens)?{reasoningTokens:raw.completion_tokens_details.reasoning_tokens}:{})};
}
export function directChatLimits(contextTokens,outputTokens){
  const context=contextTokens || 4096;
  return {contextTokens:context,outputTokens:Math.min(outputTokens || 1024,1024,Math.floor(context/2))};
}
function requestBody(options,steps,tools,forceAnswer){
  const limits=directChatLimits(options.modelContextTokens,options.maxOutputTokens);
  const current={role:'user',content:options.prompt};
  const fixed=tools?Buffer.byteLength(JSON.stringify(tools))+128:64;
  const room=limits.contextTokens-limits.outputTokens-fixed-Buffer.byteLength(options.prompt)-
    steps.reduce((bytes,item)=>bytes+Buffer.byteLength(JSON.stringify(item))+16,0);
  if(room<0)throw fail('provider_input_limit');
  const messages=[...options.loadHistory(Math.min(16384,room)),current,...steps];
  const body={model:options.model,messages,max_tokens:limits.outputTokens,stream:true,stream_options:{include_usage:true}};
  if(tools){body.tools=tools;body.tool_choice=forceAnswer?'none':'auto';body.temperature=0;}
  const effort=options.effort && options.effort!=='default'?options.effort:undefined;
  if(options.connectorId==='openrouter'){
    body.provider={allow_fallbacks:false};
    if(effort || options.thinkingBudget)body.reasoning={...(effort?{effort}:{}),...(options.thinkingBudget?{max_tokens:options.thinkingBudget}:{})};
  }else if(effort)body.reasoning_effort=effort;
  return body;
}
function failureCode(error,signal,timeout){
  if(timeout)return 'provider_timeout';
  if(signal.aborted)return 'operator_cancel';
  if(typeof error.code==='string' && /^(provider_|history_|runtime_identity_|operator_cancel|idempotency_conflict)/.test(error.code))return error.code;
  return error instanceof SyntaxError?'provider_response_invalid':'provider_transport_failed';
}

/** The host keeps the verified model server and tool workspace for one turn.
 * Each POST has a distinct usage receipt, even when a tool needs another step. */
export async function startDirectChat(options,dependencies={}){
  const {connectorId,chatId,model}=options,agent=options.transport===DIRECT_AGENT_TRANSPORT;
  if(!supportsDirectChat(connectorId) || !isLightweightTransport(options.transport) || !chatId ||
      !(options.sandbox==='read-only' || agent && options.sandbox==='workspace-write') ||
      agent && (!options.hostExecutionContext || !options.approve) || typeof options.prompt!=='string' || !options.prompt.trim() ||
      options.images?.length || options.factorySubject || typeof options.loadHistory!=='function')throw fail('provider_input_invalid');
  const local=connectorId==='local',schemas=agent?directToolSchemas(options.sandbox):undefined;
  const first=requestBody(options,[],schemas,false);
  const config=local?(dependencies.localConfiguration || readLocalServerConfiguration)(options,{modelId:model,baseUrl:options.baseUrl}):null;
  const key=local?null:(dependencies.readCredential || readProviderCredential)(connectorId,{stateRoot:options.stateRoot,env:options.env || process.env});
  if(!local && !key)throw fail('provider_pending_auth');
  const connection=local?config.identity:directAccountIdentity(key);
  if(options.directConnection!==connection)throw fail('runtime_identity_mismatch');
  const identity=createHash('sha256').update(JSON.stringify([options.transport,connectorId,connection,model,chatId,options.cwd])).digest('hex');
  const sessionId=options.resume || randomUUID();
  const controller=new AbortController(),signal=options.signal?AbortSignal.any([controller.signal,options.signal]):controller.signal;
  let timeout=false;
  const timer=setTimeout(()=>{timeout=true;controller.abort();},options.timeoutMs);
  const stop=()=>{controller.abort();return true;};
  const cancelApprovals=()=>options.cancelPendingApprovals?.();
  signal.addEventListener('abort',cancelApprovals,{once:true});
  const completion=(async()=>{
    let server,workspace,ownerProof,errorCode=null,processTreeExited=true;
    let usage=null,usageKnown=true,round=0,lastUpdate=0,received='';
    const trees=new Map(),seenCalls=new Set(),steps=[];
    const evidence=()=>agent?{kind:'direct-agent-processes',version:1,owner:ownerProof,commands:[...trees.values()]}:ownerProof;
    const beforeStart=async proof=>{ownerProof=proof;await options.beforeStart({identity,evidence:evidence()});};
    const emit=(type,text,status,phase)=>options.onEvent?.({type,item:{id:'answer_'+round,type:'agent_message',text,status,phase}});
    const showPartial=text=>{
      received=text;
      if(Date.now()-lastUpdate>=250){emit('item.updated',text,'in_progress');lastUpdate=Date.now();}
    };
    async function request(body,allowTools){
      await options.beforeRequest?.();await server?.verify();signal.throwIfAborted();
      const headers={'content-type':'application/json',accept:'text/event-stream',...(!local?{...OPENROUTER_HEADERS,authorization:'Bearer '+key}:{})};
      const started=Date.now();let status=0,observed=null,requestError=null;
      try{
        const response=await (dependencies.fetchImpl || fetch)((local?server.baseUrl:OPENROUTER_BASE_URL)+'/chat/completions',
          {method:'POST',headers,body:JSON.stringify(body),redirect:'error',signal});
        status=response.status;
        if(!response.ok)throw fail(({401:'provider_pending_auth',403:'provider_pending_auth',402:'provider_billing_required',429:'provider_rate_limited',404:'provider_model_unavailable'})[status] || 'provider_unavailable');
        if(!/^text\/event-stream\b/i.test(response.headers.get('content-type') || ''))throw fail('provider_response_invalid');
        const result=await readChatCompletion(response,{stream:true,onBytes:()=>signal.throwIfAborted(),acceptModel:value=>value===model,onText:showPartial,allowTools});
        observed=measuredUsage(result.usage);
        await server?.verify();signal.throwIfAborted();
        if(result.finish==='length')throw fail('provider_output_limit');
        if(!result.toolCalls?.length && (result.finish!=='stop' || !result.text.trim()))throw fail('provider_response_incomplete');
        return result;
      }catch(error){requestError=failureCode(error,signal,timeout);throw error;}
      finally{
        if(!observed)usageKnown=false;
        if(observed){usage ||= {};for(const [field,value] of Object.entries(observed))usage[field]=(usage[field] || 0)+value;}
        options.onProviderRequest?.({method:'POST',path:'/v1/chat/completions',status,upstreamAttempted:true,
          durationMs:Date.now()-started,usage:observed,usageKnown:observed!==null,error:requestError?{code:requestError}:null});
      }
    }
    try{
      signal.throwIfAborted();
      if(local){
        server=await (dependencies.startLocalServer || startOwnedLocalServer)({...options,signal,beforeStart,
          onEvidence:proof=>{ownerProof=proof;options.onEvidence?.(evidence());}},config);
      }else{
        const owner=processSnapshot().find(row=>row.pid===process.pid);
        if(!owner)throw fail('provider_owner_unverified');
        await beforeStart({kind:'direct-http-owner',version:1,pid:owner.pid,started:owner.started});
      }
      options.onEvent?.({type:'thread.started',thread_id:sessionId});
      if(agent)workspace=new DirectWorkspaceTools({...options,signal,
        onProcessEvidence:(id,proof)=>{trees.set(id,proof);options.onEvidence?.(evidence());}});
      let forceAnswer=false;
      for(;;round++){
        received='';lastUpdate=0;
        const body=round?requestBody(options,steps,schemas,forceAnswer):first;
        const result=await request(body,agent && !forceAnswer);
        if(!result.toolCalls?.length){emit('item.completed',result.text,'completed','final_answer');break;}
        if(seenCalls.size+result.toolCalls.length>MAX_TOOL_STEPS)throw fail('provider_tool_call_limit');
        const parsed=result.toolCalls.map(call=>{
          if(seenCalls.has(call.id))throw fail('provider_tool_duplicate_call');
          seenCalls.add(call.id);return workspace.parse(call);
        });
        if(result.text)emit('item.completed',result.text,'completed','commentary');
        steps.push({role:'assistant',content:result.text || null,tool_calls:result.toolCalls});
        for(const [index,call] of result.toolCalls.entries()){
          const {name,args}=parsed[index];
          signal.throwIfAborted();
          const item={id:'tool_'+round+'_'+index,type:'mcp_tool_call',server:'pritha',tool:name,arguments:args};
          options.onEvent?.({type:'item.started',item:{...item,status:'in_progress'}});
          let value;
          if(forceAnswer)value={content:'The operator declined a preceding action. This operation was skipped.',isError:true};
          else try{value=await workspace.call(call,parsed[index]);}
          catch(error){
            if(!/^provider_tool_(?:input_invalid|path_denied|file_missing|binary_file|file_too_large|command_missing|result_missing|file_changed|edit_ambiguous|write_denied|read_only)$/.test(error.code || ''))throw error;
            value={content:JSON.stringify({error:error.code}),isError:true};
          }
          options.onEvent?.({type:'item.completed',item:{...item,status:value.isError?'failed':'completed',result:{content:[{type:'text',text:value.content}]}}});
          steps.push({role:'tool',tool_call_id:call.id,content:value.content});
          if(value.declined)forceAnswer=true;
        }
        if(seenCalls.size>=MAX_TOOL_STEPS || round+1>=MAX_TOOL_STEPS)forceAnswer=true;
      }
    }catch(error){
      errorCode=failureCode(error,signal,timeout);
      processTreeExited=error.processTreeExited!==false;
      if(received)emit('item.updated',received,'failed');
    }finally{
      clearTimeout(timer);controller.abort();signal.removeEventListener('abort',cancelApprovals);
      if(workspace)try{if(!(await workspace.close()).processTreeExited)processTreeExited=false;}catch{processTreeExited=false;}
      if(server)try{if(!(await server.close()).processTreeExited)processTreeExited=false;}catch{processTreeExited=false;}
    }
    return {ok:errorCode===null && processTreeExited,processTreeExited,errorCode,sessionId,identity,usage:usageKnown?usage:null};
  })();
  return {stop,completion};
}
