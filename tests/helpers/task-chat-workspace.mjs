import path from 'node:path';
import {CodexChatGateway,load} from './task-chat-gateway.mjs';
import {fixtureModules} from './native-chat-gateway.mjs';
import {apiRequirement,createHandoffFixture} from './task-chat-handoff.mjs';
import {ProviderThreadRouting} from '../../scripts/lib/provider-thread-routing.mjs';
import * as conversations from '../../scripts/lib/task-conversations.mjs';
import * as provider from '../../scripts/lib/provider-task-runtime.mjs';
import * as channel from '../../scripts/lib/execution-channel.mjs';
import * as factory from '../../scripts/lib/provider-factory-control.mjs';
import * as voice from '../../scripts/lib/provider-voice-task-backend.mjs';

const {ExternalChatGateway} = load('external-gateway',{
  '../../../../../scripts/lib/task-conversations.mjs': conversations,
  '../../../../../scripts/lib/provider-task-runtime.mjs': provider,
  '../../../../../scripts/lib/execution-channel.mjs': channel,
  '../../../../../scripts/lib/provider-factory-control.mjs': factory,
  '../../../../../scripts/lib/provider-voice-task-backend.mjs': voice,
});
const normalize = load('normalize-cli',{'./normalize':load('normalize')});

export async function workspaceHost(t,chat,nativeModelId='codex-fixture',retainedParent) {
  const cleanup = [];
  const f = createHandoffFixture({after:fn=>cleanup.push(fn)},retainedParent);
  const stateRoot = path.join(f.directory,'state');
  const modules = await fixtureModules({root:f.source,state:stateRoot});
  const {CodexChatGateway:Native} = await modules.load('gateway');
  const native = new Native();
  const execution = native.store.execution;
  const workspace = execution.getIntent('task-workspace:' + f.threadId).workspace;
  const binding = {chatId:chat,clientThreadId:f.threadId,createHash:'fixture',nativeThreadId:f.sessions.codex,
    providerId:'desktop_bundled',connectorId:'codex',stateIdentityHash:'storage-v2:fixture',modelId:nativeModelId,
    workspace,sandbox:'workspace-write',group:'my_chats',origin:'chat',continuationEnabled:true,title:'Fixture task',
    createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z',lastStatus:'idle',messageReceipts:{},taskLinks:[]};
  await native.store.putCreatedBinding(binding);
  const rpcThread = {id:f.sessions.codex,cwd:f.worktree,model:binding.modelId,status:'idle',turns:[
    {id:'turn1',status:'completed',startedAt:1700000000,completedAt:1700000001,items:[
      {id:'user1',type:'userMessage',content:[{type:'text',text:apiRequirement}]},
      {id:'assistant1',type:'agentMessage',text:'Edited response.json.'},
    ]},
  ]};
  const resumed = [];
  native.runtime = {
    provider:async()=>({view:{availability:'ready',stateIdentityHash:binding.stateIdentityHash,protocol:'app_server',capabilities:{historyPagination:false}}}),
    readThread:async()=>({thread:rpcThread}), historyRequest:async()=>({thread:rpcThread}),
    connection:async()=>({ensureThreadLoaded:async(id,cwd)=>{resumed.push([id,cwd]);return rpcThread.model;}}),dispose:async()=>{},
  };
  const routes = new ProviderThreadRouting({stateRoot,directory:path.join(stateRoot,'routing')});
  const store = new conversations.TaskConversations({stateRoot,file:path.join(stateRoot,'conversations','history.sqlite')});
  let gateway;
  t.after(async()=>{
    try{
      if(gateway)await gateway.dispose();
      else {
        try { await native.dispose(); }
        finally { store.close(); routes.close(); }
      }
    }
    finally{native.store.close();modules.cleanup();for(const fn of cleanup)fn();}
  });
  const host={f,stateRoot,store,native,execution,binding,rpcThread,resumed,modules};
  function connect(backends,defaultConnector) {
    gateway=new CodexChatGateway([{connectorId:'codex',backend:native,listThreads:query=>native.listThreads(query)},
      ...backends.map(([connectorId,backend])=>({connectorId,backend,listThreads:backend.listThreads}))],()=>defaultConnector,routes,store);
    return gateway;
  }
  return {...host,connect};
}

export function workspaceBackend(h,connectorId,options,health) {
  return new ExternalChatGateway(h.native.attachments,{connectorId,root:h.f.source,stateRoot:h.stateRoot,
    privateRoot:path.join(h.stateRoot,'private','task-chat'),executionDirectory:path.join(h.stateRoot,'codex-chat','execution'),
    normalizeEvent:(attempt,event,b)=>{
      const item=normalize.normalizeCliItem(attempt.chat+':'+attempt.turnId,event.item,b.workspacePath,new Date().toISOString());
      return item?{item,originalText:normalize.cliItemOriginalText(event.item,item)}:null;
    },...options},health);
}
