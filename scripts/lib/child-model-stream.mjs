const fail = code => Object.assign(new Error("The selected model did not return a complete response."), {code});
export async function readChatCompletion(response,{stream,onBytes,acceptModel}) {
  if(!response.body)throw fail("provider_response_invalid");
  const decoder=new TextDecoder("utf-8",{fatal:true});
  let bytes=0, buffer="", text="", model=null, id=null, finish=null, usage=null, done=false;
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
    if(finish || c.index!==0 || !delta || (delta.role && delta.role!=="assistant") || delta.tool_calls || delta.function_call
        || (delta.content!=null && typeof delta.content!=="string"))throw fail("provider_response_invalid");
    text+=delta.content || "";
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
  return {text,finish,usage};
}
