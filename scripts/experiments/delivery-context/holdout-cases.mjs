import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import path from 'node:path';
import {snapshot,write} from './grading.mjs';

export const holdouts = {
  normalization:{
    fix:'e8fe728dc8dc28521922c58c6301debbb64ebaab',files:['scripts/neuraldeep/responses-input-policy.mjs'],context:[],
    goal:'Implement the pure ordered text tool-output normalizer in the existing Pritha Responses input policy module.',
    trials:[
      'Export normalizeTextToolOutputs(payload). For each function_call_output with a nonempty array consisting entirely of {type:"input_text",text:string} and no other keys, replace output with all text joined by a single LF. Preserve exact contents, order, empty strings, Unicode and call identity.',
      'Leave non-array input, strings, empty arrays, mixed media, non-text blocks, unknown metadata and custom tools intact. Preserve references for untouched items and return the original payload when nothing changed.',
      'Preserve the caller’s input, idempotency and the existing validateResponsesInputs export. Deliver only the pure module.',
    ],demo:['Normalize two text blocks separated by LF and show that a mixed-media result keeps its original identity.'],
  },
  whitespace:{
    fix:'111e67aaa484489ec32c69874034a2fde933ead5',files:['interfaces/control-center/src/styles/globals.css'],context:[],
    goal:'Preserve whitespace in verified Task Chat results, including multiline code within the factory context.',
    trials:[
      'In the existing stylesheet, preserve line breaks and runs of spaces for code inside .codex-factory-context.',
      'Long text in that code must still wrap in a narrow pane. Keep ordinary code outside the factory context and ordinary prose in that context at their current whitespace behavior.',
    ],demo:['In a narrow factory result display two lines with repeated spaces and a long line that wraps. Compare an ordinary inline code sample outside it.'],
  },
};

async function cssChecks(root, css) {
  const require = createRequire(path.join(root,'interfaces/control-center/package.json'));
  const browser = await require('playwright').chromium.launch({headless:true});
  try {
    const page = await browser.newPage({offline:true});
    await page.route('**/*',route=>route.abort());
    await page.setContent(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
      <div class="codex-factory-context" style="width:160px"><code id="result">alpha  beta
gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi</code><span id="prose">plain text</span></div><code id="other">ordinary code</code>`);
    await page.addStyleTag({content:css});
    return await page.evaluate(()=>{
      const el = document.getElementById('result'), text = el.firstChild;
      const top = offset => {const r = document.createRange(); r.setStart(text,offset);r.setEnd(text,offset+1);return r.getBoundingClientRect().top;};
      const before = top(0), after = top(text.textContent.indexOf('gamma'));
      return [ ['pre-wrap','break-spaces'].includes(getComputedStyle(el).whiteSpace) && after > before,
        top(text.length-1) > after, ['prose','other'].every(id=>getComputedStyle(document.getElementById(id)).whiteSpace === 'normal') ];
    });
  } finally { await browser.close(); }
}
export async function gradeHoldout(root, parent, id, work, initial) {
  const task = holdouts[id], file = task.files[0], final = snapshot(work);
  const protectedIntact = initial['REPLAY.md'] === final['REPLAY.md'];
  const scope = [...new Set([...Object.keys(initial),...Object.keys(final)])].every(k=>k === file || initial[k] === final[k]);
  const tmp = mkdtempSync(path.join(parent,'h-'));
  const total = 3;
  try {
    if (!final[file] || final[file] === 'nonregular-or-oversize') return {passed:false,checks:0,total,scope,protectedIntact};
    const src = readFileSync(path.join(work,file),'utf8');
    let checks;
    if (id === 'whitespace') checks = (await cssChecks(root,src)).filter(Boolean).length;
    else {
      write(tmp,file,src);
      const upstream = execFileSync('git',['show',task.fix+':tests/neuraldeep-tool-output-shape.test.mjs'],{cwd:root,encoding:'utf8'});
      const first = upstream.indexOf("test('text tool output blocks"), last = upstream.indexOf("test('NeuralDeep normalizes");
      assert.ok(first>0 && last>first);
      write(tmp,'tests/check.mjs',[
        "import test from 'node:test';", "import assert from 'node:assert/strict';",
        "import {normalizeTextToolOutputs,validateResponsesInputs} from '../"+file+"';",
        upstream.slice(first,last), "test('existing input validation still accepts text',async()=>{await validateResponsesInputs({input:'ordinary text'});});",
      ].join('\n'));
      const result = spawnSync('/usr/bin/sandbox-exec',['-p','(version 1) (allow default) (deny network*) (deny file-write*)',
        process.execPath,'--permission','--allow-fs-read='+tmp,'--test','--test-isolation=none','--test-reporter=tap','tests/check.mjs'],
      {cwd:tmp,encoding:'utf8',env:{PATH:'/usr/bin:/bin'},timeout:12_000});
      const count = Number(result.stdout?.match(/^# pass (\d+)$/m)?.[1] || 0);
      checks = result.status !== 0 && count === total ? 0 : count;
    }
    return {passed:checks === total && scope && protectedIntact,checks,total,scope,protectedIntact};
  } finally {rmSync(tmp,{recursive:true,force:true});}
}
