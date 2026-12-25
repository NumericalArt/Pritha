import {expect,test} from '@playwright/test';

const endpoint='/api/settings/cursor-sign-in';
test('Settings opens Cursor in the requesting browser and restores the pending link after reload',async({page,context})=>{
  const url='https://cursor.com/api/auth/login?example=browser-fixture';
  let phase='idle',starts=0;
  await context.route('https://cursor.com/**',r=>r.fulfill({contentType:'text/html',body:'<title>Cursor fixture</title>'}));
  await page.route('**'+endpoint,r=>{
    const action=r.request().headers()['x-pritha-cursor-action'];
    if(action==='prepare')return r.fulfill({json:{ok:true}});
    if(action==='start'){phase='waiting';starts++;}
    if(action==='cancel')phase='cancelled';
    return r.fulfill({json:phase==='waiting'?{state:phase,url,expiresAt:Date.now()+60000}:
      phase==='connected'?{state:phase,tier:'Fixture'}:{state:phase}});
  });
  const open=async()=>{
    await page.goto('/settings#providers');
    const cursor=page.getByRole('tab',{name:/^Cursor/});
    if(await cursor.count())await cursor.click();
  };
  await open();await page.getByRole('button',{name:'Connect Cursor',exact:true}).click();
  await expect(page.getByRole('link',{name:'Open Cursor in this browser'})).toBeVisible();
  await open();
  const link=page.getByRole('link',{name:'Open Cursor in this browser'});await expect(link).toHaveAttribute('rel','noopener noreferrer');
  const [tab]=await Promise.all([context.waitForEvent('page'),link.click()]);
  await expect(tab).toHaveURL(url);await tab.close();expect(starts).toBe(1);
  phase='connected';await expect(page.getByRole('status').filter({hasText:'Connected · Fixture'})).toBeVisible({timeout:10000});
  await expect(link).toHaveCount(0);
});

test('the Settings enrollment API issues a private browser cookie before starting the CLI',async({request})=>{
  const view=await request.get(endpoint);expect(view.ok()).toBe(true);expect((await view.json()).state).toBe('uninstalled');
  const missingCookie=await request.post(endpoint,{headers:{'X-Pritha-Cursor-Action':'start'}});expect(missingCookie.status()).toBe(400);
  const prepared=await request.post(endpoint,{headers:{'X-Pritha-Cursor-Action':'prepare'}});
  expect(prepared.ok()).toBe(true);expect(prepared.headers()['set-cookie']).toMatch(/HttpOnly/i);
  expect(prepared.headers()['set-cookie']).toMatch(/SameSite=Strict/i);expect(prepared.headers()['cache-control']).toContain('no-store');
  const start=await request.post(endpoint,{headers:{'X-Pritha-Cursor-Action':'start'}});expect((await start.json()).state).toBe('starting');
  await expect.poll(async()=>(await(await request.get(endpoint)).json()).state).toBe('uninstalled');
});
