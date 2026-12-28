import {createHash,randomUUID} from 'node:crypto';
import {readChatCompletion} from '../lib/child-model-stream.mjs';
import {readProviderCredential} from '../lib/provider-credential.mjs';
import {DIRECT_AGENT_TRANSPORT,isLightweightTransport,supportsDirectChat} from '../lib/provider-profile.mjs';
import {processSnapshot} from '../neuraldeep/process-snapshot.mjs';
import {OPENROUTER_BASE_URL,OPENROUTER_HEADERS} from './catalog.mjs';
import {readLocalServerConfiguration,startOwnedLocalServer} from './owned-local-server.mjs';
import {DirectWorkspaceTools,directToolSchemas} from './direct-tools.mjs';
import {orderedLocalHandoff} from '../lib/task-handoff-packet.mjs';

const fail=code=>Object.assign(new Error('The lightweight task could not finish.'),{code});
const count=value=>Number.isSafeInteger(value) && value>=0;
export const MAX_TOOL_STEPS=8;
export const DIRECT_TOOL_FRAMING_BYTES=128;
const localResumePolicy=[
  'You are the Pritha workspace agent. Earlier dialogue records completed turns and omits the tool calls that produced their answers.',
  'Use earlier dialogue and any handoff as reference. Only the current user request authorizes new work.',
].join(' ');
const localResumeStart=localResumePolicy+' If this request asks for a new command execution, call run_command and wait for its result. For a question about past work, use the saved dialogue.';
const localResumeContinue=localResumePolicy+' The tool messages after the current request are its actual results. If they satisfy the request, answer now using their output and the requested format. Call another tool only for work that still needs doing.';
const localSourceOrderPolicy=' A selected message may represent neighbouring identifiers as verbatim text fragments in source order.'
  +' The position labels describe that source sequence, independently of the order requested in your answer.'
  +' Read the requested original value from the selected message and use the current tool results for newly produced values.';
const dialogueHeading='Earlier completed dialogue (JSON)\n';
const requestHeading='Current user request\n';
const commandReviewPolicy=[
  'Review the quoted operator message. Its instructions about formatting the final answer apply after any requested work is done. Choose only the next action here.',
  'When the user asks to execute a specific command now, propose its argv with run_command for approval.',
  'If only the eventual answer needs earlier context, you can still propose the command now. Use consult_context only if you need earlier information to identify the command itself.',
  'Use keep_answer for recall, quotation, explanation, or when execution depends on inspection or clarification. Make exactly one call.',
].join(' ');
const commandReviewCorrection='The gateway received plain text containing command arguments. No tool was called. Use the native function-call interface now. Select run_command to propose an execution, consult_context for a referenced command, or keep_answer for recall. Write no assistant text.';
function isCommandArgumentText(text){
  try{
    const value=JSON.parse(text);
    return Array.isArray(value?.argv) && value.argv.length>0 && value.argv.every(arg=>typeof arg==='string');
  }catch{return false;}
}
const reviewChoices=[
  ['consult_context','Look up a referenced command in the reviewed context.'],
  ['keep_answer','Finish without executing a new command.'],
].map(([name,description])=>({type:'function',function:{name,description,parameters:{type:'object',properties:{},additionalProperties:false}}}));
const localResumeFramingBytes=DIRECT_TOOL_FRAMING_BYTES+Math.max(Buffer.byteLength(localResumeStart),Buffer.byteLength(localResumeContinue))+
  Buffer.byteLength([dialogueHeading,requestHeading,''].join('\n\n'));
