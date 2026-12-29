import { test, expect, type APIRequestContext } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { reviewFamilyGrant, revokeFamilyConnection, type FamilyContext } from '../../../../scripts/family-memory/access.mjs';
import { openOperatorSession } from '../../../../scripts/lib/operator-session.mjs';

async function availablePort() {
  const listener = net.createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = (listener.address() as net.AddressInfo).port;
  await new Promise<void>(resolve => listener.close(() => resolve()));
  return port;
}

async function prepareChild(context: Required<FamilyContext>, mode: 'create' | 'reuse', dictionary: string) {
  const project = fs.mkdtempSync(path.join(context.agentParent, 'family-' + mode + '-'));
  const id = path.basename(project), key = randomUUID(), port = await availablePort();
  const url = 'http://127.0.0.1:' + port;
  const contracts = path.join(context.stateRoot, 'agents', 'contracts');
  const contractFile = path.join(contracts, id + '.md');
  const contract = fs.readFileSync(path.join(contracts, 'fixture-managed.md'), 'utf8')
    .replaceAll('fixture-managed', id).replaceAll('Fixture Managed', id);
  fs.writeFileSync(contractFile, contract + '\n## Shared family memory\n\n- Dictionary decision: ' + mode
    + '\n- Dictionary name: ' + dictionary + '\n- Dictionary role: curator\n');
  fs.mkdirSync(path.join(project, 'scripts'));
  fs.mkdirSync(path.join(project, 'operations'));
  fs.writeFileSync(path.join(project, 'AGENTS.md'), '# Disposable metric dictionary agent\n');
  fs.copyFileSync(path.join(context.root, 'scripts/family-memory/child-client.mjs'), path.join(project, 'scripts/family-memory.mjs'));
  fs.writeFileSync(path.join(project, 'scripts/server.mjs'), `
import http from 'node:http';
import { familyMemory } from './family-memory.mjs';
const server = http.createServer(async (req, res) => {
  if (req.url === '/health') { res.end('{"status":"ok"}'); return; }
  if (req.method !== 'POST' || req.headers['x-fixture-key'] !== ${JSON.stringify(key)}) { res.writeHead(403).end(); return; }
  if (req.url === '/stop') { res.end('{}', () => { server.close(); server.closeAllConnections(); }); return; }
  try {
    let text = '';
    for await (const chunk of req) { text += chunk; if (text.length > 8192) throw Error(); }
    res.end(JSON.stringify(await familyMemory(JSON.parse(text))));
  } catch (error) { res.writeHead(400).end(JSON.stringify({error:error.code || 'invalid_request'})); }
});
server.listen(${port}, '127.0.0.1');
setTimeout(() => { server.close(); server.closeAllConnections(); }, 75000).unref();
`);
  fs.writeFileSync(path.join(project, 'scripts/stop.mjs'),
    "const res = await fetch(" + JSON.stringify(url + '/stop') + ",{method:'POST',headers:{'x-fixture-key':" + JSON.stringify(key) + "}}); if (!res.ok) process.exitCode = 1;\n");
  const command = (entry: string) => ({ argv: [process.execPath, 'scripts/' + entry], cwd: '.', control_center_managed: true, timeout_ms: 5000 });
  fs.writeFileSync(path.join(project, 'operations/manifest.json'), JSON.stringify({
    version: 1, agent: id, agent_id: id, agent_kind: 'service', runtime_family: 'api', service_mode: 'process',
    control_center_managed: true, control_center_contract: { status: 'implemented', required: true, agent_id: id },
    local_upstream_url: url, health_url: url + '/health', outcome_status: 'implemented', blockers: [],
    start_command: { ...command('server.mjs'), background: true, readiness: { kind: 'health_url', url: url + '/health' } },
    stop_command: command('stop.mjs'),
  }));
  return {
    id, grant() {
      const review = reviewFamilyGrant(context, id);
      reviewFamilyGrant(context, id, review.contractHash);
    },
    async call(request: APIRequestContext, data: object) {
      const response = await request.post(url + '/metric', { data, headers: { 'x-fixture-key': key } });
      const result = await response.json();
      expect(response.status(), JSON.stringify(result)).toBe(200);
      return result;
    },
    async dispose() {
      await fetch(url + '/stop', { method: 'POST', headers: { 'x-fixture-key': key }, signal: AbortSignal.timeout(1000) }).catch(() => {});
      revokeFamilyConnection(context, id, true);
      fs.rmSync(contractFile, { force: true });
      fs.rmSync(project, { recursive: true, force: true });
    },
  };
}

