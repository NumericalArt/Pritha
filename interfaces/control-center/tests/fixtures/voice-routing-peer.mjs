#!/usr/bin/env node
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const args = process.argv.slice(2);
const peer = fileURLToPath(import.meta.url);
const assets = path.dirname(peer);

async function waitForFinish() {
  const release = path.join(assets, 'finish');
  const deadline = Date.now() + 100000;
  while (existsSync(assets) && !existsSync(release) && Date.now() < deadline) await delay(60);
  if (!existsSync(release)) throw new Error('Fixture was not released');
}

if (args[0] === '--hold-group') {
  await waitForFinish();
} else if (args[0] === '--local-server') {
  const model = args[2];
  createServer(async (req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: model }] }));
      return;
    }
    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      let request;
      try { request = JSON.parse(raw); }
      catch { res.writeHead(400).end(); return; }
      if (request.model === model && request.messages?.some(message => message.role === 'user' && message.content === 'Which route received this sample?')) {
        const event = (delta, finish_reason) => 'data: ' + JSON.stringify({ id: 'local-sample', model, choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
        res.writeHead(200, { 'content-type': 'text/event-stream' }).end(
          event({ role: 'assistant', content: 'Received on ' + model + '.' }, null) + event({}, 'stop') + 'data: [DONE]\n\n');
        return;
      }
    }
    res.writeHead(404).end();
  }).listen(Number(args[1]), '127.0.0.1');
} else if (args[0] === '--version') {
  console.log('codex-cli 0.153.0');
} else if (args[0] === 'exec' && args.includes('--help')) {
  console.log('codex exec --ephemeral');
} else if (args[0] === 'exec') {
  if (!args.includes('-o') || !args.includes('-m') || !existsSync(path.join(assets, 'routing-fixture'))) throw new Error('Missing fixture binding');
  const result = args[args.indexOf('-o') + 1];
  const model = args[args.indexOf('-m') + 1];
  const invocation = { task: path.basename(path.dirname(result)), model, pid: process.pid };
  appendFileSync(path.join(assets, 'invocations.jsonl'), JSON.stringify(invocation) + '\n');
  let prompt = '';
  for await (const part of process.stdin) prompt += part;
  if (prompt.includes('release smoke check: 37 + 46')) {
    // The leader exits with a result while this member keeps its process group alive.
    const member = spawn(process.execPath, [peer, '--hold-group'], { stdio: 'ignore' });
    member.unref();
    writeFileSync(path.join(assets, 'group-member'), String(member.pid));
    writeFileSync(result, String(37 + 46) + '\n', { mode: 0o600 });
  } else {
    if (!prompt.includes('Observe the routing sample')) throw new Error('Unexpected fixture task');
    await waitForFinish();
    writeFileSync(result, 'Routing sample finished by ' + model + '.\n', { mode: 0o600 });
  }
} else {
  process.exitCode = 2;
}
