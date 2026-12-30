import {test,expect,type Page,type Route} from '@playwright/test';

async function fixture(page:Page,claudeAlias=false,nativeFactoryReady=false,neuraldeepReady=false,localDirectReady=false){
  const now=new Date().toISOString(),requests:Array<{route:Route;body:any;chatId?:string}>=[],previews:Array<{route:Route;url:URL}>=[];let holdPreview=false,defaultProvider='codex',settingsWrites=0,approvalReady=true;
  const presets={cursor:{modelId:'auto',reasoningEffort:'default',timeoutMs:30000},deepseek:{modelId:'deepseek-flash',reasoningEffort:'default',timeoutMs:30000},codex:{modelId:'native-model',reasoningEffort:'medium',timeoutMs:30000},openrouter:{modelId:'vendor/alpha',reasoningEffort:'default',timeoutMs:30000},claude:{modelId:'claude-fixture',reasoningEffort:'high',timeoutMs:30000},neuraldeep:{modelId:'nd-fixture',reasoningEffort:'xhigh',timeoutMs:30000},local:{modelId:'local-fixture',reasoningEffort:'default',timeoutMs:30000}};
  if(claudeAlias)presets.claude.modelId='sonnet';
  const row=(chatId:string,connectorId='codex',modelId='native-model',effortId='medium')=>({chatId,title:chatId==='chat_native_saved'?'Native saved':`${connectorId} saved`,preview:'',group:'my_chats',origin:'chat',status:'idle',activeFlags:[],taskLinks:[],archived:false,historyKind:connectorId==='codex'?'native':'mirrored',createdAt:now,updatedAt:now,runtime:{connectorId,modelId,providerId:connectorId==='codex'?'desktop_bundled':connectorId+'_runtime',compatibility:'bound'},continuationState:'continuation_enabled',effortId});
  const rows=[row('chat_native_saved')];
  const segments:Array<{revision:number;connectorId:string;transport:string;modelId:string;waiting:boolean}>=[];
  const detail=(chatId:string)=>({thread:rows.find(row=>row.chatId===chatId) || row(chatId),continuationState:'continuation_enabled',pendingRequests:[],queued:[],activeTurnId:null,history:{state:'available'},streamUrl:`/api/codex-chat/v1/threads/${chatId}/events`,
    ...(segments.length?{conversation:{revision:segments.length,segmentCount:segments.length,connectorId:segments.at(-1)!.connectorId,segments}}:{})});
  const runtime=(url:URL)=>{
    const saved=rows.find(row=>row.chatId===url.searchParams.get('chatId')),connectorId=(saved?.runtime.connectorId || url.searchParams.get('connectorId') || defaultProvider) as keyof typeof presets,preset=presets[connectorId];
    const requestedModelId=saved?.runtime.modelId || url.searchParams.get('modelId') || preset.modelId,images=claudeAlias && connectorId==='claude',modelId=images && requestedModelId==='sonnet'?'claude-sonnet-5-5':requestedModelId,effortId=saved?.effortId || url.searchParams.get('effortId') || preset.reasoningEffort,providerId=connectorId==='codex'?'desktop_bundled':connectorId+'_runtime';
    const models=(connectorId==='cursor'?['auto','grok-fixture-exact']:connectorId==='openrouter'?['vendor/alpha','vendor/beta']:connectorId==='deepseek'?['deepseek-flash','deepseek-v4-pro']:connectorId==='neuraldeep'?[preset.modelId,'gpt-oss-120b']:[images?'claude-sonnet-5-5':preset.modelId]).map(id=>({id,label:id==='auto'?'Model chosen by client':id,effortIds:connectorId==='cursor'?['default']:connectorId==='deepseek'?['default','none','low','high','max']:connectorId==='openrouter'?['default','high']:['medium','high'],defaultEffortId:preset.reasoningEffort,serviceTierIds:connectorId==='codex'?['standard','fast']:[],inputModalities:images?['text','image']:['text']}));
    const transport=url.searchParams.get('transport'),direct=transport==='chat-completions' || transport==='chat-completions-tools';
    const factoryTools = connectorId==='codex' ? nativeFactoryReady : direct || connectorId==='cursor' || transport==='deepseek-harness' ? false : undefined;
    return {connectorId,availability:'ready',preferredProvider:providerId,effectiveProvider:providerId,effectiveProtocol:direct?'chat_completions':connectorId==='cursor'?'acp':connectorId==='codex'?'app_server':'exec_resume',fallbackEnabled:false,probedAt:now,models,selected:{...(transport?{transport}:{}),modelId,effortId,serviceTierId:connectorId==='codex'?url.searchParams.get('serviceTierId') || 'standard':null,sandboxMode:'read_only',approvalMode:'on_request'},providers:[{providerId,label:connectorId,locationLabel:connectorId,protocol:'app_server',availability:'ready',capabilities:{fullChat:true,factoryTools,commandApprovals:transport!=='chat-completions' && approvalReady,fileMetadata:connectorId==='codex' || images,imageInput:images,steerTurn:false,interruptTurn:true}}]};
  };
  const envelope=(data:any)=>({apiVersion:'1',requestId:'fixture',data});
  await page.route('**/api/task-runtime/settings',route=>{if(route.request().method()==='POST')settingsWrites++;return route.fulfill({json:{ok:true,settings:{version:1,revision:0,activeConnectorId:defaultProvider,providerPresets:presets}}});});
  await page.route('**/api/task-runtime/providers',route=>route.fulfill({json:{ok:true,providers:Object.keys(presets).map(connectorId=>({connectorId,...(connectorId==='local' && localDirectReady?{readyTransports:['chat-completions']}:{}),status:['codex','claude','openrouter','deepseek','cursor',...(neuraldeepReady?['neuraldeep']:[])].includes(connectorId)?'ready':'configured',capabilities:connectorId==='openrouter'?{parallelLimit:2}:{}}))}}));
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
  function switchRoute(connectorId:string,transport:string,modelId:string) {
    if(!segments.length)segments.push({revision:1,connectorId:'codex',transport:'codex-app-server',modelId:'native-model',waiting:false});
    segments.push({revision:segments.length+1,connectorId,transport,modelId,waiting:true});
    Object.assign(rows[0],row(rows[0].chatId,connectorId,modelId));
  }
  return {requests,previews,finish,detail,switchRoute,addBranch(id:string){rows.push(row(id));},setApprovalReady(value:boolean){approvalReady=value;},hold(){holdPreview=true;},async release(index:number){const entry=previews[index];await entry.route.fulfill({json:envelope(runtime(entry.url))});},changeDefault(id:string){defaultProvider=id;},writes:()=>settingsWrites};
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
  const provider=page.getByLabel('New chat provider',{exact:true});expect(await provider.locator('option').evaluateAll(options=>options.map(option=>(option as HTMLOptionElement).value))).toEqual(['codex','claude','openrouter','deepseek','cursor']);
  await provider.selectOption('openrouter');await page.getByLabel('New chat model',{exact:true}).selectOption('vendor/beta');await page.getByLabel('New chat reasoning').selectOption('high');
  await page.locator('.codex-composer textarea').fill('Explicit selected provider');await page.getByRole('button',{name:'Send',exact:true}).click();await expect.poll(()=>f.requests.length).toBe(1);
  expect(f.requests[0].body).toMatchObject({connectorId:'openrouter',initialTurn:{settings:{modelId:'vendor/beta',effortId:'high'}}});expect(f.requests[0].body.initialTurn.settings.serviceTierId).toBeUndefined();expect(f.writes()).toBe(0);
  await f.finish(0,'chat_openrouter_saved');await expect(page).toHaveURL(/chat_openrouter_saved/);await expect(page.getByLabel('New chat provider',{exact:true})).toHaveCount(0);await expect(page.locator('.codex-conversation-heading')).toContainText('OpenRouter');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
test('a new Cursor Task Chat pins Grok Build and the selected model from the codex page',async({page,request})=>{
  const f=await fixture(page);
  const response=await page.goto('/codex?group=my_chats&chat=chat_native_saved');
  expect(response?.ok()).toBe(true);
  await newDraft(page);
  await page.getByLabel('New chat provider',{exact:true}).selectOption('cursor');
  await expect(page.getByLabel('New chat transport')).toHaveValue('grok-build');
  const selector=page.getByLabel('New chat model',{exact:true});
  await expect(selector.getByRole('option',{name:'Model chosen by client'})).toBeAttached();
  await selector.selectOption('grok-fixture-exact');
  const chunks=await page.locator('script[src]').evaluateAll(nodes=>Array.from(new Set(nodes.map(n=>(n as HTMLScriptElement).src).filter(src=>new URL(src).origin===location.origin && new URL(src).pathname.includes('/_next/static/chunks/')))));
  expect(chunks.length).toBeGreaterThan(0);
  for(const src of chunks){const chunk=await request.get(src);expect(chunk.ok()).toBe(true);expect(chunk.headers()['content-type']).toMatch(/javascript/);}
  await page.locator('.codex-composer textarea').fill('Review the pending change.');
  await page.getByRole('button',{name:'Send',exact:true}).click();
  await expect.poll(()=>f.requests.length).toBe(1);
  expect(f.requests[0].body).toMatchObject({connectorId:'cursor',transport:'grok-build',initialTurn:{settings:{modelId:'grok-fixture-exact'}}});
  expect(f.writes()).toBe(0);
  await f.finish(0,'chat_cursor_saved');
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
  expect(f.requests[1].body.expectedConversationRevision).toBe(1);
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

test('a read-only Task Chat reviews selected text and offers its supported executors',async({page})=>{
  const f=await fixture(page,false,false,true),chat='chat_native_saved';
  const envelope=(data:unknown)=>({apiVersion:'1',requestId:'readonly-switch-fixture',data});
  await page.route('**/api/codex-chat/v1/threads/'+chat,route=>route.fulfill({json:envelope({...f.detail(chat),textOnlyHandoff:true})}));
  const seen:string[][]=[];
  await page.route('**/transitions/preview*',route=>{
    const request=route.request().postDataJSON(),included=!request.excluded.includes('answer');
    expect(request.context).toEqual({messages:'visible',commandResults:false,workspaceObservations:false});
    seen.push(request.excluded);
    return route.fulfill({json:envelope({
      id:request.id,revision:1,version:'a'.repeat(64),expires:Date.now()+300000,resumes:false,
      current:{connectorId:'codex',transport:'codex-app-server',modelId:'native-model'},destination:request.route,
      workspace:{textOnly:true,branch:null,changedFiles:0},permissions:'Text only',billing:'Provider account',
      fit:{status:'ready',issues:[],checks:[],availableBytes:10000,remainingBytes:9000,maxCalls:0,maxOutput:1024,observedCalls:0,recipientCalls:0},
      context:{choices:[{id:'answer',role:'assistant',preview:'Earlier answer',included}],total:1,selected:included?1:0,
        commands:0,observations:0,evidence:[],offset:0,bytes:100,more:false,direct:true}
    })});
  });
  await page.goto('/task-chat?group=my_chats&chat='+chat);
  await page.getByRole('button',{name:'Switch executor',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Switch executor'}),providers=dialog.getByLabel('Destination provider',{exact:true});
  await expect(providers.locator('option')).toHaveCount(2);
  await providers.selectOption('neuraldeep');
  await dialog.getByLabel('Destination model',{exact:true}).selectOption('gpt-oss-120b');
  await dialog.getByRole('button',{name:'Review context',exact:true}).click();
  await expect(dialog.getByText('Text-only handoff · selected dialogue')).toBeVisible();
  await expect(dialog.getByLabel(/Verified command results|Workspace observations/)).toHaveCount(0);
  await dialog.getByLabel(/Earlier answer/).uncheck();
  await expect.poll(()=>seen.at(-1)).toEqual(['answer']);
  await dialog.getByRole('button',{name:'Cancel',exact:true}).click();
  expect(f.writes()).toBe(0);
});

for(const width of [1440,390]) test('switch executor reviews exact context and preserves the open Task Chat at '+width,async({page,request})=>{
  await page.setViewportSize({width,height:850});
  const actionLabel=width===390?'Сменить исполнителя':'Switch executor';
  if(width===390)await page.addInitScript(()=>Object.defineProperty(navigator,'language',{get:()=>'ru-RU'}));
  const f=await fixture(page,false,false,true);
  const chat='chat_native_saved',url='/codex?group=my_chats&chat='+chat,reviewed:any[]=[];
  const activity=await request.get('/api/codex-chat/v1/activity');
  expect(activity.ok()).toBe(true);
  const admission=(await activity.json()).data;
  expect(admission.admissionEnabled).toBe(true);expect(admission.capacity).toBeGreaterThan(0);
  const bad=await request.post('/api/task-chat/v2/threads/'+chat+'/transitions/preview',{data:{id:'invalid_route'}});
  expect(bad.status()).toBe(400);expect((await bad.json()).error.code).toBe('invalid_request');
  const commits:any[]=[],sources=[{id:'one',role:'user',preview:'Keep the API response shape.'},{id:'two',role:'user',preview:'Private meeting detail.'}];
  let receipt:any=null,version=0,summaryCalls=0,summaryReady=false;
  await page.route('**/api/task-chat/v2/threads/*/transitions/**',async request=>{
    const action=new URL(request.request().url()).pathname.split('/').pop();
    const body=request.request().postDataJSON();
    const reply=(data:any)=>request.fulfill({json:{apiVersion:'1',requestId:'switch-browser-fixture',data}});
    if(action==='commit') {
      commits.push(body);const selected=reviewed.at(-1);
      expect(body.version).toBe(version.toString(16).padStart(64,'0'));
      expect(body.acceptLimitations).toBe(body.version);
      expect(selected.needs.draftBytes).toBeGreaterThan(0);expect(JSON.stringify(selected)).not.toContain('Draft for the next executor');
      expect(body.id).toBe(selected.id);expect(request.request().headers()['idempotency-key']).toBe(body.id);
      expect(selected.excluded).toEqual(['two']);expect(selected.context.commandResults).toBe(false);
      f.switchRoute(selected.route.connectorId,selected.route.transport,selected.route.modelId);
      receipt={transitionId:body.id,revision:2,chatId:chat,connectorId:selected.route.connectorId};
      return request.abort('connectionreset');
    }
    if(action!=='preview' && action!=='summary')return reply({state:'committed',receipt});
    let input=body;
    if(action==='summary'){summaryCalls++;summaryReady=true;input=reviewed.at(-1);}
    else reviewed.push(body);
    const long=width===390,choices=sources.map(s=>({...s,included:!input.excluded.includes(s.id) && (input.context.messages==='visible' || input.context.messages.includes(s.id))}));
    const limited=input.needs.minCalls>8;
    return reply({id:input.id,version:(++version).toString(16).padStart(64,'0'),expires:Date.now()+300000,revision:1,
      current:{connectorId:'codex',transport:'codex-app-server',modelId:'native-model'},destination:input.route,resumes:false,
      fit:{status:limited?'blocked':'review',issues:[{severity:limited?'blocked':'review',text:limited?'This harness allows eight tool calls.':'The next step needs unverified structured output.'}],
        checks:[{id:'json',label:'Return structured JSON',observed:true,state:'unverified',required:false}],availableBytes:12000,remainingBytes:11500,window:32000,maxOutput:1024,maxCalls:8,observedCalls:9,recipientCalls:0,observedOutput:1400},
      workspace:{branch:'task/example',changedFiles:1},permissions:'Workspace tools with host approvals',billing:'Provider API account',
      context:{choices,total:2,selected:choices.filter(c=>c.included).length,observations:1,commands:1,bytes:500,offset:0,more:false,evidence:[],
        source:new URL(request.request().url()).searchParams.has('source')?'The complete selected message.':null,direct:!long,problem:null,
        outgoing:new URL(request.request().url()).searchParams.has('packet')?choices.filter(c=>c.included).map(c=>({role:c.role,text:c.preview})):null,
        policy:long?{connector:'neuraldeep',model:'summary-fixture',source:'project',mode:'automatic',maxInputBytes:32000,maxOutputTokens:1024}:null,
        summary:long && summaryReady?{state:'ready',body:{requirements:[{quote:'Keep the API response shape.'}],decisions:[],openQuestions:[]},usage:{inputTokens:80,outputTokens:20}}:null}});
  });
  await page.goto(url);
  const composer=page.locator('.codex-composer textarea');await expect(composer).toBeEnabled();await composer.fill('Draft for the next executor');
  const launch=page.getByRole('button',{name:actionLabel,exact:true});
  async function review(){
    await launch.click();
    await page.getByLabel('Destination provider',{exact:true}).selectOption('neuraldeep');
    await page.getByLabel('Destination model',{exact:true}).selectOption('gpt-oss-120b');
    await page.getByRole('button',{name:'Review context',exact:true}).click();
    await expect(page.getByText('task/example · 1 changed file',{exact:true})).toBeVisible();
  }
  await review();await page.getByRole('button',{name:'Cancel',exact:true}).click();
  await expect(composer).toHaveValue('Draft for the next executor');expect(commits).toHaveLength(0);
  await review();const dlg=page.getByRole('dialog',{name:actionLabel,exact:true});
  await expect(dlg.getByText('Review destination limitations',{exact:true})).toBeVisible();
  await dlg.getByText('Requirements for the next step',{exact:true}).click();
  await dlg.getByLabel('Minimum tool calls in one turn').fill('9');
  await expect(dlg.getByText('This destination cannot take the next step')).toBeVisible();
  await expect(dlg.getByRole('button',{name:'Confirm switch'})).toBeDisabled();
  await dlg.getByLabel('Minimum tool calls in one turn').fill('8');
  const acknowledge=dlg.getByLabel('I accept these limitations for this switch');
  await acknowledge.check();await expect(acknowledge).toBeChecked();
  await dlg.getByLabel(/Private meeting detail/).uncheck();await dlg.getByLabel(/Verified command results/).uncheck();
  await dlg.getByRole('button',{name:'Read message one',exact:true}).click();
  await expect(dlg.getByText('The complete selected message.')).toBeVisible();
  await dlg.getByRole('button',{name:'Close message'}).click();await expect(dlg.getByText(/1 of 2 messages/)).toBeVisible();
  expect(summaryCalls).toBe(0);
  if(width===390){
    await expect(dlg.getByText('neuraldeep · summary-fixture')).toBeVisible();await expect(dlg.getByRole('button',{name:'Confirm switch'})).toBeDisabled();
    await dlg.getByRole('button',{name:'Prepare summary',exact:true}).click();
    await expect(dlg.getByText('80 input tokens · 20 output tokens')).toBeVisible();expect(summaryCalls).toBe(1);
  } else await expect(dlg.getByRole('heading',{name:'Context Handoff summary'})).toHaveCount(0);
  await dlg.getByRole('button',{name:'View outgoing context'}).click();
  await expect(dlg.getByLabel('Outgoing context')).toContainText('Keep the API response shape.');
  await expect(dlg.getByLabel('Outgoing context')).not.toContainText('Private meeting detail.');
  await expect(acknowledge).not.toBeChecked();await expect(dlg.getByRole('button',{name:'Confirm switch'})).toBeDisabled();
  await acknowledge.check();
  await dlg.getByRole('button',{name:'Confirm switch'}).click();
  await expect(dlg).toHaveCount(0);
  await expect(composer).toHaveValue('Draft for the next executor');expect(commits).toHaveLength(1);
  await expect(page.getByText(/Switched to NeuralDeep.*Waiting for first message/)).toBeVisible();
  expect(new URL(page.url()).searchParams.get('chat')).toBe(chat);
  await page.reload();await expect(page.getByText(/Switched to NeuralDeep.*gpt-oss-120b/)).toBeVisible();
  expect(commits).toHaveLength(1);expect(f.writes()).toBe(0);expect(f.requests).toHaveLength(0);
});

test('opening and reloading a saved chat only probes its bound runtime', async ({page}) => {
  await fixture(page);
  const chat = 'chat_native_saved';
  const runtimeReads: string[] = [];
  let catalogReads = 0;
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname === '/api/task-runtime/providers') catalogReads++;
    if (url.pathname === '/api/codex-chat/v1/runtime') runtimeReads.push(url.searchParams.get('chatId') || 'draft');
  });
  const composer = page.getByRole('textbox', {name:'Message Pritha'});
  await page.goto('/task-chat?chat=' + chat);
  await expect(composer).toBeEnabled();
  await page.reload();
  await expect(composer).toBeEnabled();
  expect(new Set(runtimeReads)).toEqual(new Set([chat]));
  expect(catalogReads).toBe(0);

  runtimeReads.length = 0;
  await page.goto('/task-chat');
  await expect.poll(() => runtimeReads.includes(chat)).toBe(true);
  await expect(composer).toBeEnabled();
  expect(new Set(runtimeReads)).toEqual(new Set([chat]));
  expect(catalogReads).toBe(0);

  await newDraft(page);
  expect(catalogReads).toBeGreaterThan(0);
});

test('a legacy link accepts typing only after its draft belongs to the requested thread', async ({page}) => {
  const fixtures = await fixture(page);
  const chat = 'chat_native_saved';
  const composer = page.getByRole('textbox', {name:'Message Pritha'});
  let enableScripts!: () => void;
  const scriptsReady = new Promise<void>(resolve => { enableScripts = resolve; });
  await page.route(/\/_next\/static\/chunks\/.*\.js(?:\?.*)?$/, async route => {
    await scriptsReady;
    await route.continue();
  });
  try {
    await page.goto('/codex?group=my_chats&chat=' + chat, {waitUntil:'commit'});
    await expect(composer).toBeVisible();
    await expect(composer).toBeDisabled();
  } finally {
    enableScripts();
  }
  await composer.fill('Draft for the linked conversation.');
  await page.reload();
  await expect(composer).toHaveValue('Draft for the linked conversation.');
  expect(fixtures.requests).toHaveLength(0);
});

for(const action of ['stay','other','replace','branch']) test('recover missing Codex and preserve the draft on reload · '+action,async({page})=>{
  const mobile=action==='branch';
  if(mobile)await page.setViewportSize({width:390,height:850});
  const f=await fixture(page,false,false,true),chat='chat_native_saved',child='chat_branch_fixture';
  f.switchRoute('neuraldeep','codex-cli','nd-fixture');
  const draft='Keep this draft until I send it.',commits:any[]=[];
  let reviewed:any=null,receipt:any=null;
  await page.route('**/api/task-chat/v2/threads/*/transitions/**',async route=>{
    const op=new URL(route.request().url()).pathname.split('/').pop(),body=route.request().postDataJSON();
    const reply=(data:any)=>route.fulfill({json:{apiVersion:'1',requestId:'recovery-test',data}});
    if(op==='preview'){
      if(body.route.connectorId==='codex' && !body.recovery)return route.fulfill({status:409,json:{apiVersion:'1',error:{code:'codex_recovery_available',message:'The original Codex session cannot resume.',retryable:false,requestId:'recovery-test',details:{missingRevision:1,commands:1,lastExitCode:0}}}});
      reviewed=body;
      return reply({id:body.id,revision:2,version:'e'.repeat(64),expires:Date.now()+300000,resumes:false,
        current:{connectorId:'neuraldeep',transport:'codex-cli',modelId:'nd-fixture'},destination:body.route,
        workspace:{branch:'task/example',changedFiles:1},permissions:'Workspace approvals',billing:'Connected account',
        ...(body.recovery?.action==='branch'?{branch:{mode:body.recovery.mode,head:'3'.repeat(40),excluded:1,files:[{name:'response.json',status:'M'}]}}:{}),
        fit:{status:'ready',issues:[],checks:[],maxOutput:2048,maxCalls:8,observedCalls:2,recipientCalls:0,observedOutput:80,availableBytes:12500,remainingBytes:12000},
        context:{choices:[],selected:0,total:0,bytes:180,commands:1,observations:0,evidence:[],direct:true}});
    }
    if(op==='commit'){
      commits.push(body);
      if(action==='branch')f.addBranch(child);else f.switchRoute(reviewed.route.connectorId,reviewed.route.transport,reviewed.route.modelId);
      receipt={chatId:action==='branch'?child:chat,connectorId:reviewed.route.connectorId,revision:3,transitionId:body.id};
      if(action==='branch')return route.abort('failed');
      return reply(receipt);
    }
    return reply({state:'committed',receipt});
  });
  const url='/codex?group=my_chats&chat='+chat,composer=page.getByRole('textbox',{name:'Message Pritha'});
  await page.goto(url);await composer.fill(draft);
  await page.getByRole('button',{name:'Switch executor',exact:true}).click();
  await page.getByRole('button',{name:/Resume .*native-model/}).click();
  await page.getByRole('button',{name:'Review context',exact:true}).click();
  const panel=page.getByRole('region',{name:'Session recovery'});
  await expect(panel).toBeVisible();await page.reload();await expect(panel).toBeVisible();
  await expect(panel).toContainText('Latest exit code 0');
  expect(await panel.getByRole('button').count()).toBe(4);
  if(action==='stay')await panel.getByRole('button',{name:'Stay with NeuralDeep'}).click();
  else{
    if(action==='other'){
      await panel.getByRole('button',{name:'Choose another executor'}).click();
      await page.getByLabel('Destination provider',{exact:true}).selectOption('claude');
      await page.getByRole('button',{name:'Review context',exact:true}).click();
    }else if(action==='replace')await panel.getByRole('button',{name:'New Codex session in this thread'}).click();
    else{
      await panel.getByRole('button',{name:'Create a branch'}).click();
      await page.getByRole('combobox',{name:'Branch workspace'}).selectOption('selected');
      await page.getByRole('button',{name:'Review context',exact:true}).click();
      await page.getByRole('checkbox',{name:/response.json/}).check();
    }
    await page.getByRole('button',{name:action==='branch'?'Create reviewed branch':'Confirm switch',exact:true}).click();
  }
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp('chat='+(action==='branch'?child:chat)+'$'));
  await expect(composer).toHaveValue(draft);await page.reload();await expect(composer).toHaveValue(draft);
  if(action==='branch'){
    expect(reviewed.recovery).toMatchObject({action:'branch',missingRevision:1,mode:'selected',files:['response.json']});
    await page.goto(url);await expect(composer).toHaveValue(draft);
  }
  if(action==='other')expect(reviewed.route.connectorId).toBe('claude');
  if(action==='replace')expect(reviewed.recovery).toEqual({action:'replace',missingRevision:1});
  expect(commits).toHaveLength(action==='stay'?0:1);expect(f.requests).toHaveLength(0);expect(f.writes()).toBe(0);
});

for(const mobile of [false,true])test('create a branch at a paged dialogue message · '+(mobile?'mobile':'desktop'),async({page})=>{
  if(mobile){
    await page.setViewportSize({width:390,height:850});
    await page.addInitScript(()=>Object.defineProperty(navigator,'language',{get:()=>'ru-RU'}));
  }
  const f=await fixture(page,false,false,true),chat='chat_native_saved',child='chat_branch_paged',turnId='historical_turn';
  const label=mobile?'Создать ветку':'Create branch',now=new Date().toISOString();
  const msg=(id:string,role:string,markdown:string)=>({id,role,markdown,status:'completed',createdAt:now});
  const item=(id:string,role:string,text:string)=>({id,kind:role+'_message',status:'completed',message:msg(id,role,text)});
  const first=msg('user_header','user','Original question.'),early=item('early_answer','assistant','The first answer.'),
    clarification=item('clarification','user','One clarification.'),last=item('last_answer','assistant','Later answer only in the parent.');
  const chosen=mobile?clarification:early;
  const branchPoint={turnId,messageId:chosen.id,role:chosen.message.role,preview:chosen.message.markdown};
  const turn={turnId,userMessage:first,items:[last],status:'completed',startedAt:now,completedAt:now,pendingRequestIds:[],error:null};
  const data=(value:unknown)=>({apiVersion:'1',requestId:'branch-browser',data:value});
  const parentTurn=mobile?{...turn,conversation:{order:1,revision:1,connectorId:'codex',earlierMessages:'older-dialogue'}}:
    {...turn,history:{sourceMode:'native',itemsState:'not_loaded',itemsRef:'all-items',moreDialogue:true,firstUserItemId:'native_user'}};
  const retained=mobile?[early,clarification]:[early];
  await page.route('**/api/codex-chat/v1/threads/*/history?*',route=>{
    const isChild=route.request().url().includes('/'+child+'/');
    return route.fulfill({json:data({data:[isChild?{...turn,items:retained,conversation:{order:1,revision:1,connectorId:'codex',earlierMessages:null}}:parentTurn],
      hasOlder:false,olderCursor:null,hasNewer:false,newerCursor:null})});
  });
  await page.route('**/history/turns/*/items?*',route=>{
    const activity=new URL(route.request().url()).searchParams.has('activity');
    return route.fulfill({json:data({data:activity?[]:mobile?[early,clarification]:[item('native_user','user',first.markdown),early,clarification,last],nextCursor:null})});
  });
  await page.route('**/api/codex-chat/v1/threads/'+child,route=>route.fulfill({json:data({...f.detail(child),
    conversation:{revision:2,segmentCount:2,connectorId:mobile?'neuraldeep':'codex',parent:{chatId:chat,event:51,point:branchPoint}}})}));
  const reviews:any[]=[],commits:any[]=[];
  await page.route('**/api/task-chat/v2/threads/*/transitions/**',route=>{
    const body=route.request().postDataJSON(),operation=new URL(route.request().url()).pathname.split('/').pop();
    if(operation==='commit'){
      commits.push(body);f.addBranch(child);
      return route.fulfill({json:data({chatId:child,revision:2,transitionId:body.id,connectorId:reviews.at(-1).route.connectorId,branchPoint})});
    }
    reviews.push(body);
    return route.fulfill({json:data({id:body.id,version:'a'.repeat(64),expires:Date.now()+300000,revision:1,resumes:false,
      destination:body.route,current:{connectorId:'codex',transport:'codex-app-server',modelId:'native-model'},branchPoint,
      branch:{mode:body.branch.mode,head:'1234567890abcdef',excluded:0,files:[{name:'example.txt',status:'M'}]},
      workspace:{branch:'task/example',changedFiles:1},permissions:'Workspace approvals',billing:'Connected account',
      fit:{status:'ready',issues:[],checks:[],maxCalls:4,maxOutput:2000,observedCalls:0,recipientCalls:0,observedOutput:8,availableBytes:10000,remainingBytes:9000},
      context:{choices:[first,...retained.map(x=>x.message)].map(x=>({id:x.id,role:x.role,preview:x.markdown,included:true})),
        selected:retained.length+1,total:retained.length+1,source:null,evidence:[],more:false,bytes:120,commands:0,observations:0,direct:true}})});
  });
  const url='/codex?group=my_chats&chat='+chat,composer=page.getByRole('textbox',{name:'Message Pritha'});
  await page.goto(url);await composer.fill('Draft written after the selected message.');
  await expect(page.getByRole('button',{name:label,exact:true})).toHaveCount(2);
  await page.getByRole('button',{name:'Show earlier messages in this turn'}).click();
  await expect(page.getByRole('button',{name:label,exact:true})).toHaveCount(4);
  await page.locator('article').filter({hasText:chosen.message.markdown}).getByRole('button',{name:label,exact:true}).click();
  const dialog=page.getByRole('dialog',{name:label,exact:true});
  await expect(dialog.getByRole('region',{name:'Branch history'})).toContainText(chosen.message.markdown);
  await expect(dialog.getByRole('button',{name:'Review context'})).toBeDisabled();
  const modes=dialog.getByRole('combobox',{name:'Branch workspace'});
  expect(await modes.locator('option').evaluateAll(options=>options.map(o=>(o as HTMLOptionElement).value))).toEqual(['','shared','clean','selected']);
  await modes.selectOption(mobile?'selected':'clean');
  if(mobile){
    await dialog.getByLabel('Destination provider',{exact:true}).selectOption('neuraldeep');
    await dialog.getByLabel('Destination model',{exact:true}).selectOption('gpt-oss-120b');
  }
  await dialog.getByRole('button',{name:'Review context'}).click();
  if(mobile)await dialog.getByRole('checkbox',{name:/example.txt/}).check();
  await expect(dialog).toContainText('1234567890ab');
  await expect(dialog).not.toContainText(last.message.markdown);
  await dialog.getByRole('button',{name:'Create reviewed branch'}).click();
  await expect(page).toHaveURL(new RegExp('chat='+child+'$'));
  await expect(composer).toHaveValue('');await page.reload();
  await expect(page.getByRole('link',{name:'parent thread'})).toHaveAttribute('href','?group=my_chats&chat='+chat);
  await expect(page.locator('article').filter({hasText:chosen.message.markdown})).toHaveCount(1);
  await expect(page.locator('article').filter({hasText:last.message.markdown})).toHaveCount(0);
  await page.getByRole('link',{name:'parent thread'}).click();await expect(composer).toHaveValue('Draft written after the selected message.');
  expect(reviews.at(-1).branch).toEqual({turnId,messageId:chosen.id,mode:mobile?'selected':'clean',files:mobile?['example.txt']:[]});
  expect(reviews.at(-1).route.modelId).toBe(mobile?'gpt-oss-120b':'native-model');
  expect(commits).toHaveLength(1);expect(f.requests).toHaveLength(0);
});
