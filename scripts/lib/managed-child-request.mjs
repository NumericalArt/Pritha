import { requestChildModel } from "./child-model-client.mjs";
import { childModelIdentityMatches } from "./child-provider-configuration.mjs";
import { canonicalChildModelId } from "./child-model-aliases.mjs";
import { childProviderConfiguration } from "./managed-child-configuration.mjs";
import { readChatCompletion } from "./child-model-stream.mjs";

const fail=code=>Object.assign(new Error("The selected child model is unavailable."),{code});
const count=n=>Number.isSafeInteger(n) && n>=0;
const record=x=>x!==null && typeof x==="object" && !Array.isArray(x);

async function providerError(response){
  let code;
  if(response.body){
    try{
      let bytes=0;const parts=[];
      for await(const chunk of response.body){bytes+=chunk.length;if(bytes>8192)break;parts.push(chunk);}
      const e=JSON.parse(Buffer.concat(parts).toString("utf8"))?.error;code=e?.code || e?.type;
    }catch{ /* Only normalized provider errors leave this function. */ }
  }
  if(response.status===401 || response.status===403)return "provider_pending_auth";
  if(response.status===404 || ["model_not_found","unknown_model"].includes(code))return "provider_model_unknown";
  if(response.status===429)return "provider_rate_limited";
  if(response.status===408 || response.status===504)return "provider_timeout";
  return "provider_unavailable";
}

export async function requestManagedChildModel(config,input,options={}){
  const {signal,onDispatch,fetchImpl=globalThis.fetch,policy={},apiKey,localBaseUrl}=options;
  if(!record(input) || Object.keys(input).some(k=>!["system","messages","maxTokens"].includes(k)) || (input.system!==undefined && typeof input.system!=="string") ||
     !Array.isArray(input.messages) || !input.messages.length || input.messages.length>100 || input.messages.some(m=>!record(m) || !["user","assistant"].includes(m.role) ||
       typeof m.content!=="string" || Object.keys(m).some(k=>!["role","content"].includes(k))) ||
     (input.maxTokens!==undefined && (!Number.isInteger(input.maxTokens) || input.maxTokens<1 || input.maxTokens>config.maxOutputTokens)) ||
     Buffer.byteLength(JSON.stringify(input))>(config.maxInputBytes || 256*1024))throw fail("provider_input_invalid");
  const model=canonicalChildModelId(config.connectorId,config.modelId);
  const local=config.connectorId==="local";
  if(!local && (typeof apiKey!=="string" || !/^[\x21-\x7e]{1,8192}$/.test(apiKey)))throw fail("provider_pending_auth");
  if(local && !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/v1$/.test(localBaseUrl || ""))throw fail("provider_offline_unverified");
  const total=Math.min(config.timeoutMs,policy.totalMs || config.timeoutMs),controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),total);
  const combined=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
  let idle;
  const progress=()=>{clearTimeout(idle);if(policy.stream)idle=setTimeout(()=>controller.abort(),policy.idleMs || 30000);};
  try{
    if(combined.aborted)throw fail("operator_cancel");
    if(config.connectorId==="claude"){
      if(policy.reasoningEffort || policy.stream)throw fail("provider_option_unsupported");
      const selected=model===config.modelId?config:childProviderConfiguration({childModelProvider:"claude",childModelId:model,childModelConnection:config.connection,childMaxOutputTokens:config.maxOutputTokens});
      const answer=await requestChildModel(selected,input,{apiKey,fetchImpl,signal:combined,onDispatch,direct:true});
      if(policy.output==="json")JSON.parse(answer.content.map(c=>c.text).join(""));
      return {...answer,model:config.modelId};
    }
    const stream=policy.stream===true;
    const body={model,messages:[...(input.system?[{role:"system",content:input.system}]:[]),...input.messages],stream};
    const max=input.maxTokens || config.maxOutputTokens;
    if(config.connectorId==="openai"){body.max_completion_tokens=max;body.store=false;}else body.max_tokens=max;
    if(config.connectorId==="openrouter")body.provider={allow_fallbacks:false};
    if(stream)body.stream_options={include_usage:true};
    if(policy.reasoningEffort){
      if(!(config.connectorId==="neuraldeep" && /^gpt-oss-(20b|120b)$/.test(model) || config.connectorId==="openai" && /^(o[134](?:-|$)|gpt-5(?:[.-]|$))/.test(model)))throw fail("provider_option_unsupported");
      body.reasoning_effort=policy.reasoningEffort;
    }
    const headers={"content-type":"application/json",accept:stream?"text/event-stream":"application/json"};
    if(!local)headers.authorization="Bearer "+apiKey;
    await onDispatch?.();progress();
    const response=await fetchImpl((local?localBaseUrl:config.baseUrl)+"/chat/completions",{method:"POST",headers,redirect:"error",signal:combined,body:JSON.stringify(body)});
    if(!response.ok)throw fail(await providerError(response));
    if(stream && !/^text\/event-stream\b/i.test(response.headers.get("content-type") || ""))throw fail("provider_response_invalid");
    const result=await readChatCompletion(response,{stream,onBytes:progress,acceptModel:m=>m===model || childModelIdentityMatches(config.connectorId,model,m)});
    const truncated=result.finish==="length";
    if(result.finish!=="stop" && !(truncated && policy.output==="text" && result.text.trim()))throw fail(truncated?"provider_output_limit":"provider_response_incomplete");
    if(!result.text.trim())throw fail("provider_response_incomplete");
    if(policy.output==="json")JSON.parse(result.text);
    const u=result.usage, known=count(u?.prompt_tokens) && count(u?.completion_tokens) && count(u?.total_tokens) && u.total_tokens===u.prompt_tokens+u.completion_tokens;
    return {model:config.modelId,content:[{type:"text",text:result.text}],usage:known?{inputTokens:u.prompt_tokens,outputTokens:u.completion_tokens,totalTokens:u.total_tokens}:null,
      usageKnown:known,...(truncated?{truncated:true,complete:false,finishReason:"length"}:{})};
  }catch(error){
    if(signal?.aborted)throw fail("operator_cancel");
    if(controller.signal.aborted)throw fail("provider_timeout");
    if(error instanceof SyntaxError)throw fail("provider_response_invalid");
    if(/^(provider_|pritha_|runtime_identity_)/.test(error.code || ""))throw error;
    throw fail("provider_transport_failed");
  }finally{clearTimeout(idle);clearTimeout(timeout);controller.abort();}
}

export async function withLocalChildModel(config,options,call){
  if(config.connectorId!=="local")return call(undefined);
  const {readLocalChildServer,startOwnedLocalServer}=await import("../openai-compatible/owned-local-server.mjs");
  const selected=readLocalChildServer(options,config.modelId);
  const timeoutMs=Math.min(config.timeoutMs,options.timeoutMs ?? config.timeoutMs);
  // Startup has its own cap inside the supervisor. Keep the owned process for
  // the approved inference window and check its listener around the request.
  const server=await startOwnedLocalServer({...options,timeoutMs},selected);
  try {
    await server.verify();
    const result=await call(server.baseUrl);
    await server.verify();
    return result;
  } finally {
    const result=await server.close();
    if(!result.processTreeExited)throw fail("provider_local_process_unverified");
  }
}
