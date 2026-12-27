// Offline Grok Build and Antigravity ACP peers. Every workspace operation goes to the real host MCP server.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {request} from 'node:http';
import {homedir} from 'node:os';
import path from 'node:path';
import {createInterface} from 'node:readline';

const cursor=process.argv[2]==='cursor';
const provider=cursor?'cursor':'google';
const state=path.join(homedir(),provider+'-fixture-session.json');
const model=cursor?'grok-fixture-exact':'gemini-fixture-exact';
const sessionOptions=()=>cursor?{models:{currentModelId:session.model,availableModels:[
  {modelId:'auto',name:'Automatic'},{modelId:model,name:'Fixture Grok'}]}}:{configOptions:options()};
let cancelled;
const options = () => [{id:'google_model',type:'select',category:'model',currentValue:session.model,options:[
  {value:'auto',name:'Automatic'},{value:'fixture-google-default',name:'Fixture default'},{value:model,name:'Fixture Gemini'}
]}];
let session = existsSync(state) ? JSON.parse(readFileSync(state,'utf8')) : null;
let server, nextId=0;
const save = () => writeFileSync(state,JSON.stringify(session),{mode:0o600});
const send = fields => process.stdout.write(JSON.stringify({jsonrpc:'2.0',...fields})+'\n');

