import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { startClaudeCodeRun } from '../../scripts/claude-code-runner.mjs';

// Stand in for Claude's CLI process. Its stdin and stream-json records use the
// normal runner. Every tool request crosses the real, per-turn MCP endpoint.
export function claudeHandoffSimulator(root, lostTool) {
  const probe = {requests:0,error:null};
  const dependencies = {
    readCredential:()=> 'LOCAL_CLAUDE_FIXTURE',
    probeCli:async()=>({available:true,version:'2.1.296'}),
    prepareSandbox:options=>({command:options.command,args:options.args}),
    fetchImpl:async()=>assert.fail('The Claude simulator must not contact an upstream'),
    async spawnSupervised(_command,args,options) {
      const sessionId=args[args.indexOf('--session-id')+1], model=args[args.indexOf('--model')+1];
      assert.ok(args.includes('stream-json'));
      const {url,headers}=JSON.parse(readFileSync(args[args.indexOf('--mcp-config')+1],'utf8')).mcpServers.pritha;
      await options.beforeStart({version:1,session:42,escaped:[]});
      const child={stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()};
      const {promise:completion,resolve}=Promise.withResolvers();
      const close=code=>{child.stdout.end();child.stderr.end();resolve({code,processTreeExited:true});};
      const emit=event=>child.stdout.write(JSON.stringify({...event,session_id:sessionId})+'\n');
      async function tool(name,input) {
        const n=++probe.requests, id='fixture_tool_'+n;
        emit({type:'assistant',message:{id:'fixture_message_'+n,model,content:[{type:'tool_use',id,name:'mcp__pritha__'+name,input}]}});
        const response=await fetch(url,{method:'POST',headers:{...headers,'Content-Type':'application/json'},
          body:JSON.stringify({jsonrpc:'2.0',id:n,method:'tools/call',params:{name,arguments:input}})});
        const {result}=await response.json();
        if (result.isError && name===lostTool && result.content[0]?.text==='fixture_receipt_lost') {
          probe.disconnected=name;
          throw new Error('fixture_receipt_lost');
        }
        assert.equal(result.isError===true,false,JSON.stringify(result.content));
        emit({type:'user',message:{content:[{type:'tool_result',tool_use_id:id,content:result.content}]}});
        return JSON.parse(result.content[0].text);
      }
      void (async()=>{
        const chunks=[];
        for await (const chunk of child.stdin) chunks.push(chunk);
        probe.input=Buffer.concat(chunks).toString('utf8');
        probe.sessionId=sessionId;
        emit({type:'system',subtype:'init',model});
        const read=await tool('read_file',{path:'response.json'});
        assert.match(read.text,/codex-wip/);
        const edit={operation_id:'review-response-01',path:'response.json',expected_sha256:read.sha256,old_text:'codex-wip',new_text:'codex-wip / reviewed'};
        await tool('edit_file',edit);
        const command={operation_id:'check-response-01',argv:['node','check-response.mjs'],timeout_ms:10000};
        assert.match((await tool('run_command',command)).text,/API response verified/);
        assert.match((await tool('run_command',command)).text,/API response verified/);
        emit({type:'assistant',message:{id:'fixture_final',model,content:[{type:'thinking',thinking:'PRIVATE_CLAUDE_THOUGHT'},{type:'text',text:'Review finished.'}]}});
        emit({type:'result',subtype:'success',usage:{input_tokens:16,output_tokens:8},total_cost_usd:0});
        close(0);
      })().catch(error=>{if(error.message!=='fixture_receipt_lost')probe.error=error;close(1);});
      return {child,completion,stop:()=>{close(1);return true;}};
    },
  };
  return {probe,launch:options=>{
    probe.searchUserText=options.searchUserText;
    return startClaudeCodeRun({...options,root,claudeBin:process.execPath},dependencies);
  }};
}
