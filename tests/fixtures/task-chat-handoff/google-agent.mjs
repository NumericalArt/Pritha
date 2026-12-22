// An offline Antigravity ACP peer. Every workspace operation goes to the real host MCP server.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {request} from 'node:http';
import {homedir} from 'node:os';
import path from 'node:path';
import {createInterface} from 'node:readline';

const state = path.join(homedir(), 'google-fixture-session.json');
const model = 'gemini-fixture-exact';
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
  assert.throws(()=>readFileSync('response.json'),e=>['EPERM','EACCES'].includes(e.code));
  assert.equal(text.includes('EXCLUDED_GOOGLE_FIXTURE'),false);
  const marker='Pritha Task Chat handoff v1\n';
  assert.equal(text.split(marker).length,2);
  const entries=JSON.parse(text.slice(text.indexOf('{"deliveryId":')).split('\n')[0]).entries;
  assert.ok(entries.some(e=>e.text==='Preserve the public API response shape with exactly one string field named "message".'));
  const listed=await mcp('tools/list',{});
  for(const name of ['read_file','edit_file','run_command'])assert.ok(listed.tools.some(t=>t.name===name));
  const before=await call('read_file',{path:'response.json'});
  assert.match(JSON.stringify(before),/codex-wip/);
  const edit={path:'response.json',expected_sha256:before.sha256,old_text:'codex-wip'};
  const rejected=await call('edit_file',{...edit,operation_id:'google-denied-edit',new_text:'declined edit'});
  assert.equal(rejected.status,'declined');
  assert.deepEqual(await call('read_file',{path:'response.json'}),before);
  const approved=await call('edit_file',{...edit,operation_id:'google-approved-edit',new_text:'codex-wip / reviewed'});
  assert.equal(approved.status,'completed');
  const cmd={operation_id:'google-verify-output',argv:['node','check-response.mjs'],timeout_ms:10000};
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
      return {protocolVersion:1,agentInfo:{name:'Antigravity ACP Server',version:'1.6.2'},authMethods:[{id:'oauth-personal',name:'Google'}],
        agentCapabilities:{loadSession:true,mcpCapabilities:{http:true},sessionCapabilities:{resume:{},close:{}}}};
    case 'session/new':
      [server]=params.mcpServers;
      session={id:randomUUID(),model:'fixture-google-default',reviewed:false};
      save();
      return {sessionId:session.id,configOptions:options()};
    case 'session/resume':
      assert.equal(params.sessionId,session.id);
      [server]=params.mcpServers;
      return {configOptions:options()};
    case 'session/set_config_option':
      assert.equal(params.configId,'google_model');
      assert.equal(params.value,model);
      session.model=params.value;
      save();
      return {configOptions:options()};
    case 'session/prompt':
      assert.equal(params.sessionId,session.id);
      if(!session.reviewed)await review(params.prompt[0].text);
      else {
        assert.match(params.prompt[0].text,/Recall the result/);
        assert.equal(params.prompt[0].text.includes('Pritha Task Chat handoff v1'),false);
      }
      send({method:'session/update',params:{sessionId:session.id,update:{sessionUpdate:'agent_message_chunk',
        content:{type:'text',text:'Google fixture observed the approved result.'}}}});
      return {stopReason:'end_turn'};
    case 'session/close': return {};
    default: throw new Error('Unsupported fixture method');
  }
}
createInterface({input:process.stdin}).on('line',async line=>{
  const frame=JSON.parse(line);
  if(frame.id===undefined)return;
  try {send({id:frame.id,result:await handle(frame)});}
  catch(error){send({id:frame.id,error:{code:-32603,message:String(error.message)}});}
});
