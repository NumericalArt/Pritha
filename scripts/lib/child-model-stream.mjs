const fail = code => Object.assign(new Error("The selected model did not return a complete response."), {code});
export async function readChatCompletion(response,{stream,onBytes,acceptModel,onText,allowTools=false}) {
  if(!response.body)throw fail("provider_response_invalid");
  const decoder=new TextDecoder("utf-8",{fatal:true});
  let bytes=0, buffer="", text="", model=null, id=null, finish=null, usage=null, done=false;
  const calls=[];
  function ingestCalls(deltas){
    if(!allowTools || !Array.isArray(deltas) || deltas.length>4)throw fail("provider_response_invalid");
    for(const delta of deltas){
      const index=delta?.index;
      if(!Number.isInteger(index) || index<0 || index>3 || index>calls.length || delta.type && delta.type!=='function')throw fail("provider_response_invalid");
      const call=calls[index] ??= {id:'',type:'function',function:{name:'',arguments:''}};
      if(delta.id){
        if(typeof delta.id!=='string' || call.id && delta.id!==call.id)throw fail("provider_response_invalid");
        call.id=delta.id;
      }
      for(const field of ['name','arguments']){
        const piece=delta.function?.[field];
        if(piece!=null){if(typeof piece!=='string')throw fail("provider_response_invalid");call.function[field]+=piece;}
      }
      if(call.id.length>128 || call.function.name.length>64 || call.function.arguments.length>32768)throw fail("provider_output_limit");
    }
  }
  const event = block => {
    const data=block.split(/\r?\n/).filter(line=>line.startsWith("data:")).map(line=>line.slice(5).trimStart()).join("\n");
    if(!data)return;
    if(done)throw fail("provider_response_invalid");
    if(data==="[DONE]"){done=true;return;}
    const chunk=JSON.parse(data);
    if(!acceptModel(chunk.model) || (model!==null && model!==chunk.model) || (id!==null && chunk.id!==id))throw fail("runtime_identity_mismatch");
    model=chunk.model;id=chunk.id;
    if(chunk.error || !Array.isArray(chunk.choices) || chunk.choices.length>1)throw fail("provider_response_invalid");
    if(chunk.usage)usage=chunk.usage;
    if(!chunk.choices.length)return;
    const c=chunk.choices[0], delta=c?.delta;
    if(finish || c.index!==0 || !delta || (delta.role && delta.role!=="assistant") || delta.function_call
        || (delta.content!=null && typeof delta.content!=="string"))throw fail("provider_response_invalid");
    if(delta.tool_calls!=null)ingestCalls(delta.tool_calls);
    if(delta.content){text+=delta.content;onText?.(text);}
    if(c.finish_reason!=null)finish=c.finish_reason;
  };
  for await(const chunk of response.body) {
    bytes+=chunk.byteLength;
    if(bytes>2*1024*1024)throw fail("provider_output_limit");
    onBytes();
    buffer+=decoder.decode(chunk,{stream:true});
    if(stream){
      let split;
      while((split=/\r?\n\r?\n/.exec(buffer))){event(buffer.slice(0,split.index));buffer=buffer.slice(split.index+split[0].length);}
    }
  }
  buffer+=decoder.decode();
  if(stream){
    if(buffer.trim())event(buffer);
    if(!done || !finish)throw fail("provider_response_incomplete");
  }else{
    const body=JSON.parse(buffer),c=body?.choices?.[0];
    if(!acceptModel(body.model))throw fail("runtime_identity_mismatch");
    if(body.choices?.length!==1 || c?.message?.role!=="assistant" || typeof c.message.content!=="string" || c.message.tool_calls?.length || c.message.function_call)throw fail("provider_response_invalid");
    text=c.message.content; finish=c.finish_reason;usage=body.usage;
  }
  if(calls.length || finish==='tool_calls'){
    if(!allowTools || !calls.length || finish!=='tool_calls' || new Set(calls.map(call=>call.id)).size!==calls.length ||
       calls.some(call=>!/^[-A-Za-z0-9_.:]{1,128}$/.test(call.id) || !/^[a-z_]{1,64}$/.test(call.function.name)))throw fail("provider_response_invalid");
  }
  return {text,finish,usage,...(allowTools?{toolCalls:calls}:{})};
}