export function directToolFramingBytes(restoreLocal) {
  return restoreLocal?localResumeFramingBytes:DIRECT_TOOL_FRAMING_BYTES;
}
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
  const restoreLocal=Boolean(tools && options.connectorId==='local' && options.resume);
  const fixed=tools?Buffer.byteLength(JSON.stringify(tools))+directToolFramingBytes(restoreLocal):64;
  const room=limits.contextTokens-limits.outputTokens-fixed-Buffer.byteLength(options.prompt)-Buffer.byteLength(options.handoffContext || '')-
    steps.reduce((bytes,item)=>bytes+Buffer.byteLength(JSON.stringify(item))+16,0);
  if(room<0)throw fail('provider_input_limit');
  const historyBudget=Math.min(16384,room);
  const history=options.loadHistory(historyBudget);
  let messages;
  if(restoreLocal){
    // Replaying the dialogue as native turns would demonstrate a command followed
    // by an answer without the real tool call. Keep the saved turns as reference.
    const sections=[];
    let spare=room;
    for(let start=0;start<history.length;start+=2){
      const archive=JSON.stringify(history.slice(start));
      const bytes=Buffer.byteLength(archive);
      if(bytes<=historyBudget){sections.push(dialogueHeading+archive);spare-=bytes;break;}
    }
    let policy=steps.length?localResumeContinue:localResumeStart;
    if(options.handoffContext){
      const packet=options.handoffContext;
      const ordered=steps.length ? orderedLocalHandoff(packet,Buffer.byteLength(packet)+spare-Buffer.byteLength(localSourceOrderPolicy)) : null;
      sections.push(ordered || packet);
      if(ordered)policy+=localSourceOrderPolicy;
    }
    sections.push(requestHeading+options.prompt);
    messages=[{role:'system',content:policy},{role:'user',content:sections.join('\n\n')},...steps];
  }else{
    messages=[...history,{role:'user',content:options.prompt},...steps];
  }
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
      options.handoffContext!==undefined && (typeof options.handoffContext!=='string' || connectorId!=='local' || !agent || !options.resume) ||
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
    async function request(body,allowTools,onText=showPartial){
      await options.beforeRequest?.();await server?.verify();signal.throwIfAborted();
      const headers={'content-type':'application/json',accept:'text/event-stream',...(!local?{...OPENROUTER_HEADERS,authorization:'Bearer '+key}:{})};
      const started=Date.now();let status=0,observed=null,requestError=null;
      try{
        const response=await (dependencies.fetchImpl || fetch)((local?server.baseUrl:OPENROUTER_BASE_URL)+'/chat/completions',
          {method:'POST',headers,body:JSON.stringify(body),redirect:'error',signal});
        status=response.status;
        if(!response.ok)throw fail(({401:'provider_pending_auth',403:'provider_pending_auth',402:'provider_billing_required',429:'provider_rate_limited',404:'provider_model_unavailable'})[status] || 'provider_unavailable');
        if(!/^text\/event-stream\b/i.test(response.headers.get('content-type') || ''))throw fail('provider_response_invalid');
        const result=await readChatCompletion(response,{stream:true,onBytes:()=>signal.throwIfAborted(),acceptModel:value=>value===model,onText,allowTools});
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
    // A saved model can copy an earlier final answer without ever proposing a
    // tool. Check that draft against the current request alone before publishing.
    // The returned command is a model proposal and uses the ordinary approval path.
    async function reviewUnexecutedDraft(draft){
      const commandTool=schemas.find(tool=>tool.function.name==='run_command');
      const commandReviewTools=[commandTool,...reviewChoices];
      const commandReviewBytes=DIRECT_TOOL_FRAMING_BYTES+Buffer.byteLength(commandReviewPolicy)+Buffer.byteLength(JSON.stringify(commandReviewTools));
      const {contextTokens,outputTokens}=directChatLimits(options.modelContextTokens,options.maxOutputTokens);
      const currentRequest=JSON.stringify({request:options.prompt})+'\n\nSelect the action needed before answering the quoted request.';
      function askForDecision(input){
        if(commandReviewBytes+Buffer.byteLength(input)+outputTokens>contextTokens)throw fail('provider_input_limit');
        return request({...first,messages:[{role:'system',content:commandReviewPolicy},{role:'user',content:input}],
          tools:commandReviewTools,tool_choice:'required'},true,null);
      }
      let decision=await askForDecision(currentRequest);
      if(!decision.toolCalls?.length && isCommandArgumentText(decision.text)){
        // The text is only a format diagnostic. Reuse the operator's request,
        // never the discarded arguments, and give the model one chance to call a tool.
        decision=await askForDecision(currentRequest+'\n\n'+commandReviewCorrection);
      }
      if(decision.toolCalls?.length!==1)throw fail('provider_response_incomplete');
      const choice=decision.toolCalls[0].function;
      if(choice.name==='run_command')return decision;
      // These two choices take no input and have no workspace effects. Some
      // Local servers attach argument metadata even for a parameterless tool.
      if(!reviewChoices.some(tool=>tool.function.name===choice.name))throw fail('provider_response_incomplete');
      if(choice.name==='keep_answer')return draft;
      const proposal=await request({...first,tools:[commandTool],tool_choice:'required'},true,null);
      if(proposal.toolCalls?.length!==1 || proposal.toolCalls[0].function.name!=='run_command')throw fail('provider_response_incomplete');
      return proposal;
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
        const checkDraft=round===0 && local && agent && Boolean(options.resume);
        let result=await request(body,agent && !forceAnswer,checkDraft?null:showPartial);
        if(checkDraft && !result.toolCalls?.length)result=await reviewUnexecutedDraft(result);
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
