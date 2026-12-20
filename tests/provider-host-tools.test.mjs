import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync,mkdirSync,writeFileSync,readFileSync,statSync,chmodSync,symlinkSync,linkSync,rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ProviderHostTools } from '../scripts/lib/provider-host-tools.mjs';
import { ExecutionCoordinator } from '../scripts/lib/execution-coordinator.mjs';
import { providerProcessTreesExited } from '../scripts/lib/provider-process-proof.mjs';

const root=fileURLToPath(new URL('../',import.meta.url)),hash=value=>createHash('sha256').update(value).digest('hex'),result=value=>JSON.parse(value.content[0].text);
function fixture(t,options={}){
  const directory=mkdtempSync(path.join(os.tmpdir(),'pritha-host-tools-')),cwd=path.join(directory,'workspace'),stateRoot=path.join(directory,'state');mkdirSync(cwd);mkdirSync(stateRoot);
  const coordinator=new ExecutionCoordinator({stateRoot}),lease=coordinator.claim(['fixture-resource'],'fixture-owner',{kind:'turn',capacity:4}),controller=new AbortController(),proofs=[];
  const tools=new ProviderHostTools({root,cwd,stateRoot,privateRoot:path.join(stateRoot,'claude'),connectorId:'claude',coordinator,lease,chatId:'chat_fixture',turnId:'turn_fixture',signal:controller.signal,sandbox:'workspace-write',approve:async()=>({decision:'accept'}),onProcessEvidence:(id,proof)=>proofs.push({id,proof}),...options});
  t.after(async()=>{controller.abort();await tools.close();lease.release();coordinator.close();rmSync(directory,{recursive:true,force:true});});return {tools,cwd,stateRoot,coordinator,controller,proofs};
}
test('host files require exact approval and version; receipt replays without rewriting or asking again',async t=>{
  let approvals=0;const f=fixture(t,{approve:async()=>{approvals++;return {decision:'accept'};}}),file=path.join(f.cwd,'code.sh');writeFileSync(file,'old');chmodSync(file,0o755);
  assert.equal(result(await f.tools.call('read_file',{path:'code.sh'})).sha256,hash('old'));
  const input={operation_id:'write_fixture_001',path:'code.sh',expected_sha256:hash('old'),content:'new'};
  const results=await Promise.all([f.tools.call('write_file',input),f.tools.call('write_file',input)]);assert.ok(results.every(row=>result(row).status==='completed'));
  assert.equal(approvals,1);assert.equal(readFileSync(file,'utf8'),'new');assert.equal(statSync(file).mode&0o777,0o755);
  writeFileSync(file,'changed later');await f.tools.call('write_file',input);assert.equal(readFileSync(file,'utf8'),'changed later');assert.equal(approvals,1);
  await assert.rejects(f.tools.call('write_file',{...input,content:'different'}),{code:'idempotency_conflict'});
  await assert.rejects(f.tools.call('write_file',{...input,operation_id:'write_fixture_002'}),{code:'provider_tool_file_changed'});
});
test('host writes and edits preserve existing permission bits with umask 077', {skip: process.platform === 'win32'}, async t => {
  const {tools, cwd} = fixture(t);
  const file = path.join(cwd, 'tool.sh');
  const previousMask = process.umask(0o077);
  t.after(() => process.umask(previousMask));

  const create = await tools.call('write_file', {
    operation_id: 'create_mode_fixture', path: 'tool.sh', expected_sha256: null, content: 'original',
  });
  assert.equal(result(create).status, 'completed');
  assert.equal(statSync(file).mode & 0o777, 0o600);

  chmodSync(file, 0o755);
  const rewrite = await tools.call('write_file', {
    operation_id: 'rewrite_mode_fixture', path: 'tool.sh', expected_sha256: hash('original'), content: 'updated',
  });
  assert.equal(result(rewrite).status, 'completed');
  assert.equal(statSync(file).mode & 0o777, 0o755);

  chmodSync(file, 0o750);
  const edit = await tools.call('edit_file', {
    operation_id: 'edit_mode_fixture', path: 'tool.sh', expected_sha256: hash('updated'),
    old_text: 'updated', new_text: 'edited',
  });
  assert.equal(result(edit).status, 'completed');
  assert.equal(readFileSync(file, 'utf8'), 'edited');
  assert.equal(statSync(file).mode & 0o777, 0o750);
});
test('declined writes, read-only policy, secret paths, traversal and links have no side effect',async t=>{
  const f=fixture(t,{approve:async()=>({decision:'decline'})}),input={operation_id:'write_fixture_001',path:'new.txt',expected_sha256:null,content:'new'};
  assert.equal(result(await f.tools.call('write_file',input)).status,'declined');assert.throws(()=>readFileSync(path.join(f.cwd,'new.txt')),{code:'ENOENT'});
  writeFileSync(path.join(f.cwd,'.env'),'PRIVATE');symlinkSync(f.stateRoot,path.join(f.cwd,'escape'));
  for(const relative of ['.env','../state/file','escape/file','/etc/passwd'])await assert.rejects(f.tools.call('read_file',{path:relative}),{code:'provider_tool_path_denied'});
  const names=result(await f.tools.call('list_files',{path:'.'})).files;assert.deepEqual(names,[]);
  f.tools.options.sandbox='read-only';await assert.rejects(f.tools.call('write_file',{...input,operation_id:'write_fixture_002'}),{code:'provider_tool_write_denied'});
});
test('file changes during operator review invalidate that exact proposed write',async t=>{
  const f=fixture(t);const file=path.join(f.cwd,'file');writeFileSync(file,'old');f.tools.options.approve=async()=>{writeFileSync(file,'concurrent');return {decision:'accept'};};
  const response=result(await f.tools.call('write_file',{operation_id:'write_fixture_001',path:'file',expected_sha256:hash('old'),content:'new'}));
  assert.equal(response.status,'failed');assert.equal(response.text,'provider_tool_file_changed');assert.equal(readFileSync(file,'utf8'),'concurrent');
});
test('workspace absolute paths support builder reads and edits without widening filesystem authority',async t=>{
  const f=fixture(t),file=path.join(f.cwd,'server.mjs');writeFileSync(file,'stub');
  assert.equal(result(await f.tools.call('read_file',{path:file})).sha256,hash('stub'));
  assert.equal(result(await f.tools.call('read_file',{path:path.join(f.tools.cwd,'server.mjs')})).sha256,hash('stub'));
  assert.ok(result(await f.tools.call('list_files',{path:f.cwd})).files.length);
  assert.equal(result(await f.tools.call('edit_file',{operation_id:'absolute_edit_01',path:file,expected_sha256:hash('stub'),old_text:'stub',new_text:'implemented'})).status,'completed');
  const newFile=path.join(f.cwd,'new.mjs');
  const write={operation_id:'absolute_write_01',path:newFile,expected_sha256:null,content:'new'};
  assert.equal(result(await f.tools.call('write_file',write)).status,'completed');
  writeFileSync(path.join(f.cwd,'.env'),'private');symlinkSync(f.stateRoot,path.join(f.cwd,'escape'));linkSync(newFile,path.join(f.cwd,'linked'));
  for(const candidate of [f.cwd+'-sibling/file',f.cwd+'/../workspace/server.mjs',path.join(f.cwd,'.env'),path.join(f.cwd,'escape/file'),path.join(f.cwd,'linked')]){
    await assert.rejects(f.tools.call('read_file',{path:candidate}),{code:'provider_tool_path_denied'});
  }
  const protectedTools=new ProviderHostTools({...f.tools.options,protectedPaths:['server.mjs']});t.after(()=>protectedTools.close());
  await assert.rejects(protectedTools.call('write_file',{...write,operation_id:'absolute_write_02',path:file,expected_sha256:hash('implemented')}),{code:'provider_protected_trial_input'});
  f.tools.options.sandbox='read-only';
  await assert.rejects(f.tools.call('write_file',{...write,operation_id:'absolute_write_03'}),{code:'provider_tool_write_denied'});
  assert.equal(readFileSync(file,'utf8'),'implemented');
});
test('bounded exact edits support large files and refuse ambiguous matches and protected verifier writes',async t=>{
  const f=fixture(t),content='prefix\n'+'large content\n'.repeat(6000)+'unique END\n';writeFileSync(path.join(f.cwd,'large.txt'),content);writeFileSync(path.join(f.cwd,'verify.mjs'),'immutable');
  const protectedTools=new ProviderHostTools({...f.tools.options,protectedPaths:['verify.mjs']});t.after(()=>protectedTools.close());
  const edit={operation_id:'edit_fixture_001',path:'large.txt',expected_sha256:hash(content),old_text:'unique END',new_text:'changed END'};
  assert.equal(result(await protectedTools.call('edit_file',edit)).status,'completed');assert.equal(readFileSync(path.join(f.cwd,'large.txt'),'utf8'),content.replace('unique END','changed END'));
  await assert.rejects(protectedTools.call('edit_file',{...edit,operation_id:'edit_fixture_002',expected_sha256:hash(content.replace('unique END','changed END')),old_text:'large content'}),{code:'provider_tool_edit_ambiguous'});
  await assert.rejects(protectedTools.call('write_file',{operation_id:'write_fixture_001',path:'verify.mjs',expected_sha256:hash('immutable'),content:'weakened'}),{code:'provider_protected_trial_input'});
});
test('approved command runs in owned OS sandbox; Stop terminates its tree and long output stays retrievable',{skip:process.platform!=='darwin',timeout:30000},async t=>{
  const f=fixture(t);const out=await f.tools.call('run_command',{operation_id:'command_fixture_001',argv:[process.execPath,'-e','process.stdout.write("x".repeat(20000))']});
  assert.equal(result(out).status,'completed',JSON.stringify(out));assert.equal(result(out).nextOffset,16000);assert.equal(result(await f.tools.call('read_result',{operation_id:'command_fixture_001',offset:16000})).text.length,4000);assert.ok(f.proofs.length);
  const pending=f.tools.call('run_command',{operation_id:'command_fixture_002',argv:[process.execPath,'-e','setInterval(()=>{},1000)']});
  for(let i=0;i<100 && !f.proofs.some(row=>row.id==='command_fixture_002');i++)await new Promise(resolve=>setTimeout(resolve,20));
  f.controller.abort();assert.equal(result(await pending).status,'failed');assert.equal((await f.tools.close()).processTreeExited,true);
});
test('a composite process proof requires every tree and rejects missing CLI or unknown coverage',()=>{
  const cli={version:1,session:5,escaped:[],coverage:'observed'},tool={version:1,session:6,escaped:[],coverage:'observed'},proof={kind:'provider-process-set',version:1,trees:[{id:'cli',evidence:cli},{id:'tool_001',evidence:tool}]};
  assert.equal(providerProcessTreesExited(proof,[]),true);assert.equal(providerProcessTreesExited(proof,[{session:6,state:'S'}]),false);
  assert.equal(providerProcessTreesExited({...proof,trees:proof.trees.slice(1)},[]),false);assert.equal(providerProcessTreesExited({...proof,trees:[{id:'cli',evidence:{...cli,coverage:'unknown'}}]},[]),false);
});

