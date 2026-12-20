import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {preflightFactoryChild} from "../scripts/agents-mother/child-model-preflight.mjs";
import {requestManagedChildModel} from "../scripts/lib/managed-child-request.mjs";
import {childProviderConfiguration} from "../scripts/lib/managed-child-configuration.mjs";

const data={childModelProvider:"openai",childModelConnection:"pritha",childModelId:"gpt-4.1",childMaxOutputTokens:256};
const configuration=childProviderConfiguration(data),input={messages:[{role:"user",content:"OK"}]};
const model="gpt-4.1-2025-04-14";
const row=(text,finish=null)=>({id:"one",model,choices:[{index:0,delta:{content:text},finish_reason:finish}]});
const frames=(items)=>items.map(item=>"data: "+(typeof item==="string"?item:JSON.stringify(item))+"\r\n\r\n").join("");
const mock=(items)=>async()=>new Response(frames(items),{headers:{"content-type":"text/event-stream"}});
test("streaming strictly identifies the provider response and reports truncation only for text",async()=>{
  const stream=policy=>({apiKey:"fixture",policy:{stream:true,...policy}});
  let ok=await requestManagedChildModel(configuration,input,{...stream({output:"json"}),fetchImpl:mock([row('{"rés'),row('ultat":1}',"stop"),{id:"one",model,choices:[],usage:{prompt_tokens:2,completion_tokens:3,total_tokens:5}},"[DONE]"])});
  assert.equal(JSON.parse(ok.content[0].text).résultat,1);assert.equal(ok.usage.totalTokens,5);
  const cut=mock([row("partial","length"),"[DONE]"]);
  ok=await requestManagedChildModel(configuration,input,{...stream({output:"text"}),fetchImpl:cut});assert.equal(ok.truncated,true);assert.equal(ok.complete,false);
  await assert.rejects(requestManagedChildModel(configuration,input,{...stream({output:"json"}),fetchImpl:cut}),{code:"provider_output_limit"});
  await assert.rejects(requestManagedChildModel(configuration,input,{...stream({}),fetchImpl:mock([row("unfinished")])}),{code:"provider_response_incomplete"});
  await assert.rejects(requestManagedChildModel(configuration,input,{...stream({}),fetchImpl:mock([{...row("x","stop"),model:"other"},"[DONE]"])}),{code:"runtime_identity_mismatch"});
});
test("preflight distinguishes missing auth, unknown models, throttling and timeouts before a build",async t=>{
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),"child-model-check-")));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const state={contractApproval:{sha256:"a".repeat(64)}},p={directory:dir};
  const observations=[];
  for(const [status,code] of [[401,"provider_pending_auth"],[404,"provider_model_unknown"],[429,"provider_rate_limited"],[504,"provider_timeout"]]){
    let count=0;const spec={budget:{observe:async(...v)=>observations.push(v)},readCredential:()=>"test-key",fetchImpl:async()=>{count++;return Response.json({error:{code:"fixture"}},{status});}};
    await assert.rejects(preflightFactoryChild(data,p,state,"test-"+status,spec),{code});
    await assert.rejects(preflightFactoryChild(data,p,state,"test-"+status,spec),{code});
    assert.equal(count,1);
  }
  assert.equal(observations.length,4);assert.ok(observations.every(v=>v[2].chargedTokens<=256 && !v[2].usageKnown));
});
test("single-agent report uses collisions across all declarations",async()=>{
  const {sharedHealthPorts}=await import("../interfaces/control-center/src/lib/control-center/fleet-health.ts");
  const shared=sharedHealthPorts([{project:"first",manifest:{health_url:"http://localhost:3116/health",local_upstream_url:"http://127.0.0.1:3116"}},
    {project:"other",manifest:{health_url:"http://[::1]:3116/health"}},{project:"neighbor",manifest:null}]);
  assert.deepEqual([...shared],[3116]);
});
