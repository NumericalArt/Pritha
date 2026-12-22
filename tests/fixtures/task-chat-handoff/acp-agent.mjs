// Local ACP v1 peer for the shared client. No SDK, external service or key.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { homedir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

const home = homedir();
const state = path.join(home, 'fixture-session.json');
const config = JSON.parse(readFileSync('agent.json', 'utf8'));
const record = entry => appendFileSync(path.join(home, 'trace.ndjson'), JSON.stringify(entry) + '\n');
const send = fields => process.stdout.write(JSON.stringify({jsonrpc: '2.0', ...fields}) + '\n');
const waiting = new Map();
let active, cancelled = false, servers = [];
let session = existsSync(state) ? JSON.parse(readFileSync(state, 'utf8')) : null;
const persist = () => writeFileSync(state, JSON.stringify(session));
const modelOptions = () => [{id: 'model', category: 'model', type: 'select', currentValue: session.model,
  options: [{name: 'Fixture', value: 'fixture-exact'}, {name: 'Other', value: 'fixture-default'}]}];
const scoped = update => ({sessionId: session.id, update});
const update = data => send({method: 'session/update', params: scoped(data)});
const chunk = (role, text) => ({sessionUpdate: role + '_message_chunk', content: {type: 'text', text}});
const remember = data => { session.history.push(data); persist(); };
const output = text => { remember(chunk('agent', text)); update(chunk('agent', text)); };
const question = (id, method, params) => new Promise(resolve => {
  waiting.set(id, resolve);
  send({id, method, params});
});
const options = [
  {optionId: 'forever', kind: 'allow_always', name: 'Always'},
  {optionId: 'once', kind: 'allow_once', name: 'Once'},
  {optionId: 'no', kind: 'reject_once', name: 'Decline'}
];
const ask = (id, call, opts = options, sid = session.id) =>
  question(id, 'session/request_permission', {sessionId: sid, toolCall: call, options: opts});
const end = stopReason => {
  send({id: active.id, result: {stopReason}});
  active = null;
};

async function prompt(frame) {
  active = frame;
  cancelled = false;
  const text = frame.params.prompt[0].text;
  record({method: frame.method, text});
  remember(chunk('user', text));
  update(chunk('user', text));
  update({sessionUpdate: 'agent_thought_chunk', content: {type: 'text', text: 'private fixture thought'}});
  if (text.startsWith('wait')) return;
  if (text === 'unknown') return update({sessionUpdate: 'future_format', content: {text: 'not public'}});
  if (text === 'malformed') return process.stdout.write('broken-frame\n');
  if (text === 'oversized') return process.stdout.write('x'.repeat(530000));
  if (text === 'model-drift') {
    session.model = 'fixture-default';
    return update({sessionUpdate: 'config_option_update', configOptions: modelOptions()});
  }
  if (text === 'client-fs') {
    const response = await question(frame.id, 'fs/read_text_file', {sessionId: session.id, path: 'example.txt'});
    output('client method ' + response.error.code);
  } else if (text === 'verify-workspace') {
    const accessible = target => { try { readFileSync(target); return true; } catch { return false; } };
    output(JSON.stringify({workspace: accessible('agent.json'), protected: accessible('.private/fixture-note')}));
  } else if (text === 'host-tool') {
    const [server] = servers;
    const headers = Object.fromEntries(server.headers.map(item => [item.name, item.value]));
    const reply = await new Promise((resolve, reject) => {
      const req = request(server.url, {method: 'POST', headers: {...headers, 'content-type': 'application/json'}}, res => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => resolve(JSON.parse(body)));
      });
      req.on('error', reject);
      req.end(JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'read_status', arguments: {}}}));
    });
    output(reply.result.content[0].text);
  } else if (text.startsWith('tool:')) {
    const name = text.slice(5);
    const id = 'tool-' + session.history.length;
    const rawInput = {command: 'node', args: ['check.mjs']};
    const tool = {sessionUpdate: 'tool_call', title: 'Check API response', kind: 'execute', toolCallId: id, rawInput};
    remember(tool);
    update(tool);
    const call = name === 'changed-input' ? {toolCallId: id, rawInput: {command: 'other'}} : {toolCallId: id};
    const answer = await ask(frame.id, call, name === 'persistent-only' ? [options[0]] : options,
      name === 'wrong-session' ? 'another-session' : session.id);
    const decision = answer.result.outcome;
    record({permission: decision});
    if (decision.optionId === 'once') {
      const result = execFileSync(process.execPath, ['check.mjs'], {encoding: 'utf8'}).trim();
      if (name === 'disconnect') process.exit(0);
      if (name === 'duplicate') {
        const second = await ask('repeated-question', call);
        record({second: second.result.outcome});
      }
      const done = {sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed'};
      remember(done);
      update(done);
      output(result);
    } else output('No command executed');
    if (cancelled) return end('cancelled');
  } else {
    output('Answer ');
    output('✓ ' + text);
  }
  end('end_turn');
}

async function handle(frame) {
  if (!frame.method) {
    const resolve = waiting.get(frame.id);
    waiting.delete(frame.id);
    return resolve(frame);
  }
  if (frame.method !== 'session/prompt') record({method: frame.method});
  switch (frame.method) {
    case 'initialize':
      record({clientCapabilities: frame.params.clientCapabilities,
        privateEnvAbsent: process.env.ACP_FIXTURE_SENTINEL === undefined && process.env.NODE_OPTIONS === undefined});
      if (config.handshake === 'silent') return;
      return send({id: frame.id, result: {protocolVersion: config.version ?? 1, agentCapabilities: {
        loadSession: !!config.load, mcpCapabilities: {http: config.http === true},
        sessionCapabilities: {...(config.resume ? {resume: {}} : {}), close: {}}
      }}});
    case 'session/new':
      servers = frame.params.mcpServers;
      session = {id: randomUUID(), model: 'fixture-default', history: []};
      persist();
      return send({id: frame.id, result: {sessionId: session.id, configOptions: modelOptions()}});
    case 'session/load':
    case 'session/resume':
      servers = frame.params.mcpServers;
      if (config.lost || frame.params.sessionId !== session?.id) return send({id: frame.id, error: {code: -32002, message: 'Unknown session'}});
      if (frame.method === 'session/load' || config.unexpectedReplay) {
        for (const event of session.history) {
          if (event.content?.type === 'text') {
            const text = event.content.text + (config.corrupt ? '?' : '');
            for (const part of [text.slice(0, 3), text.slice(3)]) update({...event, content: {type: 'text', text: part}});
          } else if (config.changedTool && event.sessionUpdate === 'tool_call') update({...event, rawInput: {command: 'different'}});
          else update(event);
        }
        if (config.askDuringLoad) {
          const answer = await ask('history-permission', {toolCallId: 'old-operation'});
          record({replayPermission: answer.result.outcome});
        }
      }
      return send({id: frame.id, result: {configOptions: modelOptions()}});
    case 'session/set_config_option':
      if (!config.ignoreModel) session.model = frame.params.value;
      persist();
      return send({id: frame.id, result: {configOptions: modelOptions()}});
    case 'session/prompt':
      return prompt(frame);
    case 'session/cancel':
      if (active && active.params.prompt[0].text !== 'wait-ignore') {
        cancelled = true;
        if (!waiting.size) end('cancelled');
      }
      return;
    case 'session/close':
      return send({id: frame.id, result: {}});
  }
}

createInterface({input: process.stdin}).on('line', line => {
  void handle(JSON.parse(line)).catch(() => process.exit(4));
});
