import assert from 'node:assert/strict';
import { appendFileSync, readFileSync } from 'node:fs';

// Count actual command invocations, including a failed check or an accidental retry.
appendFileSync('.check-runs', 'run\n');
const response = JSON.parse(readFileSync('response.json', 'utf8'));
assert.deepEqual(response, { message: 'codex-wip / reviewed' });
console.log('API response verified.');