test('public env examples are editable with exact approval; actual credentials and example directories remain denied',async t=>{
  let approvals=0;const f=fixture(t,{approve:async()=>{approvals++;return {decision:'accept'};}}),file=path.join(f.cwd,'.env.example'),before='AGENT_NAME=demo\nLOG_LEVEL=info\n';
  writeFileSync(file,before);
  assert.equal(result(await f.tools.call('read_file',{path:'.env.example'})).sha256,hash(before));
  const edit={operation_id:'public_example_001',path:'.env.example',expected_sha256:hash(before),content:'# No configuration required.\n'};
  assert.equal(result(await f.tools.call('write_file',edit)).status,'completed');assert.equal(approvals,1);
  const secret='API_KEY=synthetic-private-value\n';writeFileSync(file,secret);
  await assert.rejects(f.tools.call('read_file',{path:'.env.example'}),{code:'provider_tool_path_denied'});
  await assert.rejects(f.tools.call('write_file',{...edit,operation_id:'public_example_002',expected_sha256:hash(secret)}),{code:'provider_tool_path_denied'});
  writeFileSync(file,before);
  await assert.rejects(f.tools.call('write_file',{...edit,operation_id:'public_example_003',content:secret}),{code:'provider_tool_path_denied'});
  assert.equal(approvals,1);assert.equal(readFileSync(file,'utf8'),before);
  for(const name of ['.env','.env.local','.env.example.bak','.ENV.EXAMPLE']){
    writeFileSync(path.join(f.cwd,name),'private');await assert.rejects(f.tools.call('read_file',{path:name}),{code:'provider_tool_path_denied'});
  }
  rmSync(file);mkdirSync(file);writeFileSync(path.join(file,'nested'),'private');
  for(const input of [{path:'.env.example/nested'},{path:'.env.example',length:10}])await assert.rejects(f.tools.call('read_file',input),{code:'provider_tool_path_denied'});
  await assert.rejects(f.tools.call('list_files',{path:'.env.example'}),{code:'provider_tool_path_denied'});
  rmSync(file,{recursive:true});symlinkSync(path.join(f.cwd,'.env.local'),file);
  await assert.rejects(f.tools.call('read_file',{path:'.env.example'}),{code:'provider_tool_path_denied'});
});
