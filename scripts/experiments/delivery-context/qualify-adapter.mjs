// Run in a separate process with the repository's existing executor fixtures.
import assert from 'node:assert/strict';
import {mock} from 'node:test';
import {CodexAppServerBuildExecutor} from '../../agents-mother/build-executors.mjs';
import {withSecondMessage} from './adapter.mjs';

const execute = CodexAppServerBuildExecutor.prototype.execute;
mock.method(CodexAppServerBuildExecutor.prototype,'execute',async function (request) {
  const c = this.connection;
  assert.ok(c && typeof c.start === 'function' && !('child' in c),'This qualification requires an offline fixture');
  if (!c.promptMeasurement) withSecondMessage(c,'B');
  const plan = {...request.plan,trials:[{kind:'automated',id:'protected',statement:'Use the protected verifier',covers:['cli'],thenExitCode:0}],demo:['Show the CLI output']};
  try { return await execute.call(this,{...request,plan}); }
  finally {
    const sizes = c.promptMeasurement?.sizes;
    if (sizes) {
      assert.equal(sizes.trimmed,request.goalRequired !== false);
      assert.equal(sizes.sent < sizes.original,request.goalRequired !== false);
    }
  }
});
await import('../../../tests/agents-mother-build-executors.test.mjs');
