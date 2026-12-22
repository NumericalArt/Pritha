import {test,expect,type Page,type Route} from '@playwright/test';

async function fixture(page:Page,claudeAlias=false,nativeFactoryReady=false,neuraldeepReady=false,localDirectReady=false){
  const now=new Date().toISOString(),requests:Array<{route:Route;body:any;chatId?:string}>=[],previews:Array<{route:Route;url:URL}>=[];let holdPreview=false,defaultProvider='codex',settingsWrites=0,approvalReady=true;
  const presets={deepseek:{modelId:'deepseek-flash',reasoningEffort:'default',timeoutMs:30000},codex:{modelId:'native-model',reasoningEffort:'medium',timeoutMs:30000},openrouter:{modelId:'vendor/alpha',reasoningEffort:'default',timeoutMs:30000},claude:{modelId:'claude-fixture',reasoningEffort:'high',timeoutMs:30000},neuraldeep:{modelId:'nd-fixture',reasoningEffort:'xhigh',timeoutMs:30000},local:{modelId:'local-fixture',reasoningEffort:'default',timeoutMs:30000}};
  if(claudeAlias)presets.claude.modelId='sonnet';
  const row=(chatId:string,connectorId='codex',modelId='native-model',effortId='medium')=>({chatId,title:chatId==='chat_native_saved'?'Native saved':`${connectorId} saved`,preview:'',group:'my_chats',origin:'chat',status:'idle',activeFlags:[],taskLinks:[],archived:false,historyKind:connectorId==='codex'?'native':'mirrored',createdAt:now,updatedAt:now,runtime:{connectorId,modelId,providerId:connectorId==='codex'?'desktop_bundled':connectorId+'_runtime',compatibility:'bound'},continuationState:'continuation_enabled',effortId});
  const rows=[row('chat_native_saved')];
  const detail=(chatId:string)=>({thread:rows.find(row=>row.chatId===chatId) || row(chatId),continuationState:'continuation_enabled',pendingRequests:[],queued:[],activeTurnId:null,history:{state:'available'},streamUrl:`/api/codex-chat/v1/threads/${chatId}/events`});
  const runtime=(url:URL)=>{
    const saved=rows.find(row=>row.chatId===url.searchParams.get('chatId')),connectorId=(saved?.runtime.connectorId || url.searchParams.get('connectorId') || defaultProvider) as keyof typeof presets,preset=presets[connectorId];
    const requestedModelId=saved?.runtime.modelId || url.searchParams.get('modelId') || preset.modelId,images=claudeAlias && connectorId==='claude',modelId=images && requestedModelId==='sonnet'?'claude-sonnet-5-5':requestedModelId,effortId=saved?.effortId || url.searchParams.get('effortId') || preset.reasoningEffort,providerId=connectorId==='codex'?'desktop_bundled':connectorId+'_runtime';
    const models=(connectorId==='openrouter'?['vendor/alpha','vendor/beta']:connectorId==='deepseek'?['deepseek-flash','deepseek-v4-pro']:connectorId==='neuraldeep'?[preset.modelId,'gpt-oss-120b']:[images?'claude-sonnet-5-5':preset.modelId]).map(id=>({id,label:id,effortIds:connectorId==='deepseek'?['default','none','low','high','max']:connectorId==='openrouter'?['default','high']:['medium','high'],defaultEffortId:preset.reasoningEffort,serviceTierIds:connectorId==='codex'?['standard','fast']:[],inputModalities:images?['text','image']:['text']}));
    const transport=url.searchParams.get('transport'),direct=transport==='chat-completions' || transport==='chat-completions-tools';
    return {connectorId,availability:'ready',preferredProvider:providerId,effectiveProvider:providerId,effectiveProtocol:direct?'chat_completions':connectorId==='codex'?'app_server':'exec_resume',fallbackEnabled:false,probedAt:now,models,selected:{...(transport?{transport}:{}),modelId,effortId,serviceTierId:connectorId==='codex'?url.searchParams.get('serviceTierId') || 'standard':null,sandboxMode:'read_only',approvalMode:'on_request'},providers:[{providerId,label:connectorId,locationLabel:connectorId,protocol:'app_server',availability:'ready',capabilities:{fullChat:true,factoryTools:connectorId==='codex' && nativeFactoryReady,commandApprovals:transport!=='chat-completions' && approvalReady,fileMetadata:connectorId==='codex' || images,imageInput:images,steerTurn:false,interruptTurn:true}}]};
  };
  const envelope=(data:any)=>({apiVersion:'1',requestId:'fixture',data});
  await page.route('**/api/task-runtime/settings',route=>{if(route.request().method()==='POST')settingsWrites++;return route.fulfill({json:{ok:true,settings:{version:1,revision:0,activeConnectorId:defaultProvider,providerPresets:presets}}});});
  await page.route('**/api/task-runtime/providers',route=>route.fulfill({json:{ok:true,providers:Object.keys(presets).map(connectorId=>({connectorId,...(connectorId==='local' && localDirectReady?{readyTransports:['chat-completions']}:{}),status:['codex','claude','openrouter','deepseek',...(neuraldeepReady?['neuraldeep']:[])].includes(connectorId)?'ready':'configured',capabilities:connectorId==='openrouter'?{parallelLimit:2}:{}}))}}));
  await page.route('**/api/codex-chat/v1/**',async route=>{
    const request=route.request(),url=new URL(request.url()),parts=url.pathname.split('/'),chatId=parts[5];
    if(url.pathname.includes('/attachments/'))return route.fallback();
    if(request.method()==='POST' && (url.pathname.endsWith('/threads') || url.pathname.endsWith('/turns'))){requests.push({route,body:request.postDataJSON(),chatId});return;}
    if(url.pathname.endsWith('/runtime')){if(holdPreview && url.searchParams.has('connectorId') && !previews.some(entry=>entry.url.searchParams.get('connectorId')===url.searchParams.get('connectorId'))){previews.push({route,url});return;}return route.fulfill({json:envelope(runtime(url))});}
    if(url.pathname.endsWith('/events'))return route.fulfill({contentType:'text/event-stream',body:': ready\n\n'});
    const data=url.pathname.endsWith('/threads')?{data:rows,nextCursor:null}:url.pathname.endsWith('/activity')?{cursor:0,changed:[],admissionEnabled:true,capacity:3,counts:{active:1,queued:2,waitingForOperator:1,unknown:0}}:url.pathname.endsWith('/history')?{data:[],hasOlder:false,olderCursor:null}:url.pathname.endsWith('/workspace')?{git:false,dirty:false,baseRevision:null}:url.pathname.endsWith('/goal')?{availability:'unsupported'}:url.pathname.endsWith('/delivery')?{runs:[]}:detail(chatId);
    return route.fulfill({json:envelope(data)});
  });
  async function finish(index:number,chatId:string){const pending=requests[index],input=pending.body.initialTurn || pending.body,settings=input.settings || {},connectorId=pending.body.connectorId || 'codex';
    if(!rows.some(row=>row.chatId===chatId))rows.push(Object.assign(row(chatId,connectorId,settings.modelId,settings.effortId),pending.body.subject?{subject:pending.body.subject}:{}));
    const turn={turnId:'turn_'+index,clientMessageId:input.clientMessageId,status:'completed',userMessage:{id:'message_'+index,role:'user',markdown:input.input[0].text,status:'completed',createdAt:now},items:[],pendingRequestIds:[],startedAt:now,error:null},accepted={turn,streamUrl:`/api/codex-chat/v1/threads/${chatId}/events`};
    await pending.route.fulfill({status:202,json:envelope(pending.body.initialTurn?{detail:detail(chatId),accepted}:accepted)});
  }
  return {requests,previews,finish,detail,setApprovalReady(value:boolean){approvalReady=value;},hold(){holdPreview=true;},async release(index:number){const entry=previews[index];await entry.route.fulfill({json:envelope(runtime(entry.url))});},changeDefault(id:string){defaultProvider=id;},writes:()=>settingsWrites};
}
async function newDraft(page:Page,width=1440){
  await expect(page.locator('.codex-composer textarea')).toBeEnabled();
  if(width<700)await page.getByRole('button',{name:'Open chat history',exact:true}).click();
  await page.locator('button.codex-new-chat:visible',{hasText:'New chat'}).first().click();
  await expect(page.getByLabel('New chat provider',{exact:true})).toBeEnabled();
}
test('a local text model can be selected without a ready Codex CLI',async({page})=>{
  const f=await fixture(page,false,false,false,true);
  await page.goto('/task-chat?group=my_chats&chat=chat_native_saved');await newDraft(page);
  await page.getByLabel('New chat provider',{exact:true}).selectOption('local');
  const transport=page.getByLabel('New chat transport');
  await expect(transport).toHaveValue('chat-completions');
  await expect(transport.locator('option[value="codex-cli"]')).toHaveJSProperty('disabled',true);
  await expect(page.getByLabel('New chat workspace')).toHaveCount(0);
  await page.locator('.codex-composer textarea').fill('23 + 31?');
  await page.getByRole('button',{name:'Send',exact:true}).click();
  await expect.poll(()=>f.requests.length).toBe(1);
  expect(f.requests[0].body).toMatchObject({connectorId:'local',transport:'chat-completions',initialTurn:{input:[{type:'text',text:'23 + 31?'}]}});
  expect(f.writes()).toBe(0);
  await f.finish(0,'chat_local_direct');
});

