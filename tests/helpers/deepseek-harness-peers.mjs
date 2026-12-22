import assert from 'node:assert/strict';

function sse(frames) {
  return new Response(frames.map(data => 'event: '+data.type+'\ndata: '+JSON.stringify(data)+'\n\n').join(''),
    {headers:{'content-type':'text/event-stream'}});
}

function messagesStep(model, step, block) {
  const tool = block.type === 'tool_use';
  const start = {...block, ...(tool ? {input:{}} : {text:''})};
  const delta = tool ? {type:'input_json_delta',partial_json:JSON.stringify(block.input)} : {type:'text_delta',text:block.text};
  return sse([
    {type:'message_start',message:{id:'msg_'+step,type:'message',role:'assistant',content:[],model,
      stop_reason:null,stop_sequence:null,usage:{input_tokens:22,output_tokens:0}}},
    {type:'content_block_start',index:0,content_block:start},{type:'content_block_delta',index:0,delta},
    {type:'content_block_stop',index:0},{type:'message_delta',delta:{stop_reason:tool?'tool_use':'end_turn',stop_sequence:null},usage:{output_tokens:5}},
    {type:'message_stop'}
  ]);
}

// The two installed agents choose and execute the advertised MCP calls from two
// different wire formats. Only these first-party model endpoints are simulated.
export function deepSeekHarnessPeers(live = false) {
  const probe = {requests:0, direct:[], harness:[], resumed:[], acpResumed:[], error:null};
  const check = (expected, callback) => async (url, init) => {
    try {
      assert.equal(String(url),expected);
      const body = JSON.parse(init.body);
      assert.doesNotMatch(init.body,/LOCAL_FIXTURE_ONLY|ROTATED_LOCAL_TEST_ACCOUNT/);
      assert.equal(body.model,'deepseek-flash');
      probe.requests++;
      if (live) {
        assert.ok(probe.requests <= 14,'The live round trip reached its inference request limit.');
        if (body.messages) probe.harness.push(body.messages);
        else probe.direct.push(body.input);
        return await fetch(url,init);
      }
      return callback(body,init);
    } catch (error) { probe.error = error; throw error; }
  };
  const lastResult = input => {
    const hash = JSON.stringify(input).match(/[a-f0-9]{64}/)?.[0];
    assert.ok(hash,'The host read must provide an expected file revision to the agent');
    return hash;
  };
  const direct = check('https://api.deepseek.com/responses',(body,init) => {
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer LOCAL_FIXTURE_ONLY');
    const step = probe.direct.push(body.input);
    const previous = body.input.findLast(row=>row.type==='function_call_output')?.output;
    let tool, args;
    if (step === 1) { tool='read_file'; args={path:'response.json'}; }
    if (step === 2) {
      assert.match(JSON.stringify(previous),/base/);
      tool='edit_file';
      args={operation_id:'codex-initial-edit',path:'response.json',expected_sha256:lastResult(previous),old_text:'base',new_text:'codex-wip'};
    }
    if (step === 3) assert.match(JSON.stringify(previous),/completed/);
    if (tool) assert.ok(body.tools.some(row=>row.name==='mcp__pritha__'+tool));
    const text=step===3 ? 'SYNTHETIC_OMITTED_CODEX_REPLY' : '{"message":"API response verified."}';
    const item=tool ? {type:'function_call',name:'mcp__pritha__'+tool,id:'fc_'+step,call_id:'call_'+step,status:'completed',arguments:JSON.stringify(args)}
      : {type:'message',id:'msg_'+step,role:'assistant',status:'completed',content:[{type:'output_text',text,annotations:[]}]};
    return sse([{type:'response.completed',sequence_number:0,response:{id:'resp_'+step,model:body.model,status:'completed',
      output:[item],usage:{input_tokens:20,output_tokens:5,total_tokens:25}}}]);
  });
  const harness = check('https://api.deepseek.com/anthropic/v1/messages',(body,init) => {
    assert.equal(new Headers(init.headers).get('x-api-key'),'LOCAL_FIXTURE_ONLY');
    const step = probe.harness.push(body.messages);
    const content = body.messages.at(-1)?.content;
    let tool, args;
    if (step === 1) { tool='read_file'; args={path:'response.json'}; }
    if (step === 2) {
      assert.match(JSON.stringify(content),/codex-wip/);
      tool='edit_file';
      args={operation_id:'harness-review-edit',path:'response.json',expected_sha256:lastResult(content),old_text:'codex-wip',new_text:'codex-wip / reviewed'};
    }
    if (step === 3) {
      assert.match(JSON.stringify(content),/completed/);
      tool='run_command'; args={operation_id:'harness-check-api',argv:['node','check-response.mjs'],timeout_ms:10000};
    }
    if (step === 4) assert.match(JSON.stringify(content),/API response verified/);
    if (step === 5) { tool='read_file'; args={path:'response.json'}; }
    if (step === 6) assert.match(JSON.stringify(content),/codex-wip \/ reviewed/);
    if (tool) {
      assert.ok(body.tools.some(row=>row.name==='mcp__pritha__'+tool),'The real harness must discover the host tool '+tool);
      return messagesStep(body.model,step,{type:'tool_use',id:'toolu_'+step,name:'mcp__pritha__'+tool,input:args});
    }
    return messagesStep(body.model,step,{type:'text',text:'The host check completed.'});
  });
  return {probe,direct,harness};
}
