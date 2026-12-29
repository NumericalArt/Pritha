import { test, expect } from '@playwright/test';
import { connectionReviewServer } from '../../../../tests/helpers/connection-review-server.mjs';

test('the owner confirms a factory-built function, then its suggested caller, through the candidate UI', async ({ request, page }) => {
  test.setTimeout(120000);
  const fixture = await connectionReviewServer();
  try {
    const api = fixture.base + '/api/agents/connections/recommendations';
    await expect.poll(async () => (await request.get(api).catch(() => null))?.status(), { timeout: 30000 }).toBe(403);
    expect((await request.post(api, { data: {} })).status()).toBe(403);
    const inspect = await request.get(api + '?agent=' + fixture.provider, { headers: { authorization: 'Operator ' + fixture.owner } });
    expect(inspect.status()).toBe(200);
    expect(inspect.headers()['cache-control']).toMatch(/\bno-store\b/);
    const [offer] = (await inspect.json()).recommendations;
    expect(offer?.reference).toBe('text.classify@1');
    await page.goto(fixture.base + '/agents/connections?agent=' + fixture.provider);
    await page.getByLabel('Owner session').fill(fixture.owner);
    await page.getByRole('button', { name: 'Load connections' }).click();
    const offers = page.getByRole('region', { name: 'Pritha recommendations' });
    await expect(offers.getByRole('heading', { name: 'Register text.classify@1' })).toBeVisible();
    await expect(offers).toContainText('Briefing Caller');
    await offers.getByText('Review interface and protected example').click();
    await expect(offers.locator('pre')).toContainText('ship the crate');
    await offers.getByRole('button', { name: 'Confirm read-only registration' }).click();
    await expect(offers.getByRole('heading', { name: 'Briefing Caller → Review Classifier' })).toBeVisible();
    await expect(offers).toContainText(fixture.caller + ' → ' + fixture.provider);
    expect((await request.post(api, { headers: { authorization: 'Operator ' + fixture.owner },
      data: { kind: 'register', agent: fixture.provider, lock: offer.reviewLock } })).status()).toBe(409);
    await expect(offers).toContainText('1000 tokens');
    await offers.getByRole('button', { name: 'Confirm connection' }).click();
    await expect(offers.getByRole('button')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Revoke grant' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Enable delegation for approved connections' })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole('heading', { name: 'Agent connections', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Family memory' })).toBeVisible();
  } finally { await fixture.close(); }
});