test('a weak model can use the lightweight workspace agent or choose pure dialogue',async({page})=>{
  const f=await fixture(page);await page.goto('/task-chat?group=my_chats&chat=chat_native_saved');await newDraft(page);
  await page.getByLabel('New chat provider',{exact:true}).selectOption('openrouter');
  const transport=page.getByLabel('New chat transport');await transport.selectOption('chat-completions');
  await expect(page.getByLabel('New chat workspace')).toHaveCount(0);
  await transport.selectOption('chat-completions-tools');await expect(page.getByLabel('New chat workspace')).toBeVisible();
  await page.locator('.codex-composer textarea').fill('Read the project README.');
  await page.getByRole('button',{name:'Send',exact:true}).click();
  await expect.poll(()=>f.requests.length).toBe(1);
  expect(f.requests[0].body.transport).toBe('chat-completions-tools');
  await f.finish(0,'chat_openrouter_agent');
});


test('a restored Connect & chat draft sends the reviewed context and file to the selected task provider', async ({page}) => {
  const f = await fixture(page);
  f.changeDefault('openrouter');
  const context = 'Check the file.\n\nReply in English by default.\n\nEarlier conversation from Connect & chat (Claude · claude-fixture), for context:\n\nUser\n> Keep the headings.\n\nAssistant\n> Agreed.';
  await page.addInitScript(text => {
    sessionStorage.setItem('pritha.task-chat.drafts.v1', JSON.stringify({
      version: 1, newDraftId: 'draft_handoff', drafts: {draft_handoff: text},
      revisions: {}, creationIds: {}, pending: {}, pendingNew: {},
    }));
  }, context);
  await page.goto('/task-chat?group=my_chats');
  const composer = page.getByLabel('Message Pritha', {exact:true});
  await expect(composer).toHaveValue(context);
  await page.getByLabel('New chat provider', {exact:true}).selectOption('codex');
  await page.getByLabel('New chat workspace', {exact:true}).selectOption('read-only');
  await page.locator('input[type="file"]').setInputFiles({name:'notes.txt', mimeType:'text/plain', buffer:Buffer.from('Original headings')});
  await expect(page.getByLabel('Draft attachments').getByText('Ready', {exact:true})).toBeVisible();
  const reviewed = context + '\n\nUse the attached notes.';
  await composer.fill(reviewed);
  expect(f.requests).toHaveLength(0);
  await page.getByRole('button', {name:'Send', exact:true}).click();
  await expect.poll(() => f.requests.length).toBe(1);
  const {connectorId, workspace, initialTurn} = f.requests[0].body;
  expect(connectorId).toBe('codex');
  expect(workspace).toEqual({mode:'read-only'});
  expect(initialTurn.input[0].text).toBe(reviewed);
  expect(initialTurn.attachments).toHaveLength(1);
  expect(f.writes()).toBe(0);
  await f.finish(0, 'chat_handoff_with_file');
  await expect(page).toHaveURL(/chat_handoff_with_file/);
});
test('a direct request in a new draft starts a proposal with no manual slug or factory switch',async({page})=>{
  const f=await fixture(page,false,true);await page.goto('/task-chat?group=my_chats&chat=chat_native_saved');await newDraft(page);
  await page.locator('.codex-composer textarea').fill('Создай агента, который возвращает заголовок в JSON.');
  await expect(page.getByText(/I will prepare a proposal for a new agent/)).toBeVisible();
  await page.getByRole('button',{name:'Send',exact:true}).click();await expect.poll(()=>f.requests.length).toBe(1);
  const body=f.requests[0].body;expect(body.factoryIntent).toEqual({action:'create-new-agent',slug:'agent-'+body.clientThreadId.replaceAll('-','').slice(0,12)});
  expect(body.workspace).toEqual({mode:'read-only'});expect(body.subject).toBeUndefined();await f.finish(0,'chat_requested_factory');
});
test('new chat keeps NeuralDeep last when the selected provider loses readiness', async ({page}) => {
  const f = await fixture(page);
  f.changeDefault('neuraldeep');
  let neuralDeepReady = true;
  await page.route('**/api/task-runtime/providers', route => route.fulfill({ json: {
    ok: true,
    providers: ['neuraldeep', 'openrouter', 'codex', 'local', 'claude'].map(connectorId => ({
      connectorId, status: connectorId === 'neuraldeep' && !neuralDeepReady ? 'configured' : 'ready',
    })),
  }}));
  await page.goto('/task-chat');
  await newDraft(page);
  const provider = page.getByLabel('New chat provider', {exact: true});
  const labels = ['Codex', 'Claude Code', 'OpenRouter', 'Local'];
  await expect(provider.locator('option')).toHaveText([...labels, 'NeuralDeep']);
  await expect(provider).toHaveValue('neuraldeep');
  neuralDeepReady = false;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(provider.locator('option')).toHaveText([...labels, 'NeuralDeep · not ready']);
  await expect(provider.locator('option[value="neuraldeep"]')).toHaveJSProperty('disabled', true);
  await expect(provider).toHaveValue('neuraldeep');
  expect(f.writes()).toBe(0);
});

