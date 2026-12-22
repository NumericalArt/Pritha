// Opt-in hardware acceptance. Uses the instance's registered weights and Local
// lease, with a separate task history and admission database for this run.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,realpathSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {registerHooks} from 'node:module';
import {tmpdir} from 'node:os';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import path from 'node:path';
import {resolvePrithaRoot,resolvePrithaStateRoot} from '../../scripts/lib/paths.mjs';
import {loadPrithaRuntimeEnv} from '../../scripts/lib/env.mjs';
import {atomicWriteFile} from '../../scripts/lib/atomic-file.mjs';
import {privateStateDirectory} from '../../scripts/lib/private-state-path.mjs';
import {ProviderTaskRuntime} from '../../scripts/lib/provider-task-runtime.mjs';
import {executionChannelView} from '../../scripts/lib/execution-channel.mjs';
import {localRuntimeDirectory} from '../../scripts/openai-compatible/local-server-registry.mjs';
import {OMLX_MODEL} from '../../scripts/openai-compatible/omlx-local.mjs';
import {readLocalChildServer} from '../../scripts/openai-compatible/owned-local-server.mjs';
import {CompatibleProviderService} from '../../scripts/openai-compatible/provider-service.mjs';
import {startDirectChat} from '../../scripts/openai-compatible/direct-chat.mjs';
import {prepareProviderSandbox} from '../../scripts/lib/provider-sandbox.mjs';

test('installed oMLX reads real project files, continues in the same chat and stops on request',
  {skip:process.env.PRITHA_TEST_INSTALLED_OMLX!=='1',timeout:420000},async t=>{
  const root=resolvePrithaRoot();
  loadPrithaRuntimeEnv({root,pathOnly:true});
  const stateRoot=resolvePrithaStateRoot({root}), base=localRuntimeDirectory({root,stateRoot});
  const validation=privateStateDirectory(stateRoot,path.join(base,'validation','omlx-task-chat'));
  const privateRoot=mkdtempSync(path.join(validation,'run-'));
  const service=new CompatibleProviderService({root,stateRoot,privateRoot,connectorId:'local'});
  const primary=readLocalChildServer({root,stateRoot});
  const preset={baseUrl:primary.endpoint,modelId:primary.model.id,reasoningEffort:'default',timeoutMs:150000,sandbox:'read-only'};
  const transport='chat-completions-tools';
  const report={createdAt:new Date().toISOString(),mode:'read-only',model:OMLX_MODEL,transport,primary:primary.model.id,turns:[]};
  const save=()=>atomicWriteFile(path.join(privateRoot,'evidence.json'),JSON.stringify(report,null,2)+'\n');
  t.diagnostic('Private acceptance receipt: '+path.join(privateRoot,'evidence.json'));
  const hook=registerHooks({resolve(id,context,next){
    return next(id==='./normalize' && context.parentURL?.endsWith('/normalize-cli.ts')?'./normalize.ts':id,context);
  }});
  let normalizer;
  try {normalizer=await import('../../interfaces/control-center/src/lib/codex-chat/normalize-cli.ts');}
  finally {hook.deregister();}
  let current;
  const runtime=new ProviderTaskRuntime({
    root,stateRoot,privateRoot,executionDirectory:path.join(privateRoot,'execution'),connectorId:'local',
    configuration:()=>preset,resolveConfiguration:p=>service.pinConfiguration(p),
    preflight:async binding=>(await service.require(binding.executionConfig)).capabilities,
    launch:async options=>{
      const turn=current;
      const run=await startDirectChat({...options,connectorId:'local'});
      return {...run,completion:run.completion.then(result=>{
        Object.assign(turn,{processTreeExited:result.processTreeExited,session:result.sessionId,usage:result.usage,error:result.errorCode});
        return result;
      })};
    },
    onProviderRequest:(_binding,_attempt,event)=>current.requests.push({path:event.path,status:event.status,usage:event.usage,error:event.error?.code}),
    normalizeEvent:(attempt,event,binding)=>{
      const item=normalizer.normalizeCliItem(attempt.chat+':'+attempt.turnId,event.item,binding.workspacePath,new Date().toISOString());
      if(event.type==='item.completed' && event.item.type==='mcp_tool_call'){
        const value=JSON.parse(event.item.result.content[0].text);
        current.tools.push({name:event.item.tool,path:event.item.arguments.path,status:event.item.status,sha256:value.sha256,bytes:Buffer.byteLength(value.text || '')});
      }
      if(event.type==='item.completed' && event.item.phase==='final_answer')current.answer=event.item.text;
      return item?{item,originalText:normalizer.cliItemOriginalText(event.item,item)}:null;
    },
  });
  t.after(async()=>{await runtime.dispose();save();});
  assert.equal(runtime.execution.file,path.join(privateRoot,'execution','execution.sqlite'));
  runtime.execution.setAdmission(true,1);
  const catalog=await service.require({...preset,transport});
  report.picker=catalog.models.map(x=>x.id);
  assert(report.picker.includes(OMLX_MODEL));
  assert(report.picker.includes(primary.model.id));
  const {binding}=await runtime.create({clientThreadId:randomUUID(),source:'chat',title:'Local model audit',workspace:{mode:'read-only'},settings:{modelId:OMLX_MODEL},transport});
  const chat=binding.chatId;
  report.chat=chat;report.identity=binding.executionConfig.directConnection;
  const firstFile='scripts/openai-compatible/omlx-local.mjs', secondFile='scripts/openai-compatible/direct-chat.mjs';
  const revision='b2ba2a33a33b9885ec2795ad418bcf54735499d1';
  const sleep=()=>new Promise(resolve=>setTimeout(resolve,200));
  async function turn(prompt,interrupt=false){
    current={prompt,tools:[],requests:[]};report.turns.push(current);
    const started=await runtime.start(chat,{clientMessageId:randomUUID(),input:[{type:'text',text:prompt}]});
    const id=started.accepted.turn.turnId,deadline=Date.now()+155000;
    if(interrupt){
      const ownerReady=()=>{
        if(executionChannelView(runtime.execution,'provider-control:'+chat)?.turnId!==id)return false;
        try{return JSON.parse(readFileSync(path.join(base,'active.json'),'utf8')).model?.id===OMLX_MODEL;}
        catch{return false;}
      };
      while(!ownerReady() && Date.now()<deadline)await sleep();
      assert(ownerReady(),'The task must own a running model and publish its Stop control');
      await runtime.control(chat,{action:'interrupt',expectedTurnId:id,clientMessageId:randomUUID()});
    }
    let status;
    do {await sleep();status=runtime.registry.turn(chat,id);}
    while(!['completed','interrupted','failed'].includes(status.status) && Date.now()<deadline);
    current.status=status.status;current.hasActiveLease=existsSync(path.join(base,'active.json'));save();
    assert.equal(status.status,interrupt?'interrupted':'completed',status.error?.code);
    assert.equal(current.processTreeExited,true);
    assert.equal(current.hasActiveLease,false);
    return current;
  }
  function verifyTool(observed,file){
    assert(observed.tools.some(t=>t.name==='read_file' && t.path===file && t.status==='completed' && t.bytes>0));
    assert(observed.requests.length>=2 && observed.requests.every(r=>r.path==='/v1/chat/completions' && r.status===200 && !r.error));
    assert(observed.answer?.includes(revision));
  }
  const first=await turn('Read '+firstFile+' using read_file. Report the exact pinned 40-character snapshot revision and the memory guard argument. Answer in one line.');
  verifyTool(first,firstFile);assert.match(first.answer,/balanced/i);
  const second=await turn('Continue the audit. Keep the snapshot revision from your previous answer. Now use read_file on '+secondFile+' and report MAX_TOOL_STEPS. Return that revision and the number.');
  verifyTool(second,secondFile);assert.match(second.answer,/\b8\b/);assert.equal(second.session,first.session);
  assert(!second.tools.some(t=>t.path===firstFile));
  await turn('Read '+firstFile+' and summarize the model configuration.',true);
  report.passed=true;
});

