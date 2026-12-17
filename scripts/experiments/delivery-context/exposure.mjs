import assert from 'node:assert/strict';
import {readFileSync,readdirSync,realpathSync} from 'node:fs';
import path from 'node:path';
import {CodexAppServerConnection} from '../../agents-mother/execution-backends.mjs';
import {auditArchive} from './audit.mjs';
import {checkBudgetType} from './budget-type-check.mjs';

// Independently reread closed threads. Export booleans and counts; prompts and identifiers stay private.
export async function verifyArchivedMessages(dir, rows, root) {
  const c = new CodexAppServerConnection({cwd:dir,codexBin:process.env.PRITHA_CODEX_BIN || process.env.CODEX_APP_RUNTIME_CLI_PATH || 'codex'});
  const verdicts = new Map(), marker = '\nDelivery payload:\n';
  try {
    await c.start();
    await c.request('initialize',{clientInfo:{name:'pritha-evaluation-readback',version:'1'},capabilities:{experimentalApi:true}});
    c.notify('initialized');
    for (const d of readdirSync(path.join(dir,'attempts'))) {
      const base = path.join(dir,'attempts',d), cwd = realpathSync(path.join(base,'work'));
      const receipt = JSON.parse(readFileSync(path.join(base,'receipt.json'),'utf8'));
      const r = rows.find(row=>row.runId === receipt.run_id);
      assert.ok(r && !verdicts.has(r.runId));
      if (!r.prompt || !r.usage || receipt.thread_cleanup !== 'archived') { verdicts.set(r.runId,null); continue; }
      const audit = await auditArchive(c,receipt,cwd,r.usage);
      const {thread} = await c.request('thread/read',{threadId:receipt.thread_id,includeTurns:true});
      assert.ok(thread.id === receipt.thread_id && thread.cwd === cwd && thread.turns[0].id === receipt.turn_id);
      const items = thread.turns[0].items;
      const inside = p => { const rel = path.relative(cwd,p); return rel !== '..' && !rel.startsWith('../') && !path.isAbsolute(rel); };
      const commands = items.filter(i=>i.type === 'commandExecution');
      const patchPaths = items.filter(i=>i.type === 'fileChange').flatMap(i=>i.changes).map(f=>path.resolve(cwd,f.path));
      const shellCwdsScoped = commands.every(i=>inside(path.resolve(cwd,i.cwd)));
      const patchTargetsScoped = patchPaths.every(inside);
      const events = readFileSync(thread.path,'utf8').trim().split('\n').map(l=>JSON.parse(l));
      const firstUsage = events.find(e=>e.type === 'token_usage_record')?.payload.usage;
      const developer = events.filter(e=>e.type === 'response_item' && e.payload.type === 'message' && e.payload.role === 'developer')
        .flatMap(e=>e.payload.content).map(p=>p.text).filter(s=>s?.includes(marker));
      const user = thread.turns[0].items.filter(i=>i.type === 'userMessage').flatMap(i=>i.content).map(p=>p.text);
      assert.equal(developer.length,1); assert.equal(user.length,1);
      const full = developer[0], msg = user[0];
      assert.equal(Buffer.byteLength(full),r.prompt.thread); assert.equal(Buffer.byteLength(msg),r.prompt.sent);
      const approved = JSON.parse(full.split(marker).at(-1));
      assert.equal(approved.run_id,receipt.run_id);
      assert.ok(approved.approved_outcome.trials.length > 0 && approved.approved_outcome.demo.length > 0);
      const cut = full.indexOf('You are the bounded implementation executor');
      assert.ok(cut > 0);
      const original = full.slice(cut);
      assert.equal(Buffer.byteLength(original),r.prompt.original);
      if (r.arm === 'B') {
        delete approved.approved_outcome.trials;
        delete approved.approved_outcome.demo;
        assert.equal(msg,original.slice(0,original.indexOf(marker)+marker.length)+JSON.stringify(approved,null,2));
      } else assert.equal(msg,original);
      const typedBudgetContract = r.id === 'budget' && root ? checkBudgetType(root,path.join(dir,'verification'),cwd) : null;
      verdicts.set(r.runId,{...audit,shellCwdsScoped,patchTargetsScoped,typedBudgetContract,
        firstRequestInput:firstUsage.input_tokens,firstRequestCached:firstUsage.cached_input_tokens});
    }
    assert.equal(verdicts.size,rows.length);
    return verdicts;
  } finally { c.stop(); }
}
