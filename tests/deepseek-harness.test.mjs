import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openAcpClient } from '../scripts/lib/acp/client.mjs';
import { readProviderCredential } from '../scripts/lib/provider-credential.mjs';
import { loadPrithaRuntimeEnv } from '../scripts/lib/env.mjs';
import { listClaudeModels, resolveClaudeModel } from '../scripts/claude/messages-client.mjs';
import { DSH_VERSION, deepSeekHarnessInstallation, deepSeekHarnessProfile } from '../scripts/deepseek-harness/profile.mjs';
import { harnessMessages } from '../scripts/deepseek-harness/messages.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

for (const live of [false,true]) test('installed DSH ACP uses Anthropic Messages for one isolated '+(live?'live':'simulated')+' turn', {
  skip: live ? process.env.PRITHA_STAGE73_LIVE_CLAUDE !== '1' : process.platform !== 'darwin', timeout: 90000
}, async t => {
  const instance = loadPrithaRuntimeEnv({root, target: {...process.env},pathOnly:!live});
  let installation;
  try { installation=deepSeekHarnessInstallation(instance); }
  catch(error) { if(live || process.env.PRITHA_REQUIRE_DSH==='1') throw error; t.skip('Install the pinned DSH runtime to run the binary trial.'); return; }
  const apiKey = live ? readProviderCredential('claude', {stateRoot: instance.stateRoot, env: instance.target}) : 'SYNTHETIC_ANTHROPIC';
  assert.ok(apiKey, 'Connect the Anthropic API account in this instance.');
  const selected = live ? resolveClaudeModel('sonnet', await listClaudeModels({apiKey})) : {id:'claude-sonnet-5-6',contextTokens:1000000};
  const model = selected.id;
  const accountId = createHash('sha256').update('claude\0' + apiKey).digest('hex');
  const profile = deepSeekHarnessProfile({installation, connectorId: 'claude', model, accountId, contextTokens:selected.contextTokens,outputTokens:256});
  const dir = mkdtempSync(path.join(tmpdir(), 'pritha-dsh-anthropic-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const cwd = path.join(dir, 'worktree');
  mkdirSync(cwd);
  const marker = 'PRITHA-' + randomUUID().slice(0,8);
  const fetchImpl = live ? undefined : async (url,init) => {
    assert.equal(url,'https://api.anthropic.com/v1/messages?beta=true');
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer SYNTHETIC_ANTHROPIC');
    const body=JSON.parse(init.body);
    assert.equal(body.model,model); assert.ok(JSON.stringify(body.messages).includes(marker)); assert.deepEqual(body.tools ?? [],[]);
    const frames=[{type:'message_start',message:{id:'local_receipt',type:'message',role:'assistant',content:[],model,
      usage:{input_tokens:22,output_tokens:0},stop_reason:null,stop_sequence:null}},
      {type:'content_block_start',index:0,content_block:{type:'text',text:''}},
      {type:'content_block_delta',index:0,delta:{type:'text_delta',text:marker}},
      {type:'content_block_stop',index:0},{type:'message_delta',delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:4}},{type:'message_stop'}];
    return new Response(frames.map(f=>'event: '+f.type+'\ndata: '+JSON.stringify(f)+'\n\n').join(''),{headers:{'content-type':'text/event-stream'}});
  };
  const messages = await harnessMessages({connectorId:'claude', apiKey, model, timeoutMs:45000, maxOutputTokens:256, maxRequests:1,fetchImpl});
  let client;
  try {
    client = await openAcpClient({root, stateRoot:path.join(dir,'state'), cwd, profile, modelId:model, modelEndpoint:messages.endpoint,
      chatId:'synthetic-anthropic-thread', segmentId:'dsh-trial', turnTimeoutMs:55000});
    const input = {turnId:'one-live-turn', phase:'text-verification', text:'Reply with this exact text only: ' + marker};
    const result = await client.prompt(input);
    assert.equal(result.stopReason,'end_turn');
    assert.equal(result.text.trim(),marker);
    assert.equal((await client.prompt(input)).replayed,true);
    const stats = messages.stats();
    assert.equal(stats.requests,1);
    assert.equal(stats.confirmed,1);
    assert.ok(stats.usage.totalTokens>0);
    t.diagnostic(JSON.stringify({harness:DSH_VERSION, provider:'Anthropic', model, requests:stats.confirmed, usage:stats.usage}));
  } finally { try { await client?.close(); } finally { await messages.close(); } }
});

for (const [mode,expected] of [['wrong-model','provider_model_identity_mismatch'],['unoffered-tool','provider_tool_identity_mismatch'],
  ['missing-receipt','provider_response_unconfirmed']]) test('DSH withholds '+mode+' and fences a repeat upstream request',async t=>{
  const model='deepseek-flash';
  const proxy=await harnessMessages({connectorId:'deepseek',apiKey:'LOCAL_ONLY',model,timeoutMs:1000,maxOutputTokens:256,
    tools:['mcp__pritha__read_file'],fetchImpl:async(url,init)=>{
      assert.equal(url,'https://api.deepseek.com/anthropic/v1/messages');
      assert.equal(new Headers(init.headers).get('x-api-key'),'LOCAL_ONLY');
      return Response.json({type:'message',role:'assistant',id:'msg_test',model:mode==='wrong-model'?'other':model,
        content:mode==='unoffered-tool'?[{type:'tool_use',id:'call',name:'mcp__pritha__read_file',input:{}}]:[{type:'text',text:'Unverified output'}],
        stop_reason:mode==='missing-receipt'?null:'end_turn',usage:{input_tokens:10,output_tokens:4}});
    }});
  t.after(()=>proxy.close());
  const post=()=>fetch(proxy.endpoint.url+'/v1/messages',{method:'POST',headers:{'content-type':'application/json','anthropic-version':'2023-06-01',
    'x-api-key':proxy.endpoint.token},body:JSON.stringify({model,max_tokens:64,messages:[{role:'user',content:'Synthetic test'}]})});
  const response=await post();
  assert.equal(response.status,502); assert.doesNotMatch(await response.text(),/Unverified output|LOCAL_ONLY/);
  assert.equal((await post()).status,409);
  assert.deepEqual(proxy.stats(),{requests:1,confirmed:0,usage:null,error:expected});
});
