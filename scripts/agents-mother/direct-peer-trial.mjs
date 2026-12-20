import {readFileSync} from "node:fs";

const proof = "__PRITHA_PEER_TEXT__";
const object = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
export const hasDirectPeers = trial => Boolean(trial?.http?.some(check => check.peer_mocks !== undefined));
export function validateDirectPeer(check) {
  const mock=check.peer_mocks;
  const fail=()=>{throw Object.assign(new Error("A direct HTTP peer fixture needs a bounded response sequence and a loopback peer URL variable. Successful examples must prove they used the peer response."),{code:"factory_product_trial_invalid"});};
  if(!object(mock) || Object.keys(mock).some(key=>!["url_variable","responses"].includes(key)) ||
      !/^[A-Z][A-Z0-9_]{0,42}_PEER_URL$/.test(mock.url_variable) || /^(PRITHA|NODE|HTTP|HTTPS|ALL|NO)_/.test(mock.url_variable) ||
      !Array.isArray(mock.responses) || !mock.responses.length || mock.responses.length>5 || JSON.stringify(check.input_json).includes(proof))fail();
  for(const response of mock.responses){
    if(!object(response) || Object.keys(response).some(key=>!["method","path","status","json","delay_ms","padding_bytes"].includes(key))
      || !["POST","GET"].includes(response.method) || !/^\/[a-zA-Z0-9_/-]{1,100}$/.test(response.path) || response.path.startsWith("//")
      || !Number.isSafeInteger(response.status) || response.status<200 || response.status>599 || !object(response.json)
      || !Number.isSafeInteger(response.delay_ms??0) || (response.delay_ms??0)<0 || (response.delay_ms??0)>3500
      || !Number.isSafeInteger(response.padding_bytes??0) || (response.padding_bytes??0)<0 || (response.padding_bytes??0)>32768)fail();
  }
  if(mock.responses.reduce((sum,r)=>sum+(r.delay_ms??0),0)>7000)fail();
  if ((check.expected_status??200)===200 && (!JSON.stringify(mock.responses).includes(proof) ||
      !(JSON.stringify(check.expected_json).includes(proof) || check.model_output && JSON.stringify(check.model_output).includes(proof))))fail();
}

export function directPeerVerifier(template) {
  const insert=(anchor, replacement)=>{
    if(template.split(anchor).length!==2)throw new Error("Unrecognized product verifier template");
    template=template.replace(anchor,()=>replacement);
  };
  const helper=readFileSync(new URL("./scaffold/templates/direct-http-peer.mjs.tmpl",import.meta.url),"utf8");
  insert("const activate=check=>{",helper+"\nconst activate=original=>{const check=directExample(original);");
  insert("const run = start(first.argv, { ...process.env,", "await startDirectPeers();\n  const run = start(first.argv, { ...process.env, ...peerEnvironment,");
  insert("const result = await request(port, check);","const result = await request(port, check);\n      assertDirectPeer(check);");
  insert("  if(modelServer){modelServer.closeAllConnections();","  await stopDirectPeers();\n  if(modelServer){modelServer.closeAllConnections();");
  return template;
}
