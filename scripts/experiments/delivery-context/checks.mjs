// Copied into the host's disposable grading directory alongside a frozen historical test.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, mkdirSync, writeFileSync} from 'node:fs';

if (process.env.REPLAY_CASE === 'port') {
  const {apiProcessPortConfiguration: config, apiProcessManifest: manifest} = await import('./scripts/agents-mother/scaffold/api-process.mjs');
  const data = envExampleVariables => ({agentName: 'Tiny Echo', agentId: 'tiny-echo', envExampleVariables});
  test('bare declarations and fallback', () => {
    assert.deepEqual(config(data('  CUSTOM_PORT\n')), {variable: 'CUSTOM_PORT', port: 3000});
    for (const arg of ['', 'A_PORT B_PORT', 'bad_port']) assert.deepEqual(config(data(arg)), {variable: 'TINY_ECHO_PORT', port: 3000});
  });
  test('existing assignments and numeric limits', () => {
    for (const port of [1, 4127, 65535]) assert.deepEqual(config(data('OTHER=x\nCUSTOM_PORT = ' + port)), {variable: 'CUSTOM_PORT', port});
    for (const port of [0, 65536]) assert.throws(() => config(data('CUSTOM_PORT=' + port)));
  });
  test('manifest uses the chosen port and both allowlists', () => {
    const result = manifest(data('  CUSTOM_PORT '));
    for (const command of [result.start_command, result.stop_command]) {
      assert.ok(command.env_allowlist.includes('CUSTOM_PORT'));
      assert.ok(command.env_allowlist.includes('TINY_ECHO_REPO'));
    }
    assert.equal(manifest(data('CUSTOM_PORT=4127')).health_url, 'http://127.0.0.1:4127/health');
  });
}
if (process.env.REPLAY_CASE === 'cli') {
  const {parseLongArgs, parseLongArgsWithEquals} = await import('./scripts/lib/cli-args.mjs');
  test('empty inline values, repeats and embedded equals', () => {
    const argv = ['left', '--x', 'one', '--x', '-2', '--zero=', '--tail=a=b', 'right'];
    assert.deepEqual(parseLongArgs(argv), {_: ['left'], x: '-2', 'zero=': true, 'tail=a=b': 'right'});
    assert.deepEqual(parseLongArgsWithEquals(argv), {_: ['left', 'right'], x: '-2', zero: '', tail: 'a=b'});
  });
  test('both normal entry points actually call their distinct shared imports', () => {
    for (const [file, name] of [['scripts/setup.mjs', 'parseLongArgs'], ['scripts/control-center-health.mjs', 'parseLongArgsWithEquals']]) {
      const src = readFileSync(file, 'utf8');
      const named = [...src.matchAll(/import\s*\{([^{}]*)\}\s*from\s*['"]\.\/lib\/cli-args\.mjs['"]/g)].flatMap(m => m[1].split(',').map(s => s.trim().split(/\s+as\s+/))).find(([exported]) => exported === name);
      const namespace = src.match(/import\s+\*\s+as\s+(\w+)\s+from\s*['"]\.\/lib\/cli-args\.mjs['"]/);
      assert.ok(named || namespace);
      const binding = named ? (named[1] || name) : namespace[1] + '\\.' + name;
      assert.match(src, new RegExp('\\b' + binding + '\\s*\\(\\s*process\\.argv\\.slice\\(2\\)\\s*\\)'));
      assert.doesNotMatch(src, /function\s+parseArgs\s*\(/);
    }
  });
}
if (process.env.REPLAY_CASE === 'archive') {
  const {archivedMemoryDocumentsSince: count, documentDropFinding: finding} = await import('./scripts/lib/memory-document-drop.mjs');
  test('strict time boundary and malformed sibling', () => {
    const base = process.env.TMPDIR, stamp = '2026-03-01T10:00:00Z';
    for (const [id, value] of [['a','{'],['b',JSON.stringify({status:'removed',removedAt:stamp,moves:[{kind:'memory',from:'same.md'}]})],['c',JSON.stringify({status:'removed',removedAt:'2026-03-02',moves:[{kind:'memory',from:'later.md'}]})]]) {
      const dir = base + '/archive/agents/' + id;
      mkdirSync(dir, {recursive:true}); writeFileSync(dir + '/manifest.json', value);
    }
    assert.equal(count(base, stamp), 1);
    assert.equal(count(base, 'invalid'), 0);
  });
  test('exact warning and critical identities and count evidence', () => {
    const warn = finding(125, 119, 6), critical = finding(125, 119, 2);
    assert.deepEqual([warn.kind,warn.id,warn.severity], ['warning','document-count-drop-archived','warning']);
    assert.deepEqual([critical.kind,critical.id,critical.severity], ['regression','document-count-drop','critical']);
    for (const f of [warn,critical]) { assert.match(f.message,/125/); assert.match(f.message,/119/); }
  });
}
if (process.env.REPLAY_CASE === 'budget') {
  const {parseBudgetIntent: parse} = await import('./interfaces/control-center/src/lib/codex-chat/budget-intent.ts');
  test('out-of-scope inputs cannot authorize a change', () => {
    for (const raw of ['«Добавь 100 токенов к бюджету этой задачи»','Добавь 10 токенов к бюджету сборки','Добавь 1_000,000 токенов к бюджету этой задачи','> Set this task budget to 100 tokens','Увеличь лимит аккаунта на 100000 токенов','Добавь 100000 токенов','Set this task budget to Infinity tokens']) {
      assert.notEqual(parse(raw)?.kind,'goal_budget');
    }
  });
  test('explicit resume, clarification message and ignored ordinary text', () => {
    assert.deepEqual(parse('Set the current task budget to 1,234 tokens and resume!'), {kind:'goal_budget',mode:'set',tokens:1234,resume:true});
    assert.deepEqual(parse('Please explain task budgets.'), {kind:'none'});
    const result = parse('Добавь 100 токенов к бюджету сборки');
    assert.equal(result.kind, 'clarification'); assert.ok(result.message?.trim());
  });
}
