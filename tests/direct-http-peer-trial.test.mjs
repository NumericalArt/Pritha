import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {spawnSync} from "node:child_process";
import {productTrialVerifier,firstUseExamples} from "../scripts/agents-mother/factory-product-trial.mjs";

const data={text:"",coreFunctions:[],criticalWorkflows:[],agentName:"Trip fixture",runtimeFamily:"api",primaryInterface:"api",secondaryInterfaces:"none",memoryModel:"none",toolSystem:"none",skillNeeds:"none",telegramMode:"none",serviceMode:"process",proactiveMode:"none",autostart:"disabled",envExampleVariables:"TRIP_PORT=3141",childModelProvider:"none",outcomeApprovalPolicy:"request-delegated-local-v1"};
const marker="__PRITHA_PEER_TEXT__",peerName="__PRITHA_DIRECT_PEER_NAME__";
const check={argv:["node","scripts/server.mjs"],port_variable:"TRIP_PORT",path:"/run",input_json:{peer:peerName},covers:["F001"],
  peer_mocks:{url_variable:"TRIP_PEER_URL",responses:[
    {method:"GET",path:"/first",status:200,json:{answer:marker,peer:peerName},delay_ms:2150,padding_bytes:16384},
    {method:"GET",path:"/second",status:503,json:{reason:"unavailable"}}]},
  expected_json:{first:marker,second:"unavailable"}};
const server=String.raw`import http from "node:http";
http.createServer(async(req,res)=>{
  try{
    let body="";for await(const text of req)body+=text;
    const {peer}=JSON.parse(body),get=async name=>(await fetch(process.env.TRIP_PEER_URL+"/"+name,{signal:AbortSignal.timeout(DEADLINE)})).json();
    const [first,second]=CALLS;
    if(first.peer!==peer)throw Error();
    res.end(JSON.stringify({first:first.answer,second:second.reason}));
  }catch{res.writeHead(503);res.end("{}");}
}).listen(Number(process.env.TRIP_PORT),"127.0.0.1");`;
test("direct HTTP peer trials prove serial segment calls, changing identities, delays, large replies and fallback", {timeout:30000},t=>{
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),"direct-peer-")));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.mkdirSync(path.join(dir,"scripts"));fs.mkdirSync(path.join(dir,"verification"));
  const trial={http:[check]};
  const content=productTrialVerifier(trial,data);fs.writeFileSync(path.join(dir,"verification/product.mjs"),content);
  fs.writeFileSync(path.join(dir,"README.md"),Object.values(firstUseExamples(trial,data)).join("\n"));
  const run=(deadline,calls)=>{
    fs.writeFileSync(path.join(dir,"scripts/server.mjs"),server.replace("DEADLINE",deadline).replace("CALLS",calls));
    return spawnSync(process.execPath,["verification/product.mjs"],{cwd:dir,env:{PATH:process.env.PATH},encoding:"utf8",timeout:12000});
  };
  const serial='[await get("first"),await get("second")]';
  const ok=run("6000",serial);assert.equal(ok.status,0,ok.stderr);
  assert.notEqual(run("750",serial).status,0);
  assert.notEqual(run("6000",'await Promise.all([get("first"),get("second")])').status,0);
  const unsafe=structuredClone(trial);unsafe.http[0].peer_mocks.url_variable="NODE_OPTIONS";
  assert.throws(()=>productTrialVerifier(unsafe,data),{code:"factory_product_trial_invalid"});
});
