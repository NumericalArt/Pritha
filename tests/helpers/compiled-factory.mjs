import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {productFactoryFixture,until} from './product-factory.mjs';
import {productTrialVerifier} from '../../scripts/agents-mother/factory-product-trial.mjs';
import {contractData} from '../../scripts/agents-mother/contract.mjs';
import {generatedAgentFiles} from '../../scripts/agents-mother/scaffold/index.mjs';
import {reviewFamilyGrant} from '../../scripts/family-memory/access.mjs';

// Run in a disposable process against the actual production artifact. Loading
// source TypeScript or mocking the HTTP response would miss asset URL rewrites.
const dist=path.resolve(process.argv[2]);
const modelLed=process.argv[3]==='--model-led';
const require=createRequire(import.meta.url);
const chunkRoot=path.join(dist,'server/chunks');
const runtime=require(path.join(chunkRoot,'[turbopack]_runtime.js'))('compiled-factory-regression');
const factories=new Map();
function collect(rows){
  let ids=[];
  for(const row of rows){
    if(Array.isArray(row)){collect(row);continue;}
    if(typeof row==='function'){for(const id of ids)factories.set(id,row);ids=[];}
    else ids.push(row);
  }
}
// Other routes can bundle separate builds of the same module. Inspect the
// traced dependencies of the Task Chat turn route that actually runs the factory.
const routeDir=path.join(dist,'server/app/api/codex-chat/v1/threads/[chatId]/turns');
const trace=JSON.parse(fs.readFileSync(path.join(routeDir,'route.js.nft.json'),'utf8'));
for(const entry of trace.files){
  const file=path.resolve(routeDir,entry);
  if(path.dirname(file)!==chunkRoot || !file.endsWith('.js') || path.basename(file)==='[turbopack]_runtime.js')continue;
  collect(require(file));
  runtime.c('server/chunks/'+path.basename(file));
}
async function compiled(marker,predicate){
  const matches=[];
  for(const [id,factory] of factories)if(factory.toString().includes(marker)){
    const exports=await runtime.m(id).exports;
    for(const value of Object.values(exports))if(typeof value==='function' && predicate(value))matches.push(value);
  }
  assert.equal(new Set(matches).size,1,'Exactly one bundled implementation must match '+marker);
  return matches[0];
}
const FactoryTools=await compiled('factory_child_connection_missing',value=>value.prototype?.validate && value.prototype?.execute && value.prototype?.read);
const review=await compiled('const checks = JSON.parse(',value=>value.length===3 && value.toString().includes('includeInputs'));
const catalog=await compiled('project-planned-not-created',value=>value.toString().includes('agent-parent-unavailable'));

const dictionaryDesigns = {
  codex: { familyMemoryMode: 'create', familyDictionary: 'metrics', familyRole: 'curator' },
  claude: { familyMemoryMode: 'reuse', familyDictionary: 'metrics', familyRole: 'reader' },
  neuraldeep: { familyMemoryMode: 'off' },
};

function seedMetricsDictionary(f, context) {
  const id = 'metrics-owner';
  const project = path.join(context.agentParent, id);
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'AGENTS.md'), '# Disposable dictionary owner\n');
  const contracts = path.join(f.stateRoot, 'agents', 'contracts');
  fs.mkdirSync(contracts, { recursive: true });
  const template = fs.readFileSync(path.join(f.root, 'tests/fixtures/contracts/valid-agent-contract.md'), 'utf8');
  const contract = template.replace('id: test-snapshot-agent-contract', 'id: metrics-owner-contract\nagent_id: metrics-owner')
    .replaceAll('Snapshot Agent', 'Metrics Owner').replace(/^- Target folder:.*\n/gm, '')
    .replace('- Agent name: Metrics Owner', '- Agent name: Metrics Owner\n- Target folder: ' + project);
  fs.writeFileSync(path.join(contracts, id + '.md'), contract + '\n## Shared family memory\n\n- Dictionary decision: create\n- Dictionary name: metrics\n- Dictionary role: curator\n');
  reviewFamilyGrant(context, id, reviewFamilyGrant(context, id).contractHash);
}