test('oMLX Metal compute retains host file, credential and network isolation',
  {skip:process.env.PRITHA_TEST_INSTALLED_OMLX!=='1',timeout:30000},async t=>{
  const root=resolvePrithaRoot();
  loadPrithaRuntimeEnv({root,pathOnly:true});
  const stateRoot=resolvePrithaStateRoot({root}), config=readLocalChildServer({root,stateRoot},OMLX_MODEL);
  const dir=realpathSync(mkdtempSync(path.join(tmpdir(),'omlx-boundary-')));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const scratch=path.join(dir,'scratch'), model=path.join(dir,'weights'), privateRoot=path.join(dir,'state');
  for(const entry of [scratch,model,privateRoot])mkdirSync(entry,{mode:0o700});
  const canary=path.join(dir,'private-canary'), sample=path.join(model,'sample');
  writeFileSync(canary,'private');writeFileSync(sample,'weights');
  let hits=0;
  const foreign=createServer(socket=>{hits++;socket.end();});
  foreign.listen(0,'127.0.0.1');await once(foreign,'listening');t.after(()=>new Promise(resolve=>foreign.close(resolve)));
  const own=createServer();own.listen(0,'127.0.0.1');await once(own,'listening');
  const port=own.address().port;await new Promise(resolve=>own.close(resolve));
  const program=`import os, sys, json, socket, errno
from pathlib import Path
import mlx.core as mx
def denied(action):
    try:
        action()
        return False
    except OSError as e:
        return e.errno in (errno.EPERM, errno.EACCES)
sample = Path(sys.argv[2])
with socket.socket() as listener:
    listener.bind(('127.0.0.1', int(sys.argv[4])))
    listener.listen()
    result = dict(own_port=True, gpu=mx.metal.is_available(), sum=int(mx.sum(mx.array([2,3])).item()),
        readable=sample.read_text(), protected=denied(lambda: Path(sys.argv[1]).read_text()),
        immutable=denied(lambda: sample.open('r+')),
        foreign=denied(lambda: socket.create_connection(('127.0.0.1', int(sys.argv[3])), 1)),
        remote=denied(lambda: socket.create_connection(('192.0.2.1', 80), 1)),
        credentials=[k for k in os.environ if k.endswith(('API_KEY','TOKEN','PASSWORD'))])
    print(json.dumps(result))`;
  const bundle=config.readRoots[0], readRoots=[bundle,model];
  const plan=prepareProviderSandbox({root,stateRoot:privateRoot,privateRoot,command:path.join(bundle,'Contents','MacOS','omlx-cluster-python'),
    args:['-c',program,canary,sample,String(foreign.address().port),String(port)],cwd:scratch,temporary:scratch,
    readRoots,readOnlyRoots:readRoots,loopbackPorts:[port],runtime:'omlx-metal'});
  const {stdout}=await promisify(execFile)(plan.command,plan.args,{cwd:scratch,env:{PATH:'/usr/bin:/bin',HOME:scratch,TMPDIR:scratch,HF_HUB_OFFLINE:'1'},timeout:25000});
  assert.deepEqual(JSON.parse(stdout.trim()),{own_port:true,gpu:true,sum:5,readable:'weights',protected:true,immutable:true,foreign:true,remote:true,credentials:[]});
  assert.equal(hits,0);assert.equal(readFileSync(sample,'utf8'),'weights');
});
