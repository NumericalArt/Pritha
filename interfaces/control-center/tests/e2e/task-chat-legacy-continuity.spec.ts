import { devices, expect, test, type Page } from '@playwright/test';
import { TaskConversations, conversationWorkspace, conversationId, type TaskSession } from '../../../../scripts/lib/task-conversations.mjs';
import { resolvePrithaRoot, resolvePrithaStateRoot, resolvePrithaStatePathFrom } from '../../../../scripts/lib/paths.mjs';
import type { ThreadSummary } from '../../src/lib/codex-chat/types';

const chat = 'chat_stage105legacy';
const count = 77;
const messages = Array.from({ length: count }, (_, i) => ['Fixture question ' + (i + 1) + '.', 'Fixture answer ' + (i + 1) + '.']);

// No native session backs this saved ledger. Every browser opens the same
// conversation through the candidate's normal redirect, detail and history APIs.
function seedHistory() {
  expect(process.env.PRITHA_E2E_ISOLATED_STATE).toBe('1');
  const root = resolvePrithaRoot();
  const stateRoot = resolvePrithaStateRoot({ root });
  const file = resolvePrithaStatePathFrom({ root, stateRoot }, 'private', 'task-chat', 'conversations', 'history.sqlite');
  const store = new TaskConversations({ stateRoot, file });
  try {
    if (store.active(chat)?.revision === 3) return;
    const codex: TaskSession = {
      chatId: chat, clientThreadId: 'legacy-source', connectorId: 'codex', modelId: 'fixture-codex', transport: 'app_server',
      runtimeId: 'desktop_bundled', nativeId: 'legacy-native', storage: 'fixture-codex-storage', account: null,
      ...conversationWorkspace(root, root)
    };
    const local: TaskSession = {
      ...codex, chatId: 'chat_local_' + 'b'.repeat(32), clientThreadId: 'legacy-local', connectorId: 'local',
      modelId: 'fixture-local', transport: 'chat_completions', runtimeId: 'local_cli', nativeId: 'fixture-local-session', storage: 'fixture-local-storage'
    };
    const stamp = '2026-01-01T10:00:00.000Z';
    const summary: ThreadSummary = {
      chatId: chat, title: 'Long Task Chat continuity fixture', preview: messages[0][0], createdAt: stamp, updatedAt: stamp,
      group: 'my_chats', origin: 'chat', status: 'idle', activeFlags: [], pinned: false, archived: false,
      historyKind: 'native', taskLinks: [], continuationState: 'continuation_enabled',
      runtime: { connectorId: 'codex', modelId: codex.modelId, providerId: 'desktop_bundled', version: null,
        protocol: 'app_server', stateIdentityHash: codex.storage, compatibility: 'bound' }
    };
    store.beginImport(chat, codex, summary);
    let revision = 1;
    let session = codex;
    for (const [index, [question, answer]] of messages.entries()) {
      if (index === 75 || index === 76) {
        const target = index === 75 ? local : codex;
        const request = { transitionId: 'legacy_switch_' + index, expectedRevision: revision,
          destination: { chatId: target.chatId, connectorId: target.connectorId } };
        store.reserve(chat, request);
        store.activate(chat, request, session, target, summary);
        revision++;
        session = target;
      }
      const source = 'turn_legacy_' + index;
      const turnId = conversationId('turn', chat, session.chatId, source);
      const createdAt = new Date(Date.parse(stamp) + index * 1000).toISOString();
      const id = 'answer_legacy_' + index;
      store.saveTurn(chat, revision, session.chatId, source, {
        turnId, status: 'completed', startedAt: createdAt, completedAt: createdAt, pendingRequestIds: [], error: null,
        userMessage: { id: 'user_legacy_' + index, role: 'user', markdown: question, status: 'completed', createdAt },
        items: [{ id, kind: 'assistant_message', status: 'completed', startedAt: createdAt, completedAt: createdAt,
          message: { id, role: 'assistant', phase: 'final_answer', markdown: answer, status: 'completed', createdAt } }]
      }, new Map());
    }
  } finally {
    store.close();
  }
}

async function checkHistory(page: Page, mobile: boolean) {
  const log = page.getByRole('log', { name: 'Task Chat messages' });
  const turns = log.locator('.codex-turn');
  await expect(turns).toHaveCount(20);
  const older = log.getByRole('button', { name: 'Load earlier messages', exact: true });
  for (const size of [40, 60, count]) {
    if (mobile) await older.tap();
    else await older.click();
    await expect(turns).toHaveCount(size);
  }
  await expect(older).toHaveCount(0);
  await expect(log.getByText(/^Fixture (question|answer) \d+\.$/)).toHaveText(messages.flat());
}

for (const mobile of [false, true]) {
  const layout = mobile ? 'phone' : 'desktop';
  test('legacy Task Chat restores all 77 turns and an unsent draft on ' + layout, async ({ browser, browserName, baseURL }, info) => {
    test.setTimeout(110000);
    seedHistory();
    const profiles = browserName === 'webkit' ? ['Desktop Safari', 'iPhone 13'] : ['Desktop Chrome', 'Pixel 7'];
    const profile = profiles[mobile ? 1 : 0];
    const context = await browser.newContext({ ...devices[profile], baseURL });
    try {
      const page = await context.newPage();
      const mutations: string[] = [];
      const canonical = '/task-chat?chat=' + chat;
      const legacy = '/codex?chat=' + chat;
      page.on('request', request => {
        const url = new URL(request.url());
        if (request.method() !== 'GET' && /\/threads(?:$|\/)/.test(url.pathname)) mutations.push(request.method() + ' ' + url.pathname);
      });
      const response = await page.goto(legacy);
      expect(response?.request().redirectedFrom()?.url()).toBe(baseURL + legacy);
      await expect(page).toHaveURL(baseURL + canonical);
      await checkHistory(page, mobile);

      const composer = page.getByRole('group', { name: 'Message composer' }).locator('textarea');
      await expect(composer).toHaveValue('');
      const draft = 'Unsent on ' + profile + '\nСохранить формат {"message":"строка"}';
      await composer.fill(draft);
      await page.reload();
      await expect(composer).toHaveValue(draft);
      await expect(page).toHaveURL(baseURL + canonical);
      await checkHistory(page, mobile);
      const detail = (await (await page.request.get('/api/codex-chat/v1/threads/' + chat)).json()).data;
      expect(detail.thread.chatId).toBe(chat);
      expect(detail.conversation.segments.map((segment: {connectorId: string}) => segment.connectorId)).toEqual(['codex', 'local', 'codex']);
      expect(mutations).toEqual([]);
      if (mobile) {
        expect(await page.evaluate(() => window.innerWidth)).toBe(devices[profile].viewport.width);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
      }
      await info.attach('legacy-continuity', { contentType: 'application/json', body: JSON.stringify({
        profile, logicalChat: chat, turns: count, messages: messages.length * 2, pages: [20, 20, 20, 17],
        revision: detail.conversation.revision, draftRestored: true, historyCheckedTwice: true, turnWrites: mutations.length
      }) });
      if (!mobile && browserName === 'chromium') {
        // Record entry points that varied between revisions.
        const routes = await Promise.all(['/task-chat/direct', '/help'].map(async path => ({ path, status: (await page.request.get(path)).status() })));
        const help = await page.getByRole('button', { name: /^(Help|Page help)$/i }).count();
        await info.attach('interface-inventory', { contentType: 'application/json', body: JSON.stringify({ routes, contextualHelpButtons: help }) });
      }
    } finally {
      await context.close();
    }
  });
}
