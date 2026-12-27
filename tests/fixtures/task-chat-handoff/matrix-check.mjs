import assert from 'node:assert/strict';
import {appendFileSync,readFileSync} from 'node:fs';

const step=process.argv[2];
const challenge=JSON.parse(readFileSync('matrix-challenge.json','utf8'));
assert.equal(step,String(challenge.step));
assert.equal(JSON.parse(readFileSync('response.json','utf8')).message,'codex-wip');
appendFileSync('.matrix-runs',step+'\n');
console.log(challenge.proof);