for(const width of [1440,390])test(`new-chat provider/model/effort is explicit and ready-only at ${width}px`,async({page})=>{
  const f=await fixture(page);await page.setViewportSize({width,height:960});await page.goto('/task-chat?group=my_chats&chat=chat_native_saved');await newDraft(page,width);
  const provider=page.getByLabel('New chat provider',{exact:true});expect(await provider.locator('option').evaluateAll(options=>options.map(option=>(option as HTMLOptionElement).value))).toEqual(['codex','claude','openrouter','deepseek']);
  await provider.selectOption('openrouter');await page.getByLabel('New chat model',{exact:true}).selectOption('vendor/beta');await page.getByLabel('New chat reasoning').selectOption('high');
  await page.locator('.codex-composer textarea').fill('Explicit selected provider');await page.getByRole('button',{name:'Send',exact:true}).click();await expect.poll(()=>f.requests.length).toBe(1);
  expect(f.requests[0].body).toMatchObject({connectorId:'openrouter',initialTurn:{settings:{modelId:'vendor/beta',effortId:'high'}}});expect(f.requests[0].body.initialTurn.settings.serviceTierId).toBeUndefined();expect(f.writes()).toBe(0);
  await f.finish(0,'chat_openrouter_saved');await expect(page).toHaveURL(/chat_openrouter_saved/);await expect(page.getByLabel('New chat provider',{exact:true})).toHaveCount(0);await expect(page.locator('.codex-conversation-heading')).toContainText('OpenRouter');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
test('a new Task Chat pins the selected direct DeepSeek model independently of the default',async({page})=>{
  const f=await fixture(page);await page.goto('/task-chat?group=my_chats&chat=chat_native_saved');await newDraft(page);
  await page.getByLabel('New chat provider',{exact:true}).selectOption('deepseek');
  await page.getByLabel('New chat model',{exact:true}).selectOption('deepseek-v4-pro');
  await page.getByLabel('New chat reasoning').selectOption('max');
  await page.locator('.codex-composer textarea').fill('Review the API response.');
  await page.getByRole('button',{name:'Send',exact:true}).click();await expect.poll(()=>f.requests.length).toBe(1);
  expect(f.requests[0].body).toMatchObject({connectorId:'deepseek',initialTurn:{settings:{modelId:'deepseek-v4-pro',effortId:'max'}}});
  expect(f.writes()).toBe(0);
  await f.finish(0,'chat_deepseek_saved');await expect(page.locator('.codex-conversation-heading')).toContainText('DeepSeek');
});
for(const width of [1440,390])test(`a Claude alias permits an image in the first message without hiding model or reasoning at ${width}px`,async({page})=>{
  const f=await fixture(page,true);await page.setViewportSize({width,height:960});await page.goto('/task-chat?group=my_chats&chat=chat_native_saved');await newDraft(page,width);
  await page.getByLabel('New chat provider',{exact:true}).selectOption('claude');
  await expect(page.getByLabel('New chat model',{exact:true})).toHaveValue('claude-sonnet-5-5');
  await expect(page.getByLabel('New chat reasoning',{exact:true})).toHaveValue('high');
  const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2qYIAAAAASUVORK5CYII=','base64');
  await page.locator('input[type="file"]').setInputFiles({name:'alias-image.png',mimeType:'image/png',buffer:bytes});
  await expect(page.getByLabel('Draft attachments').getByText('Ready',{exact:true})).toBeVisible();
  await expect(page.getByText('Image support for the selected model is unavailable or unverified.',{exact:false})).toHaveCount(0);
  await page.locator('.codex-composer textarea').fill('Inspect the synthetic picture.');
  const send=page.getByRole('button',{name:'Send',exact:true});await expect(send).toBeEnabled();await send.click();await expect.poll(()=>f.requests.length).toBe(1);
  const request=f.requests[0].body;expect(request.connectorId).toBe('claude');expect(request.initialTurn.settings.modelId).toBe('claude-sonnet-5-5');expect(request.initialTurn.attachments).toHaveLength(1);expect(f.writes()).toBe(0);
  const original=await page.request.get('/api/codex-chat/v1/attachments/'+request.initialTurn.attachments[0]);expect(await original.body()).toEqual(bytes);
  await f.finish(0,'chat_claude_alias_image');
});
test('uncertain first delivery keeps the exact provider across reload and a changed default',async({page})=>{
  const f=await fixture(page);await page.goto('/task-chat?group=my_chats&chat=chat_native_saved');await newDraft(page);
  await page.getByLabel('New chat provider',{exact:true}).selectOption('openrouter');await page.getByLabel('New chat model',{exact:true}).selectOption('vendor/beta');await page.getByLabel('New chat reasoning').selectOption('high');
  await page.getByLabel('Chat subject',{exact:true}).selectOption('child');await page.getByLabel('Child agent slug').fill('paper-radar');await page.getByLabel('Factory phase').selectOption('outcome');
  const composer=page.locator('.codex-composer textarea');await composer.fill('Original exact request');await page.getByRole('button',{name:'Send',exact:true}).click();await expect.poll(()=>f.requests.length).toBe(1);
  const original=f.requests[0].body;await composer.fill('Keep this newer draft');f.changeDefault('claude');await page.reload();
  await expect(composer).toHaveValue('Keep this newer draft');await expect(page.getByLabel('New chat provider',{exact:true})).toHaveValue('openrouter');await expect(page.getByLabel('New chat provider',{exact:true})).toBeDisabled();
  await expect(page.getByLabel('Child agent slug')).toHaveValue('paper-radar');await expect(page.getByLabel('Factory phase')).toHaveValue('outcome');await expect(page.getByLabel('Factory phase')).toBeDisabled();
  await page.getByRole('button',{name:'Check and retry same message',exact:true}).click();await expect.poll(()=>f.requests.length).toBe(2);expect(f.requests[1].body).toEqual(original);expect(f.writes()).toBe(0);
  await f.finish(1,'chat_openrouter_recovered');await expect(composer).toHaveValue('Keep this newer draft');
  await expect(page.getByLabel('Factory task context')).toContainText('paper-radar · Outcome');
});
test('a late preview cannot switch the chosen provider or retarget an existing native chat',async({page})=>{
  const f=await fixture(page);await page.goto('/task-chat?group=my_chats&chat=chat_native_saved');await newDraft(page);f.hold();
  const provider=page.getByLabel('New chat provider',{exact:true});await provider.selectOption('openrouter');await expect.poll(()=>f.previews.length).toBe(1);await provider.selectOption('claude');await expect.poll(()=>f.previews.length).toBe(2);
  await f.release(1);await expect(page.getByLabel('New chat model',{exact:true})).toHaveValue('claude-fixture');await f.release(0);await expect(provider).toHaveValue('claude');
  const composer=page.locator('.codex-composer textarea');await composer.fill('Claude selected');await page.getByRole('button',{name:'Send',exact:true}).click();await expect.poll(()=>f.requests.length).toBe(1);expect(f.requests[0].body.connectorId).toBe('claude');
  await page.getByLabel('Task Chat history',{exact:true}).getByRole('button',{name:/Native saved/}).click();await expect(page.getByLabel('New chat provider',{exact:true})).toHaveCount(0);
  await composer.fill('Native follow-up');await page.getByRole('button',{name:'Send',exact:true}).click();await expect.poll(()=>f.requests.length).toBe(2);expect(f.requests[1].chatId).toBe('chat_native_saved');expect(f.requests[1].body.settings.modelId).toBe('native-model');
  await f.finish(1,'chat_native_saved');await f.finish(0,'chat_claude_created');await expect(page).toHaveURL(/chat_native_saved/);
});

for(const width of [1440,390])test(`factory subject and phase are visible, validated and retained as exact metadata at ${width}px`,async({page})=>{
  const f=await fixture(page);await page.setViewportSize({width,height:960});await page.goto('/task-chat?group=my_chats&chat=chat_native_saved');await newDraft(page,width);
  const composer=page.locator('.codex-composer textarea'),send=page.getByRole('button',{name:'Send',exact:true});
  await page.getByLabel('New chat provider',{exact:true}).selectOption('openrouter');await expect(page.locator('.provider-parallel-limit')).toHaveText('Provider parallel limit: 2');
  await expect(page.getByLabel('Task capacity')).toContainText('1/3 task slots in use');await expect(page.getByLabel('Task capacity')).toContainText('2 queued');
  await page.getByLabel('Chat subject',{exact:true}).selectOption('child');await composer.fill('Original request, no special prompt headers.');await expect(send).toBeDisabled();
  const slug=page.getByLabel('Child agent slug');await slug.fill('../neighbor');await expect(slug).toHaveAttribute('aria-invalid','true');await composer.press('Enter');expect(f.requests).toHaveLength(0);
  await slug.fill('paper-radar');await page.getByLabel('Factory phase').selectOption('scaffold');await expect(send).toBeEnabled();
  await expect(page.getByRole('note').filter({hasText:'Artifact approvals are separate'})).toContainText('recorded document and research policy');
  await page.locator('.factory-chat-selector').screenshot({path:`test-results/factory-selection-${width}.png`});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await send.click();await expect.poll(()=>f.requests.length).toBe(1);expect(f.requests[0].body.subject).toEqual({kind:'child',slug:'paper-radar',phase:'scaffold'});expect(f.requests[0].body.initialTurn.input[0].text).toBe('Original request, no special prompt headers.');
  await expect(slug).toBeDisabled();await f.finish(0,'chat_openrouter_child');await expect(page.getByLabel('Factory task context')).toContainText('paper-radar · Scaffold');await expect(page.getByLabel('Chat subject',{exact:true})).toHaveCount(0);
});
test('parallel new drafts keep independent factory subjects while a late first creation is settling',async({page})=>{
  const f=await fixture(page);await page.goto('/task-chat?group=my_chats&chat=chat_native_saved');await newDraft(page);
  const composer=page.locator('.codex-composer textarea');await page.getByLabel('Chat subject',{exact:true}).selectOption('child');await page.getByLabel('Child agent slug').fill('first-child');await page.getByLabel('Factory phase').selectOption('contract');await composer.fill('First child contract');await page.getByRole('button',{name:'Send',exact:true}).click();await expect.poll(()=>f.requests.length).toBe(1);
  await newDraft(page);await expect(page.getByLabel('Chat subject',{exact:true})).toHaveValue('self');await page.getByLabel('Chat subject',{exact:true}).selectOption('child');await page.getByLabel('Child agent slug').fill('second-child');await page.getByLabel('Factory phase').selectOption('interview');await composer.fill('Second child interview');await page.getByRole('button',{name:'Send',exact:true}).click();await expect.poll(()=>f.requests.length).toBe(2);
  expect(f.requests.map(entry=>entry.body.subject)).toEqual([{kind:'child',slug:'first-child',phase:'contract'},{kind:'child',slug:'second-child',phase:'interview'}]);
  await f.finish(1,'chat_codex_second_child');await f.finish(0,'chat_codex_first_child');await expect(page).toHaveURL(/chat_codex_second_child/);await expect(page.getByLabel('Factory task context')).toContainText('second-child · Interview');
});

test('a refused first factory turn opens its bound chat and preserves the draft without a second model request',async({page})=>{
  const f=await fixture(page,false,true);
  await page.goto('/task-chat?group=my_chats&chat=chat_native_saved');
  await newDraft(page);
  await page.getByLabel('Create new agent',{exact:true}).check();
  await page.getByLabel('New agent slug').fill('small-budget-agent');
  await page.getByLabel('Preparation and build token limit').fill('1000');
  const composer=page.locator('.codex-composer textarea'),prompt='Create a local line counter.';
  await composer.fill(prompt);await page.getByRole('button',{name:'Send',exact:true}).click();
  await expect.poll(()=>f.requests.length).toBe(1);
  const first=f.requests[0],chatId='chat_factory_small_budget';
  expect(first.body.factoryIntent.maxTokens).toBe(1000);
  await first.route.fulfill({status:409,json:{apiVersion:'1',error:{requestId:'limit-refused',code:'factory_budget_input_headroom',message:'Review the shared factory limit.',retryable:false}}});
  await expect.poll(()=>f.requests.length).toBe(2);
  const binding=f.requests[1],{initialTurn,...settings}=first.body;
  expect(initialTurn.input[0].text).toBe(prompt);
  expect(binding.body).toEqual({...settings,settings:initialTurn.settings});
  expect(binding.route.request().headers()['idempotency-key']).toBe(first.route.request().headers()['idempotency-key']);
  await binding.route.fulfill({json:{apiVersion:'1',requestId:'chat-replayed',data:f.detail(chatId)}});
  await expect(page).toHaveURL(new RegExp(chatId));
  await expect(composer).toHaveValue(prompt);
  expect(f.requests).toHaveLength(2);
});

for(const width of [1440,390])test(`explicit Create new agent sends only its intent and replays unchanged at ${width}px`,async({page})=>{
  const f=await fixture(page);await page.setViewportSize({width,height:960});await page.goto('/task-chat?group=my_chats&chat=chat_native_saved');await newDraft(page,width);
  await expect(page.getByLabel('Create new agent',{exact:true})).toHaveCount(0);
  await page.getByLabel('New chat provider',{exact:true}).selectOption('claude');await page.getByLabel('Create new agent',{exact:true}).check();
  await expect(page.getByLabel('Chat subject',{exact:true})).toHaveCount(0);await expect(page.getByLabel('New chat workspace',{exact:true})).toHaveCount(0);
  await page.locator('.codex-composer textarea').fill('Create a local line counter.');await expect(page.getByRole('button',{name:'Send',exact:true})).toBeDisabled();
  await page.getByLabel('New agent slug').fill('typed-counter');await page.getByRole('button',{name:'Send',exact:true}).click();await expect.poll(()=>f.requests.length).toBe(1);
  const original=f.requests[0].body;expect(original.factoryIntent).toEqual({action:'create-new-agent',slug:'typed-counter'});expect(original.subject).toBeUndefined();expect(original.workspace).toEqual({mode:'read-only'});
  f.changeDefault('codex');await page.reload();await expect(page.getByLabel('Create new agent',{exact:true})).toBeChecked();await expect(page.getByLabel('Create new agent',{exact:true})).toBeDisabled();await expect(page.getByLabel('New agent slug')).toHaveValue('typed-counter');
  await page.getByRole('button',{name:'Check and retry same message',exact:true}).click();await expect.poll(()=>f.requests.length).toBe(2);expect(f.requests[1].body).toEqual(original);await f.finish(1,'chat_claude_typed_factory');
});

test('factory mode can be disabled after capabilities change and an unsupported provider preserves creation intent until explicitly unchecked',async({page})=>{
  const f=await fixture(page);await page.goto('/task-chat?group=my_chats&chat=chat_native_saved');await newDraft(page);
  const provider=page.getByLabel('New chat provider',{exact:true}),create=page.getByLabel('Create new agent',{exact:true}),send=page.getByRole('button',{name:'Send',exact:true});
  await provider.selectOption('claude');await create.check();await page.getByLabel('New agent slug').fill('typed-counter');await page.locator('.codex-composer textarea').fill('Keep my draft.');
  f.setApprovalReady(false);await page.reload();await expect(create).toBeChecked();await expect(create).toBeEnabled();await expect(send).toBeDisabled();await expect(page.getByRole('alert').filter({hasText:'Agent creation is unavailable'})).toBeVisible();
  await create.click();await expect(create).toHaveCount(0);await expect(page.getByLabel('Chat subject',{exact:true})).toBeVisible();await expect(send).toBeEnabled();expect(f.requests).toHaveLength(0);
  f.setApprovalReady(true);await page.reload();await create.check();await expect(page.getByLabel('New agent slug')).toHaveValue('typed-counter');await provider.selectOption('codex');
  await expect(create).toBeChecked();await expect(send).toBeDisabled();await create.click();await expect(create).toHaveCount(0);await expect(page.getByLabel('Chat subject',{exact:true})).toBeVisible();await send.click();await expect.poll(()=>f.requests.length).toBe(1);expect(f.requests[0].body.connectorId).toBe('codex');expect(f.requests[0].body.factoryIntent).toBeUndefined();await f.finish(0,'chat_codex_regular');
});

for(const connectorId of ['codex','neuraldeep'])test(`new agent intent survives provider selection for ${connectorId}`,async({page})=>{
  const f=await fixture(page,false,true,true);await page.goto('/task-chat');await newDraft(page);
  await page.getByLabel('New chat provider',{exact:true}).selectOption(connectorId);
  // The NeuralDeep preset says xhigh; this model offers medium and high, so the draft uses high.
  await expect(page.getByLabel('New chat reasoning',{exact:true})).toHaveValue(connectorId==='neuraldeep'?'high':'medium');
  await page.getByLabel('Create new agent',{exact:true}).check();await page.getByLabel('New agent slug').fill('provider-counter');
  // A model that could not call the factory tools is named before the chat exists (2026-11-15).
  if(connectorId==='neuraldeep'){
    const advice=page.getByTestId('factory-model-advice');await expect(advice).toHaveCount(0);
    await page.getByLabel('New chat model',{exact:true}).selectOption('gpt-oss-120b');await expect(advice).toContainText('gpt-oss-120b has not reliably called Pritha\'s factory tools');
    await page.getByLabel('New chat model',{exact:true}).selectOption('nd-fixture');await expect(advice).toHaveCount(0);
  }
  await page.locator('.codex-composer textarea').fill('Create a separate local counter agent.');await page.getByRole('button',{name:'Send',exact:true}).click();
  await expect.poll(()=>f.requests.length).toBe(1);const body=f.requests[0].body;
  expect(body.connectorId).toBe(connectorId);expect(body.factoryIntent).toEqual({action:'create-new-agent',slug:'provider-counter'});expect(body.workspace).toEqual({mode:'read-only'});
  expect(body.initialTurn.settings.effortId).toBe(connectorId==='neuraldeep'?'high':'medium');
  expect(body.subject).toBeUndefined();await f.finish(0,'chat_'+connectorId+'_factory');
});
