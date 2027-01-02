import {test,expect} from '@playwright/test';

test('new Voice Control tasks save their own validated transport and model across reload',async({page})=>{
  const expected={connectorId:'deepseek',transport:'deepseek-harness',modelId:'voice-model'};
  let saved:typeof expected|null=null, revision=3;
  await page.route('**/api/task-runtime/assignments*',async route=>{
    const request=route.request(),params=new URL(request.url()).searchParams;
    if(params.get('models')==='voice.delegate'){
      const models=params.get('transport')===expected.transport ? [{id:expected.modelId}] : [{id:'cli-only'}];
      return route.fulfill({json:{ok:true,data:{models}}});
    }
    if(request.method()==='POST'){
      const patch=request.postDataJSON();
      expect(patch).toEqual({function:'voice.delegate',route:saved ? null : expected,expectedRevision:revision});
      saved=patch.route;revision++;
    }
    await route.fulfill({json:{ok:true,data:{revision,voiceDelegate:saved,taskChat:null,summary:null,
      helpPage:null,textDirect:null,projectVerified:true,rules:{global:'ask',project:'inherit'},effective:{mode:'ask',source:'global',version:0}}}});
  });
  await page.goto('/settings#providers');
  const form=page.locator('section.function-assignments:visible').getByRole('group',{name:'Voice Control tasks · voice.delegate'});
  const provider=form.getByLabel('Voice Control tasks provider'), transport=form.getByLabel('Voice Control tasks transport');
  const model=form.getByLabel('Voice Control tasks model'),save=form.getByRole('button',{name:'Save Voice Control tasks assignment'});
  await expect(provider).toHaveValue('');
  await expect(provider.locator('option[value="cursor"],option[value="google"]')).toHaveCount(0);
  await provider.selectOption(expected.connectorId);await model.selectOption('cli-only');
  await transport.selectOption(expected.transport);await expect(model).toHaveValue('');await expect(save).toBeDisabled();
  await model.selectOption(expected.modelId);await save.click();await expect(form.getByRole('button',{name:/Reverify/})).toBeEnabled();
  await page.reload();await expect(provider).toHaveValue(expected.connectorId);await expect(transport).toHaveValue(expected.transport);await expect(model).toHaveValue(expected.modelId);
  await provider.selectOption('');await save.click();await expect(save).toBeDisabled();expect(saved).toBeNull();
});

test('the Voice question sandbox is saved only for the native Codex CLI route',async({page})=>{
  const native={connectorId:'codex',transport:'codex-cli',modelId:'gpt-6-astra'};
  let saved:typeof native & {questionSandbox?:string}={...native},revision=3;
  await page.route('**/api/task-runtime/assignments*',async route=>{
    const request=route.request();
    if(new URL(request.url()).searchParams.has('models')) {
      return route.fulfill({json:{ok:true,data:{models:[{id:native.modelId}]}}});
    }
    if(request.method()==='POST') {
      const patch=request.postDataJSON();
      expect(patch.function).toBe('voice.delegate');expect(patch.expectedRevision).toBe(revision);
      saved=patch.route;revision++;
    }
    return route.fulfill({json:{ok:true,data:{revision,voiceDelegate:saved,taskChat:null,summary:null,
      rules:{global:'ask',project:'inherit'},effective:{mode:'ask',source:'global',version:0}}}});
  });
  await page.goto('/settings');
  const form=page.locator('section.function-assignments:visible').getByRole('group',{name:'Voice Control tasks · voice.delegate'});
  const sandbox=form.getByRole('combobox',{name:'Sandbox for new analysis questions'});
  const transport=form.getByLabel('Voice Control tasks transport');
  const providerPanel=page.getByTestId('provider-settings').filter({visible:true});
  const save=form.getByRole('button',{name:'Save Voice Control tasks assignment',exact:true});
  async function saveAndReload(route:typeof saved) {
    // The Codex panel above this form expands when its runtime settings arrive.
    await expect(providerPanel.getByLabel('Deep task primary transport',{exact:true})).toBeVisible();
    const expectedRevision=revision;
    const [response]=await Promise.all([
      page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname==='/api/task-runtime/assignments'),
      save.click(),
    ]);
    expect(response.ok()).toBe(true);
    expect(response.request().postDataJSON()).toEqual({function:'voice.delegate',route,expectedRevision});
    await expect(form.getByRole('button',{name:'Reverify Voice Control tasks assignment',exact:true})).toBeEnabled();
    await page.reload();
    await expect(sandbox).toHaveValue(route.questionSandbox ?? 'inherit');
  }
  await expect(sandbox).toHaveValue('inherit');
  await sandbox.selectOption('read-only');
  await transport.selectOption('codex-app');await expect(sandbox).toHaveCount(0);
  await transport.selectOption('codex-cli');await expect(sandbox).toHaveValue('inherit');
  await form.getByLabel('Voice Control tasks model').selectOption(native.modelId);
  await sandbox.selectOption('read-only');
  await saveAndReload({...native,questionSandbox:'read-only'});
  await sandbox.selectOption('inherit');
  await saveAndReload(native);
  expect(revision).toBe(5);
});

test('an unfinished Local setup cannot replace the common Task Chat and Voice default',async({page})=>{
  expect(process.env.PRITHA_E2E_ISOLATED_STATE).toBe('1');
  const get=async()=>(await(await page.request.get('/api/task-runtime/settings')).json()).settings;
  const before=await get();
  const save=async(patch:Record<string,unknown>)=>page.request.post('/api/task-runtime/settings',{data:{expectedRevision:(await get()).revision,...patch}});
  try{
    expect((await save({connectorId:'local',preset:{modelId:'voice-e2e-local',baseUrl:'http://127.0.0.1:9/v1'}})).ok()).toBe(true);
    const configured=await get(),blocked=await save({activeConnectorId:'local'});
    expect(blocked.status()).toBe(400);expect((await blocked.json()).error).toBe('provider_default_not_ready');
    expect(await get()).toEqual(configured);expect(configured.activeConnectorId).toBe(before.activeConnectorId);
    await page.goto('/settings');const panel=page.locator('[data-testid="provider-settings"]:visible');
    await panel.getByRole('tab',{name:/^Local/}).click();
    await expect(panel.getByRole('button',{name:'Set default for tasks + Voice',exact:true})).toBeDisabled();
    await expect(panel).toContainText('Local is selected for setup; the saved default stays unchanged until you set it.');
  }finally{
    expect((await save({connectorId:'local',preset:{...before.providerPresets.local,baseUrl:before.providerPresets.local.baseUrl || null}})).ok()).toBe(true);
  }
});
