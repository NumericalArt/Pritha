import { readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import ts from "../../interfaces/control-center/node_modules/typescript/lib/typescript.js";
import * as subject from "../../scripts/lib/chat-subject.mjs";
import * as profile from "../../scripts/lib/provider-profile.mjs";
import * as taskConversations from "../../scripts/lib/task-conversations.mjs";
import * as historyStore from "../../scripts/neuraldeep/chat-history-store.mjs";
const require = createRequire(import.meta.url);
export class GatewayError extends Error {
  constructor(code, message, status, retryable = false, details) { super(message); Object.assign(this, {code,status,retryable,details}); }
}
export function load(name, dependencies = {}, compilerOptions = {}) {
  const source=readFileSync(`interfaces/control-center/src/lib/codex-chat/${name}.ts`,"utf8");
  const output=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,...compilerOptions}}).outputText;
  const module={exports:{}};
  new Function("require","module","exports",output)(id=>{
    if(Object.hasOwn(dependencies,id))return dependencies[id];
    if(id==="../settings/provider-profile")return profile;
    if(id.startsWith("node:"))return require(id);
    if(id==="./native-gateway")return {CodexChatGatewayError:GatewayError};
    throw new Error(`Unexpected driver test dependency: ${id}`);
  },module,module.exports);
  return module.exports;
}
export const pages=load("provider-thread-pages"),activity=load("provider-activity");
const dependencies={
  "../../../../../scripts/lib/task-conversations.mjs":taskConversations,
  "../../../../../scripts/neuraldeep/chat-history-store.mjs":historyStore,
};
const history=load("conversation-history",dependencies);
const runtime=load("conversation-runtime",{...dependencies,"./conversation-history":history,"../settings/provider-profile":profile,
  "../../../../../scripts/lib/task-branch-workspace.mjs":await import('../../scripts/lib/task-branch-workspace.mjs'),
  "../../../../../scripts/lib/task-workspace.mjs":await import('../../scripts/lib/task-workspace.mjs')});
export class FakeRoutes {
  constructor(){this.rows=new Map();}
  resolve(input,choose){if(!this.rows.has(input.clientThreadId))this.rows.set(input.clientThreadId,choose());return this.rows.get(input.clientThreadId);}
  withBindings(_keys,_exclusive,work){return work();}
  close(){}
}
const fixtureSettings=()=>({activeConnectorId:"codex",providerPresets:Object.fromEntries(profile.PROVIDER_CONNECTOR_IDS.map(id=>[id,{...profile.defaultProviderPreset(id),modelId:`${id}-model`}]))});
export function gatewayWithSettings(getProviderSettings) { return load("gateway",{
  '../../../../../scripts/lib/chat-subject.mjs':subject,
  "./drivers/codex-app-server-driver":{},"./drivers/neuraldeep-driver":{},"./drivers/claude-driver":{},"./drivers/compatible-driver":{},"./drivers/google-driver":{},"./drivers/native-acp-driver":{},"../settings/provider-profile":profile,
  "../settings/provider-settings-server":{getProviderSettings},
  "./conversation-runtime":runtime,"./conversation-history":history,
  "../../../../../scripts/lib/task-conversations.mjs":taskConversations,
  "./provider-thread-pages":pages,"./provider-activity":activity,
  "../../../../../scripts/lib/provider-thread-routing.mjs":{ProviderThreadRouting:FakeRoutes,ProviderRouteError:class extends Error{}},
  "../pritha-paths":{resolvePrithaStateRoot:()=>"fixture",resolvePrithaStatePath:(...parts)=>path.join("fixture",...parts)},
}).CodexChatGateway; }
export const CodexChatGateway=gatewayWithSettings(fixtureSettings);

// Run the actual Next route handlers against an isolated gateway instance.
export async function threadRoutes(gateway, chat, nativeModules) {
  const native=await nativeModules.load('gateway');
  // The transpiled facade and the native test runtime have separate module graphs.
  class FixtureGatewayError extends native.CodexChatGatewayError {
    static [Symbol.hasInstance](error){return error instanceof native.CodexChatGatewayError || error instanceof GatewayError;}
  }
  const http=load('http',{
    './gateway':{...native,CodexChatGatewayError:FixtureGatewayError},'./attachment-store':await nativeModules.load('attachment-store'),'./history-reader':await nativeModules.load('history-reader'),
    '../settings/provider-profile':profile,'../../../../../scripts/lib/chat-subject.mjs':subject,
    '../../../../../scripts/neuraldeep/chat-history-store.mjs':historyStore,
    '../../../../../scripts/lib/provider-thread-routing.mjs':await import('../../scripts/lib/provider-thread-routing.mjs'),
    '../../../../../scripts/lib/provider-task-runtime.mjs':await import('../../scripts/lib/provider-task-runtime.mjs'),
    '../../../../../scripts/lib/execution-coordinator.mjs':await import('../../scripts/lib/execution-coordinator.mjs'),
    '../../../../../scripts/agents-mother/factory-budget.mjs':await import('../../scripts/agents-mother/factory-budget.mjs'),
  });
  const deps={'@/lib/codex-chat/http':http,'@/lib/codex-chat/gateway':{...native,getCodexChatGateway:()=>gateway}};
  const base='../../app/api/codex-chat/v1/threads/[chatId]';
  const thread=load(base+'/route',deps), turns=load(base+'/turns/route',deps);
  const queue=load(base+'/queue/route',deps), requests=load(base+'/requests/route',deps);
  const transitions=load('../../app/api/task-chat/v2/threads/[chatId]/transitions/[operation]/route',deps);
  const messages=load('../../app/api/task-chat/v2/threads/[chatId]/messages/[clientMessageId]/route',deps);
  const url='http://fixture.invalid/api/codex-chat/v1/threads/'+chat, params={params:Promise.resolve({chatId:chat})};
  function post(path,handler,input){
    return handler.POST(new Request(url+'/'+path,{method:'POST',
      headers:{'Content-Type':'application/json','Idempotency-Key':input.clientMessageId},body:JSON.stringify(input)}),params);
  }
  return {
    messageReceipt:async clientMessageId=>{
      const request=new Request('http://fixture.invalid/api/task-chat/v2/threads/'+chat+'/messages/'+encodeURIComponent(clientMessageId));
      const response=await messages.GET(request,{params:Promise.resolve({chatId:chat,clientMessageId})});
      return {status:response.status,...await response.json()};
    },
    transition:async(operation,input,query='')=>{
      const request=new Request('http://fixture.invalid/api/task-chat/v2/threads/'+chat+'/transitions/'+operation+query,
        input?{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':input.id},body:JSON.stringify(input)}:undefined);
      const response=await transitions[input?'POST':'GET'](request,{params:Promise.resolve({chatId:chat,operation})});
      return {status:response.status,...await response.json()};
    },
    detail:async()=>(await thread.GET(new Request(url),params)).json(),
    page:async()=>(await turns.GET(new Request(url+'/turns'),params)).json(),
    post:input=>post('turns',turns,input),
    enqueue:input=>post('queue',queue,input),
    answer:input=>post('requests',requests,input),
  };
}