test('two managed agents publish and revise a metric and the owner sees their dictionary and access', async ({ request, page }) => {
  test.setTimeout(60000);
  expect(process.env.PRITHA_E2E_ISOLATED_STATE).toBe('1');
  expect(process.env.PRITHA_INSTANCE_ID).toBe('chat-evolution-test');
  const context = { root: process.env.PRITHA_ROOT!, stateRoot: process.env.PRITHA_STATE_ROOT!, agentParent: process.env.PRITHA_AGENT_PARENT! };
  const action = async (id: string, operation: 'start' | 'stop') => {
    const route = '/api/agents/' + id + '/actions/' + operation;
    const plan = await (await request.get(route + '/plan')).json();
    expect(plan.actionEnabled, JSON.stringify(plan.blockers)).toBe(true);
    const response = await request.post(route, { data: { confirmation: plan.confirmation?.requiredPhrase || '' } });
    return response.json();
  };
  const dictionary = 'metrics-' + randomUUID();
  const a = await prepareChild(context, 'create', dictionary);
  let b: Awaited<ReturnType<typeof prepareChild>> | undefined;
  try {
    const blocked = await action(a.id, 'start');
    expect(blocked.status, JSON.stringify(blocked.errors)).toBe('blocked');
    expect(blocked.errors.join(' ')).toContain('dictionary grant');
    a.grant();
    expect((await action(a.id, 'start')).status).toBe('running');
    b = await prepareChild(context, 'reuse', dictionary);
    b.grant();
    expect((await action(b.id, 'start')).status).toBe('running');
    const key = 'metrics.active-client';
    const first = await a.call(request, { action: 'propose', key, baseRevision: 0, definition: 'Purchase within 90 days.', source: 'policy.v1', requestId: 'draft' });
    await a.call(request, { action: 'publish', proposalId: first.proposalId, requestId: 'accept' });
    expect((await action(a.id, 'stop')).status).toBe('stopped');
    const found = await b.call(request, { action: 'search', query: 'purchase' });
    expect(found.matches).toMatchObject([{ dictionary, key, revision: 1, author: a.id, definition: 'Purchase within 90 days.' }]);
    const next = await b.call(request, { action: 'propose', key, baseRevision: 1, definition: 'Purchase within 60 days.', source: 'policy.v2', requestId: 'edit' });
    expect((await request.get('/api/agents/family-memory')).status()).toBe(403);
    await page.goto('/agents/family-memory');
    await page.getByLabel('Owner session').fill(openOperatorSession(context.stateRoot, context.root).credential);
    await page.getByRole('button', { name: 'Load dictionaries' }).click();
    await page.getByRole('combobox', { name: 'Dictionary', exact: true }).selectOption(dictionary);
    const entries = page.getByRole('region', { name: 'Dictionary entries' });
    const proposals = page.getByRole('region', { name: 'Pending proposals' });
    const rights = page.getByRole('region', { name: 'Dictionary access' });
    await expect(entries).toContainText('Purchase within 90 days.');
    await expect(proposals).toContainText('Purchase within 60 days.');
    for (const child of [a, b]) await expect(rights.getByRole('row').filter({ hasText: child.id })).toHaveText(child.id + 'curatoractive');
    await page.getByLabel('Find an entry').fill('absent key');
    await expect(entries).toContainText('No entries match this search.');
    await page.getByLabel('Find an entry').fill('');
    expect(await b.call(request, { action: 'publish', proposalId: next.proposalId, requestId: 'accept' })).toMatchObject({ revision: 2 });
    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect(entries).toContainText('Purchase within 60 days.');
    await expect(entries).toContainText('Revision 2');
    await expect(proposals).toContainText('No proposals awaiting publication.');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(entries).toContainText('Purchase within 60 days.');
    await expect(rights.getByRole('table')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Agent connections' })).toBeVisible();
    expect((await action(a.id, 'start')).status).toBe('running');
    expect(await a.call(request, { action: 'get', key, revision: 1 })).toMatchObject({ status: 'superseded', currentRevision: 2 });
    expect(await a.call(request, { action: 'get', key })).toMatchObject({ revision: 2, author: b.id, definition: 'Purchase within 60 days.' });
    for (const child of [a, b]) expect((await action(child.id, 'stop')).status).toBe('stopped');
  } finally {
    await Promise.all([a.dispose(), b?.dispose()]);
  }
});