for(const [connectorId,model,childProvider,childModel] of [
  ['codex','gpt-6-astra','openai','gpt-4.1-mini'],
  ['claude','claude-sonnet-5-5','claude','claude-haiku-4-5-20251001'],
  ['neuraldeep','kimi-k3.1-pro','neuraldeep','gpt-oss-20b'],
]){
  const f=await productFactoryFixture({connectorId,model,childProvider,childModel,httpOnly:true,slug:'bundled-'+connectorId,name:'Bundled '+connectorId,field:'text',route:'/run',portVariable:modelLed?'BUNDLED_'+connectorId.toUpperCase()+'_PASS_PORT':'FIXTURE_PORT',cliInput:'first',httpInput:'second',result:text=>({answer:text})},()=>{},{automate:true,factoryToolsClass:FactoryTools,creationMode:modelLed?'model-led':'reviewed'});
  try{
    const call=async(action,args)=>{const result=await f.call(action,args);assert.equal(result.error,undefined,JSON.stringify(result));assert.notEqual(result.continuationFailed,true,JSON.stringify(result));return result;};
    const brief=f.brief;
    const context = { root: f.root, stateRoot: f.stateRoot, agentParent: f.paths.parent };
    const design = dictionaryDesigns[connectorId];
    if (modelLed) {
      if (design.familyMemoryMode === 'reuse') seedMetricsDictionary(f, context);
      const { familyDictionaries } = await call('status');
      assert.deepEqual(familyDictionaries, design.familyMemoryMode === 'reuse' ? ['metrics'] : []);
      brief.design = { ...brief.design, ...design };
    }
    brief.coreFunctions.push('Health and Stop work without a model connection.', 'A missing model connection produces an explicit service error.', 'Managed Start preserves the model URL, token and port without logging the connection.');
    brief.technical.cliEntrypoint='scripts/server.mjs';
    const product={http:['first','second'].map(text=>({functions:[1],path:'/run',input_json:{text},expected_json:{answer:text+' __PRITHA_MODEL_TEXT__'},model_output:{answer:text+' __PRITHA_MODEL_TEXT__'}}))};
    product.http.push({functions:[1],path:'/run',input_json:{text:'   '},expected_status:400,expected_json:{error:'invalid_text'}});
    if(modelLed)product.http=[{functions:[1],path:'/run',input_json:{text:'first'},expected_json:{answer:'YES'},model_output:{answer:'YES'}},product.http.at(-1)];
    const proposal=call('propose',{brief,product,build_token_budget:10000,build_iteration_budget:2});
    const pending=async kind=>{
      await Promise.race([until(()=>f.pending().length===1),proposal.then(result=>assert.fail('Stopped before '+kind+': '+JSON.stringify(result)))]);
      assert.equal(f.pending()[0].presentation.approvalScope,kind+' only');
    };
    if(!modelLed)await pending('contract');else await proposal;
    assert.equal((await call('scaffold_plan')).capability.supported,true);
    if(!modelLed){await f.answer();await pending('outcome');}
    if(modelLed && connectorId==='neuraldeep'){
      const previous=f.artifact('contract'),outcome=f.artifact('outcome'),identity=f.state().agentId;
      brief.technical.port='3093';brief.technical.childMaxOutputTokens='1024';
      const revised=await call('propose',{brief,product,build_token_budget:10000,build_iteration_budget:2});
      assert.equal(revised.revised,true);assert.equal(f.state().agentId,identity);
      assert.equal(fs.readFileSync(previous.file,'utf8'),previous.text);assert.equal(fs.readFileSync(outcome.file,'utf8'),outcome.text);
      const status=await call('status');assert.equal(status.contractSettings.apiPort.port,3093);assert.equal(status.contractSettings.childMaxOutputTokens,1024);
      const agents=catalog({...f.paths,agentParent:f.paths.parent,fresh:true}).agents;
      assert.equal(agents.length,1);assert.equal(agents[0].identityStatus,'identified');assert.equal(agents[0].projectPath,null);
      assert.equal(agents[0].contractSource,f.state().contract);assert.deepEqual(agents[0].diagnostics,['project-planned-not-created']);
    }
    const trial=f.trial;
    const data=contractData(f.state().contract,{root:f.root});
    // This compiled review regenerates and compares the complete verifier,
    // including its client hashes, against the worker-written file.
    review(f.paths,f.artifact('outcome'),data);
    const proof=JSON.parse(/^const modelProof = (.*);$/m.exec(productTrialVerifier(trial,data))[1]);
    assert.equal(Object.keys(proof.files).length,5);
    assert.equal(new Set(Object.values(proof.files)).size,5,'Each client source must retain its own digest');
    // Scaffolding runs in the source worker; its files must match the hashes
    // enforced by the compiled host, not just another copy of source logic.
    const files=generatedAgentFiles(data);
    for(const [file,digest] of Object.entries(proof.files)){
      const content=files.find(row=>row.path===file)?.content;
      assert.equal(content,fs.readFileSync(path.join(f.root,file),'utf8'),'Scaffold must copy original '+file);
      assert.equal(createHash('sha256').update(content).digest('hex'),digest);
    }
    const before=f.artifact('outcome').sha256;
    if(!modelLed)await f.answer();await proposal;
    if(!modelLed)assert.equal(f.reviews[1].presentation.beforeSha256,before,'The original Outcome must reach its approval card without repair');
    const finished=modelLed?await f.call('research_decide',{answer:'Use memory and the existing local API adapter; implement the enum result and verify its model calls and process lifecycle.'}):await f.research();
    assert.equal(finished.continuationFailed,false,JSON.stringify(finished));
    assert.deepEqual(finished.continued,['scaffold','deliver','finish']);
    assert.equal(f.state().phase,'awaiting-manual-acceptance');
    assert.equal(f.builds.length,1,'A failed scaffold Trial must start the builder automatically');
    assert.equal(f.reviews.length,modelLed?0:2);
    if (modelLed) {
      const mode = design.familyMemoryMode;
      const { contractSettings, familyDictionaries } = await call('status');
      assert.equal(f.state().contractApproval.approvedBy, 'pritha');
      assert.ok(f.artifact('contract').text.includes('\n- Dictionary decision: ' + mode + '\n'));
      assert.deepEqual(familyDictionaries, mode === 'reuse' ? ['metrics'] : []);
      const client = path.join(f.paths.target, 'scripts/family-memory.mjs');
      assert.equal(fs.existsSync(client), mode !== 'off');
      if (mode === 'off') {
        assert.equal(data.familyMemory, null);
        assert.equal(contractSettings.familyMemory, undefined);
        assert.throws(() => reviewFamilyGrant(context, data.agentId), { code: 'family_contract_required' });
      } else {
        const selection = { mode, dictionary: 'metrics', role: design.familyRole };
        assert.deepEqual(data.familyMemory, selection);
        assert.deepEqual(contractSettings.familyMemory, { ...selection,
          grantReviewCommand: 'node scripts/pritha.mjs family-memory grant --agent ' + data.agentId });
        assert.deepEqual(fs.readFileSync(client), fs.readFileSync(path.join(f.root, 'scripts/family-memory/child-client.mjs')));
        const review = reviewFamilyGrant(context, data.agentId);
        assert.equal(reviewFamilyGrant(context, data.agentId, review.contractHash).granted, true);
        assert.deepEqual((await call('status')).familyDictionaries, ['metrics']);
      }
    }
    console.log(JSON.stringify({connectorId,modelLed,...(modelLed ? {familyMemoryMode: design.familyMemoryMode} : {}),documentQuestions:f.reviews.length,decisionActor:f.artifact('outcome').frontmatter.approved_by,compiledOutcomeApproval:true,structuredProposal:true,reviewedOriginalOutcome:true,distinctClientSources:5,scaffoldSourcesMatch:true,lifecycleCoverage:true,httpExamples:product.http.length,automaticBuild:true,paidRequests:0}));
  }finally{await f.close();}
}