async function mcp(method,params) {
  assert.equal(server.name,'pritha');
  const headers=Object.fromEntries(server.headers.map(h=>[h.name,h.value]));
  return new Promise((resolve,reject)=>{
    const req=request(server.url,{method:'POST',headers:{...headers,'content-type':'application/json'}},res=>{
      let text='';
      res.setEncoding('utf8');
      res.on('data',part=>{text+=part;});
      res.on('error',reject);
      res.on('end',()=>{
        try {
          assert.equal(res.statusCode,200);
          const body=JSON.parse(text);
          assert.equal(body.error,undefined);
          resolve(body.result);
        } catch(error){reject(error);}
      });
    });
    req.on('error',reject);
    req.end(JSON.stringify({jsonrpc:'2.0',id:++nextId,method,params}));
  });
}
async function call(name,args) {
  const result=await mcp('tools/call',{name,arguments:args});
  return JSON.parse(result.content[0].text);
}
async function review(text) {
  assert.equal(session.model,model);
  assert.equal(process.env.OPENAI_API_KEY,undefined);
  assert.equal(process.env.ANTHROPIC_API_KEY,undefined);
  const workspaceFile=cursor?path.join(process.argv[4],'response.json'):'response.json';
  assert.throws(()=>readFileSync(workspaceFile),e=>['EPERM','EACCES'].includes(e.code));
  assert.equal(text.includes('EXCLUDED_'+provider.toUpperCase()+'_FIXTURE'),false);
  for(const key of ['GOOGLE_API_KEY','GEMINI_API_KEY','CURSOR_API_KEY','XAI_API_KEY','DEEPSEEK_API_KEY'])assert.equal(process.env[key],undefined);
  const marker='Pritha Task Chat handoff v1\n';
  assert.equal(text.split(marker).length,2);
  const entries=JSON.parse(text.slice(text.indexOf('{"deliveryId":')).split('\n')[0]).entries;
  assert.ok(entries.some(e=>e.text==='Preserve the public API response shape with exactly one string field named "message".'));
  const listed=await mcp('tools/list',{});
  for(const name of ['read_file','edit_file','run_command'])assert.ok(listed.tools.some(t=>t.name===name));
  const before=await call('read_file',{path:'response.json'});
  assert.match(JSON.stringify(before),/codex-wip/);
  const edit={path:'response.json',expected_sha256:before.sha256,old_text:'codex-wip'};
  const rejected=await call('edit_file',{...edit,operation_id:provider+'-denied-edit',new_text:'declined edit'});
  assert.equal(rejected.status,'declined');
  assert.deepEqual(await call('read_file',{path:'response.json'}),before);
  const approved=await call('edit_file',{...edit,operation_id:provider+'-approved-edit',new_text:'codex-wip / reviewed'});
  assert.equal(approved.status,'completed');
  const cmd={operation_id:provider+'-verify-output',argv:['node','check-response.mjs'],timeout_ms:10000};
  for(let i=0;i<2;i++){
    const result=await call('run_command',cmd);
    assert.equal(result.exitCode,0);
    assert.match(JSON.stringify(result),/API response verified\./);
  }
  session.reviewed=true;
  save();
}
async function handle({method,params}) {
  switch(method) {
    case 'initialize':
      if(cursor)send({method:'_x.ai/settings/update',params:{dock_enabled:true}});
      return {protocolVersion:1,...(cursor?{_meta:{agentVersion:'2.0.25'},authMethods:[{id:'grok.com',name:'Grok Build'}]}:{agentInfo:{name:'Antigravity ACP Server',version:'1.6.2'},authMethods:[{id:'oauth-personal',name:'Google'}]}),
        agentCapabilities:{loadSession:true,mcpCapabilities:{http:true},sessionCapabilities:{resume:{},close:{}}}};
    case 'session/new':
      [server]=params.mcpServers;
      session={id:randomUUID(),model:cursor?(process.argv[3] || 'auto'):'fixture-google-default',reviewed:false};
      save();
      if(cursor){
        send({method:'_x.ai/models/update',params:sessionOptions().models});
        send({method:'_x.ai/mcp_initialized',params:{sessionId:session.id}});
      }
      return {sessionId:session.id,...sessionOptions()};
    case 'session/resume':
      assert.equal(params.sessionId,session.id);
      [server]=params.mcpServers;
      return sessionOptions();
    case 'session/set_config_option':
      assert.equal(params.configId,'google_model');
      assert.equal(params.value,model);
      session.model=params.value;
      save();
      return {configOptions:options()};
    case 'session/prompt':
      assert.equal(params.sessionId,session.id);
      if(cursor && params.prompt[0].text==='Use automatic selection'){
        assert.equal(session.model,'auto');
        send({method:'session/update',params:{sessionId:session.id,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Automatic selection active.'}}}});
        return {stopReason:'end_turn'};
      }
      if(cursor && params.prompt[0].text==='Return the final tool response'){
        const notify=update=>send({method:'session/update',params:{sessionId:session.id,update}});
        const chunk=text=>notify({sessionUpdate:'agent_message_chunk',content:{type:'text',text}});
        const boundary=()=>send({method:'_x.ai/session_notification',params:{sessionId:session.id,update:{sessionUpdate:'response_completed'}}});
        chunk('Checking the fixture.');boundary();
        notify({sessionUpdate:'tool_call',toolCallId:'call\npart',title:'Fixture tool'});
        notify({sessionUpdate:'tool_call_update',toolCallId:'call\npart',status:'completed'});
        chunk('{"message":');chunk('"done"}');boundary();
        return {stopReason:'end_turn'};
      }
      if(cursor && params.prompt[0].text==='Wait for cancellation'){
        send({method:'session/update',params:{sessionId:session.id,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Waiting'}}}});
        return new Promise(resolve=>{cancelled=()=>resolve({stopReason:'cancelled'});});
      }
      if(cursor && params.prompt[0].text==='Report a changed session model'){
        send({method:'session/update',params:{sessionId:session.id,update:{sessionUpdate:'current_model_update',currentModelId:'auto'}}});
        return {stopReason:'end_turn'};
      }
      if(cursor && params.prompt[0].text==='Report a connection-level model change'){
        send({method:'_x.ai/models/update',params:{...sessionOptions().models,currentModelId:'auto'}});
        return {stopReason:'end_turn'};
      }
      if(cursor && params.prompt[0].text==='Report a queue update for a different session'){
        send({method:'_x.ai/queue/changed',params:{sessionId:randomUUID(),entries:[]}});
        return {stopReason:'end_turn'};
      }
      if(!session.reviewed)await review(params.prompt[0].text);
      else {
        assert.match(params.prompt[0].text,/Recall the result/);
        assert.equal(params.prompt[0].text.includes('Pritha Task Chat handoff v1'),false);
      }
      send({method:'session/update',params:{sessionId:session.id,update:{sessionUpdate:'agent_message_chunk',
        content:{type:'text',text:provider+' fixture observed the approved result.'}}}});
      return {stopReason:'end_turn'};
    case 'session/close':
      if(cursor)send({method:'_x.ai/agent_host/session_ended',params:{sessionId:session.id,reason:'closed'}});
      return {};
    default: throw new Error('Unsupported fixture method');
  }
}
createInterface({input:process.stdin}).on('line',async line=>{
  const frame=JSON.parse(line);
  if(frame.id===undefined){if(frame.method==='session/cancel' && frame.params.sessionId===session?.id)cancelled?.();return;}
  try {send({id:frame.id,result:await handle(frame)});}
  catch(error){send({id:frame.id,error:{code:-32603,message:String(error.message)}});}
});
