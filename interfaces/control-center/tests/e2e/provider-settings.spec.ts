import {test,expect,type Page} from '@playwright/test';

const ids=['codex','claude','openrouter','local','deepseek','google','cursor','neuraldeep'] as const;
const labels={codex:'Codex',neuraldeep:'NeuralDeep',claude:'Claude Code',openrouter:'OpenRouter',local:'Local',deepseek:'DeepSeek',google:'Google',cursor:'Cursor / Grok Build'};
const health=(connectorId:string)=>({connectorId,status:connectorId==='local'?'configured':'ready',version:'fixture',checkedAt:new Date().toISOString(),error:connectorId==='local'?{code:'provider_offline_unverified',message:'Network isolation has not been verified.'}:null,capabilities:{steer:false,interrupt:true,approvals:true,tools:true,attachments:{files:false,images:false},usage:'observed',resume:true,sandbox:'host-enforced',offline:false}});
const panel=(page:Page)=>page.locator('[data-testid="provider-settings"]:visible');
const select=async(page:Page,id:keyof typeof labels)=>{await panel(page).getByRole('tab',{name:new RegExp('^'+labels[id])}).click();};

for(const width of [390,1280])test(`NeuralDeep Search mode persists and rejects stale saves at ${width}px`,async({page,request})=>{
  const endpoint='/api/task-runtime/providers/neuraldeep/search';
  const original=(await(await request.get(endpoint)).json()).settings;
  try{
    let releaseAssignments!: () => void;
    const assignments = new Promise<void>(resolve => { releaseAssignments = resolve; });
    if (width === 1280) {
      await page.route('**/api/task-runtime/assignments', async route => { await assignments; await route.continue(); });
    }
    await page.setViewportSize({width,height:900});
    await page.goto('/settings');
    const surface=panel(page),mode=surface.getByLabel('NeuralDeep Search mode',{exact:true});
    if (width === 1280) {
      const tab = surface.getByRole('tab', {name: /^NeuralDeep/});
      await tab.scrollIntoViewIfNeeded();
      const box = (await tab.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      try {
        releaseAssignments();
        await expect(page.getByLabel('Task Chat default connection').filter({visible:true})).toBeVisible();
      } finally {
        await page.mouse.up();
      }
    } else {
      await select(page,'neuraldeep');
    }
    await expect(surface.getByRole('tab',{name:/^NeuralDeep/})).toHaveAttribute('aria-selected','true');
    if (width === 1280) {
      const local = surface.getByRole('tab',{name:/^Local/});
      await local.hover();
      await page.mouse.down();
      const box = (await local.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y - 12, {steps: 3});
      await page.mouse.up();
      await expect(local).toHaveAttribute('aria-selected','false');
    }
    await expect(mode).toBeEnabled();await mode.selectOption(original.mode==='requested'?'auto':'requested');await surface.getByRole('button',{name:'Save search mode',exact:true}).click();await expect(surface).toContainText('Search mode saved.');
    const current=(await(await request.get(endpoint)).json()).settings;expect(current.mode).not.toBe(original.mode);
    expect((await request.post(endpoint,{data:{mode:'off',expectedRevision:current.revision}})).ok()).toBe(true);
    await mode.selectOption('auto');if(current.mode==='auto')await mode.selectOption('requested');
    await surface.getByRole('button',{name:'Save search mode',exact:true}).click();await expect(surface).toContainText('Search settings changed elsewhere.');
    await surface.getByRole('button',{name:'Reload search mode',exact:true}).click();await expect(mode).toHaveValue('off');expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  }finally{const saved=(await(await request.get(endpoint)).json()).settings;expect((await request.post(endpoint,{data:{mode:original.mode,expectedRevision:saved.revision}})).ok()).toBe(true);}
});
async function fixtures(page:Page){
  // Readiness and activation are synthetic UI fixtures here. The real server's
  // refusal/atomic commit boundary is exercised by provider-default-activation
  // and task-provider-settings-api; no production readiness bypass is installed.
  let activeConnectorId='codex';
  await page.route('**/api/task-runtime/settings',async route=>{
    if(route.request().method()==='POST'){
      const patch=route.request().postDataJSON();
      if(patch.activeConnectorId===undefined)return route.continue();
      const response=await page.request.post('/api/task-runtime/settings',{data:{expectedRevision:patch.expectedRevision}});
      const payload=await response.json();if(response.ok()){activeConnectorId=patch.activeConnectorId;payload.settings.activeConnectorId=activeConnectorId;}
      return route.fulfill({status:response.status(),json:payload});
    }
    const response=await route.fetch(),payload=await response.json();if(payload.settings)payload.settings.activeConnectorId=activeConnectorId;
    return route.fulfill({response,json:payload});
  });
  await page.route('**/api/realtime/engine',async route=>{
    if(route.request().method()!=='GET')return route.continue();
    const response=await route.fetch(),payload=await response.json();
    if(payload.voice){payload.voice.connectorId=activeConnectorId;if(payload.voice.preference==='auto')payload.voice.engine=activeConnectorId==='neuraldeep'?'neuraldeep':'openai';}
    return route.fulfill({response,json:payload});
  });
  await page.route('**/api/task-runtime/providers',route=>route.fulfill({json:{ok:true,providers:ids.map(health)}}));
  await page.route(/\/api\/task-runtime\/providers\/[^/?]+$/,async route=>{
    const id=new URL(route.request().url()).pathname.split('/').at(-1)!;
    if(route.request().method()==='POST')return route.fulfill({json:{ok:true,stored:true}});
    const models=(id==='openrouter'?['vendor/alpha','vendor/beta']:id==='claude'?['claude-fixture']:id==='local'?['local-fixture']:id==='deepseek'?['deepseek-flash','deepseek-v4-pro']:id==='google'?['gemini-fixture']:id==='cursor'?['auto','grok-fixture-exact']:['nd-fixture']).map(id=>({id,label:id==='auto'?'Model chosen by client':id,efforts:['default','none','low','medium','high','xhigh'],contextTokens:32768,outputTokens:8192,tools:true,thinkingBudget:true}));
    return route.fulfill({json:{ok:true,credentials:{configured:false,status:'missing',source:'macos_keychain',maskedValue:''},provider:{...health(id),...(id==='google'?{executor:'linux'}:id==='cursor'?{billing:{source:'native-account',tier:'Fixture'}}:{}),models,shortlist:id==='openrouter'?models.map(({id})=>({id,available:true})):[],account:id==='openrouter'?{usageUsd:4,limitUsd:null,remainingUsd:null,isFreeTier:false}:id==='deepseek'?{isAvailable:true,balances:{USD:3.25,CNY:9}}:id==='neuraldeep'?{limits:{billingMode:'subscription',parallelLimit:2,wallet:{balanceRub:10}}}:null,discovery:id==='local'?[{endpoint:'http://127.0.0.1:11434/v1',status:'reachable',models}]:[]}}});
  });
}
test.beforeEach(async({page,request})=>{
  expect(process.env.PRITHA_E2E_ISOLATED_STATE).toBe('1');await fixtures(page);
  let settings=(await(await request.get('/api/task-runtime/settings')).json()).settings;
  for(const connectorId of ['openrouter','claude']){
    const response=await request.post('/api/task-runtime/settings',{data:{expectedRevision:settings.revision,connectorId,preset:{modelId:connectorId==='claude'?'sonnet':'',reasoningEffort:connectorId==='claude'?'medium':'default',timeoutMs:1800000,thinkingBudget:null,...(connectorId==='claude'?{authMode:'api-key'}:{})}}});
    expect(response.ok()).toBe(true);settings=(await response.json()).settings;
  }
});
// Settings refreshes may still be in flight after the last assertion. Remove
// fixture handlers before closing the page rather than failing during teardown.
test.afterEach(async({page})=>{await page.unrouteAll({behavior:'ignoreErrors'});});
for(const width of [390,1440])test(`Claude native session keeps API keys separate and offers only the explicit terminal sign-in at ${width}px`,async({page,request})=>{
  let credentialWrites=0;
  await page.route('**/api/task-runtime/providers/claude',async route=>{
    if(route.request().method()!=='GET'){credentialWrites++;return route.fulfill({status:400,json:{ok:false}});}
    const settings=(await(await request.get('/api/task-runtime/settings')).json()).settings;
    const native=settings.providerPresets.claude.authMode==='local-cli-session';
    return route.fulfill({json:{ok:true,credentials:{configured:false,status:'not-applicable',source:native?'native-cli':null,maskedValue:''},provider:{...health('claude'),models:[{id:'sonnet',efforts:['medium']}],...(native?{authMode:'local-cli-session',nativeSession:{status:'pending-auth',loginCommand:"'/fixture/node' '/fixture/Pritha/scripts/claude-auth.mjs' login"}}:{})}}});
  });
  await page.setViewportSize({width,height:960});await page.goto('/settings');await select(page,'claude');const surface=panel(page);
  await expect(surface.getByLabel('Claude Code API key',{exact:true})).toBeVisible();await surface.getByLabel('Claude authentication').selectOption('local-cli-session');
  await expect(surface.getByLabel('Claude Code API key',{exact:true})).toHaveCount(0);await expect(surface).toContainText('Save the local session preset');
  await surface.getByRole('button',{name:'Save preset',exact:true}).click();await expect(surface.getByRole('button',{name:'Copy sign-in command'})).toBeVisible();
  await expect(surface).toContainText('claude-auth.mjs');expect(credentialWrites).toBe(0);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await surface.getByLabel('Claude authentication').selectOption('api-key');await expect(surface.getByLabel('Claude Code API key',{exact:true})).toBeVisible();await expect(surface.getByRole('button',{name:'Copy sign-in command'})).toHaveCount(0);
});
for(const width of [1440,390])test(`provider panels preserve independent drafts and keys stay out of storage at ${width}px`,async({page,request})=>{
  await page.setViewportSize({width,height:960});await page.goto('/settings');const surface=panel(page);
  await expect(surface.getByRole('tab').locator('strong')).toHaveText(ids.map(id => labels[id]));
  await expect(surface.getByRole('tabpanel')).toHaveCount(1);
  await select(page,'openrouter');await surface.getByLabel('OpenRouter model',{exact:true}).fill('vendor/alpha');await surface.getByLabel('OpenRouter timeout seconds').fill('45');
  await surface.getByLabel('OpenRouter API key',{exact:true}).fill('PRIVATE_BROWSER_KEY_CANARY');
  await select(page,'claude');await surface.getByLabel('Claude Code model',{exact:true}).fill('claude-fixture');await surface.getByRole('button',{name:'Save preset',exact:true}).click();await expect(surface).toContainText('Preset saved.');
  await select(page,'openrouter');await expect(surface.getByLabel('OpenRouter model',{exact:true})).toHaveValue('vendor/alpha');await expect(surface.getByLabel('OpenRouter timeout seconds')).toHaveValue('45');await expect(surface.getByLabel('OpenRouter API key',{exact:true})).toHaveValue('');
  await surface.getByRole('button',{name:'Save preset',exact:true}).click();await expect(surface).toContainText('Preset saved.');
  const saved=(await(await request.get('/api/task-runtime/settings')).json()).settings;
  expect(saved.providerPresets.openrouter.modelId).toBe('vendor/alpha');expect(saved.providerPresets.openrouter.timeoutMs).toBe(45000);expect(saved.providerPresets.claude.modelId).toBe('claude-fixture');
  await expect(surface.getByLabel('OpenRouter account')).toContainText('Remaining: Unknown');
  await surface.getByLabel('OpenRouter API key',{exact:true}).fill('PRIVATE_BROWSER_KEY_CANARY');
  const submitted=page.waitForRequest(request=>request.method()==='POST' && request.url().endsWith('/providers/openrouter'));
  await surface.getByRole('button',{name:'Save key',exact:true}).click();expect((await submitted).postDataJSON()).toEqual({value:'PRIVATE_BROWSER_KEY_CANARY',confirmation:'save-openrouter-key'});await expect(surface.getByLabel('OpenRouter API key',{exact:true})).toHaveValue('');
  expect(await page.evaluate(()=>JSON.stringify([Object.entries(localStorage),Object.entries(sessionStorage)]))).not.toContain('PRIVATE_BROWSER_KEY_CANARY');await expect(surface).not.toContainText('PRIVATE_BROWSER_KEY_CANARY');
  await select(page,'local');await expect(surface.getByRole('button',{name:'Set default for tasks + Voice'})).toBeDisabled();await expect(surface.locator('input[type=password]')).toHaveCount(0);
  await select(page,'codex');await surface.getByRole('tab',{name:/^Codex/}).focus();await page.keyboard.press('End');await expect(surface.getByRole('tab',{name:/^NeuralDeep/})).toBeFocused();await expect(surface.getByRole('tab',{name:/^NeuralDeep/})).toHaveAttribute('aria-selected','true');
  await select(page,'cursor');
  await expect(surface).toContainText('Cursor / Grok Build account');
  await expect(surface.getByRole('button',{name:'Check Cursor status'})).toBeVisible();
  await expect(surface.locator('input[type=password]')).toHaveCount(0);
  await expect(surface.getByRole('button',{name:'Set default for tasks + Voice'})).toBeDisabled();
  await expect(surface.getByLabel('Grok Build model',{exact:true}).getByRole('option',{name:/Model chosen by client/})).toBeAttached();
  await select(page,'google');
  await expect(surface).toContainText('node scripts/google-antigravity/linux-setup.mjs login');
  await expect(surface.locator('input[type=password]')).toHaveCount(0);
  await expect(surface.getByLabel('Google model',{exact:true}).getByRole('option',{name:'gemini-fixture'})).toBeAttached();
  await select(page,'deepseek');
  await expect(surface.getByLabel('DeepSeek model',{exact:true})).toHaveValue('deepseek-flash');
  await expect(surface.getByLabel('DeepSeek API key',{exact:true})).toHaveValue('');
  await expect(surface.getByLabel('DeepSeek account')).toContainText('api.deepseek.com');
  await expect(surface.getByLabel('DeepSeek account')).toContainText('3.25 USD');
  await expect(surface.getByLabel('DeepSeek account')).toContainText('9 CNY');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await select(page,'openrouter');await surface.screenshot({path:`test-results/provider-settings-${width}.png`});
});

test('a stale browser save cannot overwrite a newer preset, and an invalid number keeps its draft',async({page,request})=>{
  await page.goto('/settings');const surface=panel(page);await select(page,'openrouter');await surface.getByLabel('OpenRouter model',{exact:true}).fill('vendor/beta');
  const before=(await(await request.get('/api/task-runtime/settings')).json()).settings;
  expect((await request.post('/api/task-runtime/settings',{data:{expectedRevision:before.revision,connectorId:'openrouter',preset:{modelId:'vendor/alpha'}}})).ok()).toBe(true);
  await surface.getByRole('button',{name:'Save preset',exact:true}).click();await expect(surface).toContainText('Settings changed elsewhere.');await expect(surface.getByLabel('OpenRouter model',{exact:true})).toHaveValue('vendor/beta');
  expect((await(await request.get('/api/task-runtime/settings')).json()).settings.providerPresets.openrouter.modelId).toBe('vendor/alpha');
  await surface.getByRole('button',{name:'Reload saved presets'}).click();await expect(surface.getByLabel('OpenRouter model',{exact:true})).toHaveValue('vendor/alpha');
  const timeout=surface.getByLabel('OpenRouter timeout seconds');await timeout.fill('');await timeout.blur();await surface.getByRole('button',{name:'Save preset',exact:true}).click();await expect(surface).toContainText('Enter a timeout from 10 to 3600');await expect(timeout).toHaveValue('');
});

for(const width of [390,1440])test(`setup selection is distinct from the committed Task Chat and Voice default at ${width}px`,async({page})=>{
  await page.setViewportSize({width,height:1000});await page.goto('/settings');const surface=panel(page);
  const button=surface.getByRole('button',{name:'Set default for tasks + Voice',exact:true});
  await select(page,'openrouter');await expect(surface).toContainText('OpenRouter is selected for setup');await expect(button).toBeDisabled();
  await surface.getByLabel('OpenRouter model',{exact:true}).fill('vendor/alpha');await expect(button).toBeDisabled();
  await surface.getByRole('button',{name:'Save preset',exact:true}).click();await expect(surface).toContainText('Preset saved.');await expect(button).toBeEnabled();
  await expect(surface.getByRole('tab',{name:/^Codex/})).toContainText('Default for tasks + Voice');
  await button.click();await expect(surface).toContainText('OpenRouter is the default for new tasks and Voice Control.');
  await expect(surface.getByRole('tab',{name:/^OpenRouter/})).toContainText('Default for tasks + Voice');
  await select(page,'claude');await expect(surface).toContainText('Claude Code is selected for setup');
  await expect(surface.getByRole('tab',{name:/^OpenRouter/})).toContainText('Default for tasks + Voice');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await surface.screenshot({path:`test-results/common-provider-default-${width}.png`});
});

test('an old Ready status cannot enable default activation while the saved preset is being rechecked',async({page})=>{
  let hold=false,release=()=>{};const gate=new Promise<void>(resolve=>release=resolve);
  await page.route('**/api/task-runtime/providers/claude',async route=>{if(hold && route.request().method()==='GET')await gate;return route.fallback();});
  await page.goto('/settings');await select(page,'claude');const surface=panel(page),button=surface.getByRole('button',{name:'Set default for tasks + Voice',exact:true});
  await expect(button).toBeEnabled();hold=true;
  await surface.getByLabel('Claude Code timeout seconds').fill('45');await surface.getByRole('button',{name:'Save preset',exact:true}).click();
  await expect(surface).toContainText('Preset saved.');await expect(button).toBeDisabled();
  release();await expect(button).toBeEnabled();
});

test('an unsaved credential blocks default activation and is cleared on panel switch',async({page})=>{
  await page.goto('/settings');await select(page,'claude');const surface=panel(page),button=surface.getByRole('button',{name:'Set default for tasks + Voice',exact:true});
  await expect(button).toBeEnabled();await surface.getByLabel('Claude Code API key',{exact:true}).fill('UNSAVED_KEY_CANARY');
  await expect(button).toBeDisabled();await expect(surface).toContainText('Finish and save your configuration first.');
  await select(page,'openrouter');await select(page,'claude');await expect(surface.getByLabel('Claude Code API key',{exact:true})).toHaveValue('');await expect(button).toBeEnabled();
});

test('unfinished native transport settings block choosing Codex as the new default',async({page})=>{
  await page.goto('/settings');await select(page,'openrouter');const surface=panel(page),button=surface.getByRole('button',{name:'Set default for tasks + Voice',exact:true});
  await surface.getByLabel('OpenRouter model',{exact:true}).fill('vendor/alpha');await surface.getByRole('button',{name:'Save preset',exact:true}).click();await expect(button).toBeEnabled();await button.click();
  await expect(surface).toContainText('OpenRouter is the default for new tasks and Voice Control.');await select(page,'codex');await expect(button).toBeEnabled();
  const transport=surface.getByLabel('Deep task primary transport',{exact:true}),saved=await transport.inputValue();
  await transport.selectOption(saved==='codex-app'?'codex-cli':'codex-app');await expect(button).toBeDisabled();
  await transport.selectOption(saved);await expect(button).toBeEnabled();
});

test('a server readiness refusal preserves the previous default and the configured draft',async({page})=>{
  await page.route('**/api/task-runtime/settings',async route=>{
    if(route.request().method()==='POST' && route.request().postDataJSON().activeConnectorId!==undefined)return route.fulfill({status:400,json:{ok:false,error:'provider_default_not_ready',message:'Finish configuring this provider. The previous default is preserved.'}});
    return route.fallback();
  });
  await page.goto('/settings');await select(page,'claude');const surface=panel(page);
  await surface.getByRole('button',{name:'Set default for tasks + Voice',exact:true}).click();
  await expect(surface).toContainText('The previous default is preserved.');await expect(surface.getByLabel('Claude Code model',{exact:true})).toHaveValue('sonnet');
  await expect(surface.getByRole('tab',{name:/^Codex/})).toContainText('Default for tasks + Voice');
});

test('provider changes refresh Auto voice and retain an unsaved voice draft with a current save revision',async({page,request})=>{
  const original=(await(await request.get('/api/realtime/engine')).json()).voice;
  const saveVoice=async(voiceEngine:string,chained=original.chained)=>{
    const current=(await(await request.get('/api/realtime/engine')).json()).voice;
    expect((await request.post('/api/realtime/engine',{data:{voiceEngine,chained,expectedRevision:current.revision}})).ok()).toBe(true);
  };
  try{
    await saveVoice('auto');await page.goto('/settings');
    const voice=page.getByLabel('Voice engine',{exact:true}).filter({visible:true}),surface=panel(page);
    await expect(voice).toBeEnabled();await voice.selectOption('neuraldeep');
    const timbre=page.getByLabel('NeuralDeep voice',{exact:true}).filter({visible:true});await timbre.selectOption('vivian');
    await select(page,'openrouter');await surface.getByLabel('OpenRouter model',{exact:true}).fill('vendor/alpha');
    await surface.getByRole('button',{name:'Save preset',exact:true}).click();await expect(surface).toContainText('Preset saved.');
    await surface.getByRole('button',{name:'Set default for tasks + Voice'}).click();await expect(surface).toContainText('OpenRouter is the default for new tasks and Voice Control.');
    await expect(page.getByText('Task provider updated. Your voice edits are retained.',{exact:true}).filter({visible:true})).toBeVisible();
    await expect(voice).toHaveValue('neuraldeep');await expect(timbre).toHaveValue('vivian');
    const save=page.getByRole('button',{name:'Save Voice Engine',exact:true}).filter({visible:true});
    await save.click();await expect(page.getByText('Voice engine saved. Reconnect to apply.',{exact:true}).filter({visible:true})).toBeVisible();
    expect((await(await request.get('/api/realtime/engine')).json()).voice.chained.voice).toBe('vivian');
    await voice.selectOption('auto');await save.click();await expect(save).toBeDisabled();
    // Reloading provider presets is explicit here because the voice save also
    // advances the shared document revision.
    await surface.getByRole('button',{name:'Reload saved presets'}).click();await select(page,'neuraldeep');
    await surface.getByRole('button',{name:'Set default for tasks + Voice'}).click();await expect(surface).toContainText('NeuralDeep is the default for new tasks and Voice Control.');
    await expect(voice).toHaveValue('auto');await expect(timbre).toHaveValue('vivian');
    await expect(page.getByLabel('Voice model',{exact:true}).filter({visible:true})).toHaveCount(0);
  }finally{
    await saveVoice(original.preference);
    const current=(await(await request.get('/api/task-runtime/settings')).json()).settings;
    expect((await request.post('/api/task-runtime/settings',{data:{expectedRevision:current.revision}})).ok()).toBe(true);
  }
});

test('voice settings conflicts preserve edits until an explicit reload',async({page,request})=>{
  const original=(await(await request.get('/api/realtime/engine')).json()).voice;
  const saveVoice=async(voiceEngine:string)=>{
    const current=(await(await request.get('/api/realtime/engine')).json()).voice;
    expect((await request.post('/api/realtime/engine',{data:{voiceEngine,expectedRevision:current.revision}})).ok()).toBe(true);
  };
  try{
    await saveVoice('auto');await page.goto('/settings');
    const voice=page.getByLabel('Voice engine',{exact:true}).filter({visible:true});await expect(voice).toBeEnabled();await voice.selectOption('openai');
    await saveVoice('neuraldeep');
    await page.getByRole('button',{name:'Save Voice Engine',exact:true}).filter({visible:true}).click();
    await expect(page.getByText(/Voice settings changed elsewhere\. Your edits are retained/).filter({visible:true})).toBeVisible();
    await expect(voice).toHaveValue('openai');
    await expect(page.getByRole('button',{name:'Save Voice Engine',exact:true}).filter({visible:true})).toBeDisabled();
    expect((await(await request.get('/api/realtime/engine')).json()).voice.preference).toBe('neuraldeep');
    await page.getByRole('button',{name:'Reload saved voice settings',exact:true}).filter({visible:true}).click();await expect(voice).toHaveValue('neuraldeep');
  }finally{await saveVoice(original.preference);}
});

for(const width of [1440,390])test(`image verification keeps the saved model and reports only confirmed readiness at ${width}px`,async({page,request})=>{
  const settings=(await(await request.get('/api/task-runtime/settings')).json()).settings,modelId=settings.providerPresets.neuraldeep.modelId;
  let verified=false,release:()=>void=()=>{};const gate=new Promise<void>(resolve=>release=resolve),sent:Array<any>=[];
  const imageHealth=()=>({...health('neuraldeep'),capabilities:{...health('neuraldeep').capabilities,attachments:{files:true,images:verified}}});
  await page.route('**/api/task-runtime/providers',route=>route.fulfill({json:{ok:true,providers:ids.map(id=>id==='neuraldeep'?imageHealth():health(id))}}));
  await page.route('**/api/task-runtime/providers/neuraldeep',route=>route.fulfill({json:{ok:true,credentials:{configured:true,status:'configured',source:'macos_keychain',maskedValue:'••••'},provider:{...imageHealth(),models:[{id:modelId,tools:true,visionAdvertised:true,inputModalities:['text','image']}]}}}));
  await page.route('**/api/task-runtime/providers/neuraldeep/attachments',async route=>{sent.push(route.request().postDataJSON());await gate;verified=true;await route.fulfill({json:{ok:true,verified:true,modelId,imageFormats:['image/png'],paidCalls:0}});});
  await page.setViewportSize({width,height:960});await page.goto('/settings');await select(page,'neuraldeep');const surface=panel(page),button=surface.getByRole('button',{name:'Verify image delivery',exact:true});
  await expect(button).toBeEnabled();await button.click();await expect(button).toBeDisabled();await expect(surface.getByRole('tab',{name:/^OpenRouter/})).toBeDisabled();
  await expect.poll(()=>sent.length).toBe(1);expect(sent[0]).toEqual({modelId,expectedRevision:settings.revision});release();
  await expect(surface).toContainText(`Original PNG delivery verified for ${modelId}.`);await expect(surface).toContainText('Original PNG delivery verified.');
  await page.reload();await select(page,'neuraldeep');await expect(panel(page)).toContainText('Original PNG delivery verified.');
  await panel(page).getByLabel('NeuralDeep timeout seconds').fill('45');await expect(panel(page).getByRole('button',{name:'Verify image delivery',exact:true})).toBeDisabled();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

for(const width of [390,1440])test(`Keychain save failures are actionable without exposing or retrying the key at ${width}px`,async({page})=>{
  let writes=0,error='provider_credential_access_denied';
  await page.route('**/api/task-runtime/providers/claude',async route=>{
    if(route.request().method()==='POST'){writes++;return route.fulfill({status:400,json:{ok:false,stored:false,error,message:'PRIVATE_RAW_KEYCHAIN_ERROR'}});}
    await route.fallback();
  });
  await page.setViewportSize({width,height:1000});await page.goto('/settings');await select(page,'claude');
  const surface=panel(page),input=surface.getByLabel('Claude Code API key',{exact:true}),save=surface.getByRole('button',{name:'Save key',exact:true});
  await input.fill('PRIVATE_PROVIDER_KEY_CANARY');await save.click();
  await expect(surface).toContainText('macOS Keychain denied access.');await expect(input).toHaveValue('');await expect(save).toBeDisabled();
  await expect(surface).not.toContainText('Re-enter it and try again.');await expect(surface).not.toContainText('PRIVATE_RAW_KEYCHAIN_ERROR');
  expect(writes).toBe(1);expect(await page.evaluate(()=>JSON.stringify(localStorage)+JSON.stringify(sessionStorage))).not.toContain('PRIVATE_PROVIDER_KEY_CANARY');
  error='provider_credential_write_timeout';await input.fill('ANOTHER_CANARY');await save.click();
  await expect(surface).toContainText('Keychain did not finish saving in time. Refresh status before trying again.');await expect(input).toHaveValue('');expect(writes).toBe(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

for(const width of [390,1440])test(`Keychain save confirmation reflects persistence rather than HTTP status at ${width}px`,async({page})=>{
  let writes=0,httpStatus=200,reply:Record<string,unknown>={ok:true,stored:false};
  await page.route('**/api/task-runtime/providers/claude',async route=>{
    if(route.request().method()==='POST'){writes++;return route.fulfill({status:httpStatus,json:reply});}
    await route.fallback();
  });
  await page.setViewportSize({width,height:1000});await page.goto('/settings');await select(page,'claude');
  const surface=panel(page),input=surface.getByLabel('Claude Code API key',{exact:true}),save=surface.getByRole('button',{name:'Save key',exact:true});
  await input.fill('UNCONFIRMED_SAVE_CANARY');await save.click();
  await expect(surface).toContainText('Saving could not be confirmed.');await expect(surface).not.toContainText('Key saved');await expect(input).toHaveValue('');expect(writes).toBe(1);
  httpStatus=503;reply={ok:false,stored:true,error:'provider_settings_unavailable'};
  await input.fill('STORED_STATUS_UNAVAILABLE_CANARY');await save.click();
  await expect(surface).toContainText('Key saved to this Pritha’s Keychain. Connection is not ready; refresh provider status.');await expect(input).toHaveValue('');expect(writes).toBe(2);
  httpStatus=200;reply={ok:true,stored:true,provider:{status:'ready'}};
  await input.fill('STORED_READY_CANARY');await save.click();
  await expect(surface).toContainText('Key saved to this Pritha’s Keychain.');await expect(surface).not.toContainText('Connection is not ready;');await expect(input).toHaveValue('');expect(writes).toBe(3);
  expect(await page.evaluate(()=>JSON.stringify(localStorage)+JSON.stringify(sessionStorage))).not.toContain('CANARY');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
