import { devices, expect, test, type APIRequestContext } from '@playwright/test';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { RuntimeSettingsStore } from '../../../../scripts/lib/runtime-settings-store.mjs';
import { prithaRootEnvironment, resolvePrithaRoot, resolvePrithaStatePathFrom } from '../../../../scripts/lib/paths.mjs';
import { ExecutionCoordinator } from '../../../../scripts/lib/execution-coordinator.mjs';
import { VoiceSessionContexts } from '../../../../scripts/lib/voice-session-contexts.mjs';

const nativeModel = 'voice-routing-codex';
const localModel = 'voice-routing-local';
const preset = { modelId: nativeModel, reasoningEffort: 'low' as const, timeoutMs: 120000 };
const localRoute = { connectorId: 'local', transport: 'chat-completions-tools', modelId: localModel };

type VoiceWorker = { baseURL: string; assets: string; stateRoot: string; voiceRoot: string };

// Give the candidate its own settings, registered Local server and Voice CLI.
async function withVoiceWorker(run: (worker: VoiceWorker) => Promise<void>) {
  expect(process.env.PRITHA_E2E_ISOLATED_STATE).toBe('1');
  const root = resolvePrithaRoot();
  const dir = mkdtempSync(path.join(tmpdir(), 'pritha-e2e-voice-routing-'));
  const stateRoot = path.join(dir, 'state');
  const assets = path.join(dir, 'assets');
  const children = path.join(dir, 'children');
  const codexHome = path.join(dir, 'codex-home');
  const voiceRoot = resolvePrithaStatePathFrom({ root, stateRoot }, 'private', 'interface-lab', 'pritha-control-center', 'realtime');
  const cli = path.join(assets, 'voice-routing-peer.mjs');
  const chatCli = path.join(assets, 'chat-cli');
  let child: ReturnType<typeof spawn> | undefined;
  let exited: Promise<unknown> | undefined;
  try {
    for (const folder of [stateRoot, assets, children, codexHome]) mkdirSync(folder, { recursive: true });
    copyFileSync(path.resolve('tests/fixtures/voice-routing-peer.mjs'), cli);
    chmodSync(cli, 0o700);
    // Local checks the installed CLI's real capabilities. This trial uses no native App Server.
    writeFileSync(chatCli, '#!/bin/sh\n[ "$1" != app-server ] || exit 2\nexec codex "$@"\n', { mode: 0o700 });
    writeFileSync(path.join(assets, 'routing-fixture'), 'Disposable Voice routing test\n');

    // The logical endpoint identifies the binding. Its owned process receives a fresh port.
    const endpoint = 'http://127.0.0.1:12398/v1';
    const moduleUrl = new URL('../../../../scripts/openai-compatible/owned-local-server.mjs', import.meta.url);
    const { saveLocalServerConfiguration } = await import(moduleUrl.href);
    saveLocalServerConfiguration({ root, stateRoot }, {
      schema: 1, endpoint, command: process.execPath, args: [cli, '--local-server', '{port}', localModel], readRoots: [assets],
      model: { id: localModel, tools: true, responses: true, contextTokens: 32768, outputTokens: 4096, efforts: ['default'] }
    });
    const settings = new RuntimeSettingsStore(path.join(voiceRoot, 'runtime-settings.json'), { allowedRoot: stateRoot });
    settings.mutate(current => ({
      ...current, activeConnectorId: 'codex', codexModel: nativeModel, deepTaskPrimaryTransport: 'codex-cli',
      codexPlanningMode: 'off', codexExecutionMode: 'inline_only', codexNetworkAccess: false, codexTimeoutMs: 120000,
      providerPresets: { codex: preset, local: { modelId: localModel, reasoningEffort: 'default', timeoutMs: 120000, baseUrl: endpoint } }
    }));

    const socket = createServer();
    socket.listen(0, '127.0.0.1');
    await once(socket, 'listening');
    const port = (socket.address() as AddressInfo).port;
    await new Promise<void>((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
    const baseURL = 'http://127.0.0.1:' + port;
    const envFile = path.join(stateRoot, 'runtime.env');
    writeFileSync(envFile, '# Disposable browser test\n', { mode: 0o600 });

    // The source copy omits node_modules. Use the candidate's installed and version-checked sandbox.
    child = spawn(process.execPath, ['scripts/e2e-server.mjs'], { stdio: 'ignore', env: {
      ...process.env, ...prithaRootEnvironment(root), PRITHA_STATE_ROOT: stateRoot, NODE_PATH: path.resolve('node_modules'),
      PRITHA_AGENT_PARENT: children, CODEX_HOME: codexHome, PRITHA_CONTROL_CENTER_ENV_FILE: envFile,
      PRITHA_CONTROL_CENTER_PORT: String(port),
      PRITHA_REALTIME_CODEX_CLI_BIN: cli, PRITHA_REALTIME_CODEX_BIN: cli,
      PRITHA_CODEX_CHAT_CLI_BIN: chatCli, PRITHA_CODEX_CHAT_DESKTOP_BIN: chatCli
    } });
    exited = once(child, 'exit');
    await expect.poll(async () => {
      if (child?.exitCode != null) throw new Error('Candidate worker exited');
      return fetch(baseURL + '/api/health').then(response => response.status, () => 0);
    }, { timeout: 20000 }).toBe(200);
    await run({ baseURL, assets, stateRoot, voiceRoot });
  } finally {
    if (existsSync(assets)) writeFileSync(path.join(assets, 'finish'), 'done');
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    if (exited) await exited;
    rmSync(dir, { recursive: true, force: true });
  }
}

async function startVoiceTask(request: APIRequestContext, contextId: string, task: string, taskType: 'analysis' | 'system_change') {
  const response = await request.post('/api/realtime/tool', { data: {
    name: 'run_codex_task', contextId,
    arguments: { task, task_type: taskType, write_mode: 'read_only', operator_confirmation: 'The fixture brief is complete.' }
  } });
  const result = await response.json();
  expect(response.status()).toBe(200);
  expect(result.ok, result.error).toBe(true);
  return result.task_id as string;
}

// The registered Local server uses the installed macOS sandbox.
if (process.platform === 'darwin') {
  test('Settings changes leave a running Voice process and a pending Voice decision pinned to Codex', async ({ browser, browserName }, info) => {
    test.setTimeout(150000);
    await withVoiceWorker(async ({ baseURL, stateRoot, assets, voiceRoot }) => {
      const token = randomUUID();
      const owner = createHash('sha256').update(stateRoot + ':' + token).digest('hex');
      const coordinator = new ExecutionCoordinator({ stateRoot, directory: path.join(stateRoot, 'codex-chat', 'execution') });
      const contexts = new VoiceSessionContexts({ coordinator, stateRoot });
      // Open the normal task dispatcher with a synthetic Voice session; audio is unnecessary.
      const voice = contexts.create(owner, {
        connectorId: 'codex', preset, engine: 'openai', voiceApi: 'realtime', voiceModel: 'gpt-realtime-2', voice: 'coral', serviceTier: 'standard'
      });
      const profile = browserName === 'webkit' ? 'iPhone 13' : 'Desktop Chrome';
      const context = await browser.newContext({ ...devices[profile], baseURL });
      try {
        await context.addCookies([{ name: 'pritha-voice-owner', value: token, url: baseURL, httpOnly: true, sameSite: 'Strict' }]);
        const request = context.request;
        const settings = await context.newPage();
        const voicePage = await context.newPage();
        const get = async (url: string) => {
          const response = await request.get(url);
          expect(response.status(), url).toBe(200);
          return response.json();
        };
        const currentDefault = async () => (await get('/api/task-runtime/settings')).settings.activeConnectorId;
        const snapshot = (id: string) => get('/api/realtime/codex-task/' + id);
        const settingsWrite = (pathname: string) => settings.waitForResponse(response =>
          response.request().method() === 'POST' && new URL(response.url()).pathname === pathname);

        expect(await currentDefault()).toBe('codex');
        await settings.goto('/settings#providers');
        const running = await startVoiceTask(request, voice.id, 'Observe the routing sample in this workspace.', 'analysis');
        const pending = await startVoiceTask(request, voice.id, 'Review the separate fixture decision.', 'system_change');
        const callsFile = path.join(assets, 'invocations.jsonl');
        const calls = () => readFileSync(callsFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
        await expect.poll(() => existsSync(callsFile)).toBe(true);
        expect(calls()).toEqual([{ task: running, model: nativeModel, pid: expect.any(Number) }]);
        const pid = calls()[0].pid;
        const checkVoice = async () => {
          const [active, decision] = await Promise.all([snapshot(running), snapshot(pending)]);
          expect(active).toMatchObject({
            task_id: running, status: 'running', complete: false,
            status_detail: { pid, transport: 'codex-cli' }, request: { native_task_preset: { modelId: nativeModel } }
          });
          expect(decision).toMatchObject({
            task_id: pending, status: 'decision_required', approval: { status: 'pending' },
            request: { native_task_preset: { modelId: nativeModel } }
          });
          expect(calls()).toHaveLength(1);
        };

        await checkVoice();
        await voicePage.goto('/voice');
        const rows = voicePage.locator('.task-list-row:visible');
        const activeCard = rows.filter({ hasText: 'Observe the routing sample' }).first();
        const decisionCard = rows.filter({ hasText: 'Review the separate fixture decision' }).first();
        await expect(activeCard).toContainText('running');
        await expect(decisionCard.getByRole('button', { name: 'Approve' })).toBeVisible();

        const assignment = settings.locator('section.function-assignments:visible');
        await test.step('Change only the default for new Task Chats', async () => {
          await assignment.getByLabel('Task Chat default connection').selectOption('local');
          await assignment.getByLabel('Task Chat default transport').selectOption(localRoute.transport);
          await assignment.getByLabel('Task Chat default model').fill(localModel);
          const preview = (await get('/api/codex-chat/v1/runtime?' + new URLSearchParams(localRoute))).data;
          expect(preview.availability, preview.providers?.[0]?.warning).toBe('ready');
          const saved = settingsWrite('/api/task-runtime/assignments');
          await assignment.getByRole('button', { name: 'Save Task Chat default' }).click();
          expect((await saved).status()).toBe(200);
          expect((await get('/api/task-runtime/assignments')).data.taskChat).toEqual(localRoute);
          expect(await currentDefault()).toBe('codex');
          await checkVoice();
        });

        await test.step('Send a message in an ordinary chat using the new default, then reopen its legacy URL', async () => {
          const client = randomUUID();
          const created = await request.post('/api/codex-chat/v1/threads', {
            headers: { 'Idempotency-Key': client }, data: { clientThreadId: client, source: 'chat', workspace: { mode: 'read-only' } }
          });
          const result = await created.json();
          expect(created.status(), result.error?.code).toBe(201);
          const { chatId, runtime } = result.data.thread;
          expect(runtime).toMatchObject({ connectorId: 'local', modelId: localModel, protocol: 'chat_completions' });

          const chat = await context.newPage();
          await chat.goto('/task-chat?chat=' + chatId);
          const composer = chat.getByRole('group', { name: 'Message composer' });
          await composer.locator('textarea').fill('Which route received this sample?');
          await composer.getByRole('button', { name: 'Send', exact: true }).click();
          const answer = chat.getByRole('log', { name: 'Task Chat messages' }).getByText('Received on ' + localModel + '.', { exact: true });
          await expect(answer).toBeVisible({ timeout: 20000 });
          await chat.goto('/codex?chat=' + chatId);
          await expect(chat).toHaveURL(baseURL + '/task-chat?chat=' + chatId);
          await expect(answer).toBeVisible();
          await chat.close();
        });

        await test.step('Change the Voice default and reload both pages while the original CLI is running', async () => {
          const panel = settings.locator('[data-testid="provider-settings"]:visible');
          await panel.getByRole('tab', { name: /^Local/ }).click();
          const activate = panel.getByRole('button', { name: 'Set Voice task default', exact: true });
          await expect(activate).toBeEnabled({ timeout: 20000 });
          const saved = settingsWrite('/api/task-runtime/settings');
          await activate.click();
          expect((await saved).status()).toBe(200);
          await settings.reload();
          await voicePage.reload();
          expect(await currentDefault()).toBe('local');
          await expect(assignment.getByLabel('Task Chat default model')).toHaveValue(localModel);
          await expect(activeCard).toContainText('running');
          await expect(decisionCard.getByRole('button', { name: 'Reject' })).toBeVisible();
          await checkVoice();
        });

        await decisionCard.getByRole('button', { name: 'Reject' }).click();
        await expect.poll(async () => (await snapshot(pending)).approval?.status).toBe('rejected');
        writeFileSync(path.join(assets, 'finish'), 'finish');
        await expect.poll(async () => (await snapshot(running)).status, { timeout: 20000 }).toBe('complete');
        const final = await snapshot(running);
        expect(final.request.native_task_preset.modelId).toBe(nativeModel);
        const result = readFileSync(path.join(voiceRoot, 'codex-tasks', running, 'result.md'), 'utf8').trim();
        expect(result).toBe('Routing sample finished by ' + nativeModel + '.');
        expect(calls()).toEqual([{ task: running, model: nativeModel, pid }]);
        await info.attach('voice-routing', { contentType: 'application/json', body: JSON.stringify({
          profile, originalRoute: 'Codex CLI', originalModel: nativeModel, newTaskRoute: localRoute, sharedDefault: 'local',
          runningBeforeAndAfter: true, sameTask: true, sameProcess: true, ordinaryChatReplyAfterReopen: true,
          pendingDecisionAfterReload: 'rejected', originalTaskCompleted: true, executorStarts: 1
        }) });
      } finally {
        await context.close();
        contexts.close(voice.id, owner);
        coordinator.close();
      }
    });
  });
}
