import {expect,test} from '@playwright/test';

for (const width of [1280,390]) {
  test('independent function assignments retain a conflicted draft at '+width+'px',async({page})=>{
    await page.setViewportSize({width,height:900});
    let revision=10, conflict=true;
    const task={connectorId:'claude',transport:'claude-code',modelId:'claude-fixture'};
    const summary={connectorId:'neuraldeep',transport:'chat-completions',modelId:'summary-fixture',maxInputBytes:2048,maxOutputTokens:256};
    let savedTask:typeof task|null=null, savedSummary:typeof summary|null=null;
    const snapshot=()=>({revision,taskChat:savedTask,summary:savedSummary,profileDefault:{connectorId:'codex',transport:'codex-app-server',modelId:'codex-fixture'},
      projectVerified:true,threadVerified:false,rules:{global:'ask',project:'inherit',thread:'inherit'},effective:{mode:'ask',source:'global',version:0}});
    await page.route('**/api/codex-chat/v1/runtime?connectorId=claude',route=>route.fulfill({json:{data:{connectorId:'claude',selected:{modelId:task.modelId},models:[{id:task.modelId}]}}}));
    await page.route('**/api/task-runtime/assignments*',async route=>{
      const req=route.request();
      if(new URL(req.url()).searchParams.has('models')) return route.fulfill({json:{ok:true,data:{models:[{id:summary.modelId}]}}});
      if(req.method()==='POST') {
        const input=req.postDataJSON();
        if(input.function==='task.chat') {expect(input.route).toEqual(task);savedTask=input.route;}
        else {
          expect(input.route).toEqual(summary);
          if(conflict){conflict=false;revision++;return route.fulfill({status:409,json:{ok:false}});}
          savedSummary=input.route;
        }
        expect(input.expectedRevision).toBe(revision);revision++;
      }
      return route.fulfill({json:{ok:true,data:snapshot()}});
    });
    await page.goto('/settings#providers');
    const card=page.locator('section.function-assignments:visible');
    await expect(card).toHaveCount(1);
    await card.getByLabel('Task Chat default connection').selectOption('claude');
    await expect(card.getByLabel('Task Chat default model')).toHaveValue(task.modelId);
    await card.getByRole('button',{name:'Save Task Chat default'}).click();
    await expect.poll(()=>savedTask).toEqual(task);
    await card.getByLabel('Summary connection').selectOption('neuraldeep');
    await card.getByLabel('Summary model').selectOption('summary-fixture');
    await card.getByLabel('Summary input bytes').fill('2048');
    await card.getByLabel('Summary output tokens').fill('256');
    await card.getByRole('button',{name:'Save summary assignment'}).click();
    await expect(card.getByRole('status')).toContainText('Your draft is here');
    await expect(card.getByLabel('Summary output tokens')).toHaveValue('256');
    await expect(card.getByRole('button',{name:'Save summary assignment'})).toBeDisabled();
    await card.getByRole('button',{name:'Review current settings'}).click();
    await card.getByRole('button',{name:'Save summary assignment'}).click();
    await expect.poll(()=>savedSummary).toEqual(summary);
    await expect(card.getByLabel('Task Chat default connection')).toHaveValue('claude');
    await expect(card.getByLabel('Project summary consent')).toHaveValue('inherit');
    await expect(card).toContainText('Ask every time (global rule, version 0)'.replace('global','instance'));
  });
}

test('the installed test settings route enforces scope and compare-and-swap',async({request})=>{
  const url='/api/task-runtime/assignments';
  const get=async()=>(await (await request.get(url)).json()).data;
  const before=await get();
  expect(before.projectVerified).toBe(true);
  const post=(body:unknown)=>request.post(url,{data:body});
  const revised=await post({expectedRevision:before.revision,level:'project',mode:'ask'});
  expect(revised.status()).toBe(200);
  expect((await revised.json()).data.effective.source).toBe('project');
  expect((await post({expectedRevision:before.revision,level:'project',mode:'inherit'})).status()).toBe(409);
  expect((await post({expectedRevision:(await get()).revision,level:'project',mode:'ask',projectId:'from-browser'})).status()).toBe(400);
  const restored=await post({expectedRevision:(await get()).revision,level:'project',mode:before.rules.project});
  expect(restored.status()).toBe(200);
  const after=await get();expect(after.taskChat).toEqual(before.taskChat);expect(after.summary).toEqual(before.summary);
});

test('the Task Chat default saves a new harness for the same Local model',async({page})=>{
  const model='local-fixture';let revision=1,transport='codex-cli';
  await page.route('**/api/codex-chat/v1/runtime?*',route=>route.fulfill({json:{data:{connectorId:'local',selected:{modelId:model},models:[{id:model}]}}}));
  await page.route('**/api/task-runtime/assignments*',route=>{
    if(route.request().method()==='POST'){
      const patch=route.request().postDataJSON();
      expect(patch.route).toEqual({connectorId:'local',modelId:model,transport:'chat-completions-tools'});
      expect(patch.expectedRevision).toBe(revision);revision++;transport=patch.route.transport;
    }
    return route.fulfill({json:{ok:true,data:{revision,taskChat:{connectorId:'local',modelId:model,transport},summary:null,
      rules:{global:'ask',project:'inherit',thread:'inherit'},effective:{mode:'ask',source:'global',version:0}}}});
  });
  await page.goto('/settings#providers');const card=page.locator('section.function-assignments:visible');
  await card.getByLabel('Task Chat default transport').selectOption('chat-completions-tools');
  await card.getByRole('button',{name:'Save Task Chat default'}).click();await expect.poll(()=>revision).toBe(2);
  await page.reload();await expect(card.getByLabel('Task Chat default transport')).toHaveValue('chat-completions-tools');
  await expect(card.getByLabel('Task Chat default model')).toHaveValue(model);
});
