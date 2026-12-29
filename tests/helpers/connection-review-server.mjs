import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import path from 'node:path';
import { openOperatorSession } from '../../scripts/lib/operator-session.mjs';
import { prithaRootEnvironment } from '../../scripts/lib/paths.mjs';
import { CALLER, communicationLines, installFixtureAgent } from './agent-communication-fixture.mjs';
import { productFactoryFixture } from './product-factory.mjs';

// A separate disposable candidate serves this factory's verified product and grants.
export async function connectionReviewServer() {
  assert.equal(process.env.PRITHA_E2E_ISOLATED_STATE, '1');
  assert.equal(process.env.PRITHA_CONTROL_CENTER_DIST_DIR, '.next-pritha-e2e');
  const f = await productFactoryFixture({ connectorId: 'claude', model: 'claude-sonnet-5-5',
    childProvider: 'claude', childModel: 'claude-haiku-4-5-20251001', httpOnly: true, rawResearch: true,
    slug: 'review-classifier', name: 'Review Classifier', field: 'text', route: '/run', portVariable: 'REVIEW_CLASSIFIER_PORT',
    cliInput: 'first', httpInput: 'second', result: text => ({answer:text}) }, () => {}, { automate: true, creationMode: 'model-led' });
  let server, exited;
  async function close() {
    try {
      if (server && server.exitCode === null && server.signalCode === null) { server.kill('SIGTERM'); await exited; }
    } finally { await f.close(); }
  }
  try {
    const provides = 'text.classify';
    const brief = { ...f.brief, communication: { mode: 'provider', provides } };
    const product = { http: [
      { functions: [1], path: '/run', input_json: { text: 'ship the crate' }, model_output: { answer: 'YES' }, expected_json: { answer: 'YES' } },
      { functions: [1], path: '/run', input_json: { text: '  ' }, expected_status: 400, expected_json: { error: 'invalid_text' } },
    ] };
    const proposed = await f.call('propose', { brief, product, build_token_budget: 10000, build_iteration_budget: 6 });
    assert.equal(proposed.error, undefined);
    const built = await f.call('research_decide', { answer: 'Use the local API scaffold for a read-only text classifier and its protected product checks.' });
    assert.equal(built.error, undefined);
    assert.equal(f.state().phase, 'awaiting-manual-acceptance');
    const caller = installFixtureAgent(f, { ...CALLER, contractLines: communicationLines({ mode: 'client', consumes: [provides + '@1'] }) });
    const portSource = net.createServer();
    portSource.listen(0, '127.0.0.1');
    await once(portSource, 'listening');
    const port = portSource.address().port;
    await new Promise(resolve => portSource.close(resolve));
    const app = path.join(f.root, 'interfaces/control-center');
    const root = f.root;
    const env = { ...process.env, ...prithaRootEnvironment(root), PRITHA_STATE_ROOT: f.stateRoot,
      PRITHA_AGENT_PARENT: f.agentParent, PRITHA_CONTROL_CENTER_PORT: String(port) };
    server = spawn(process.execPath, ['scripts/e2e-server.mjs'], { cwd: app, env, stdio: 'ignore' });
    exited = once(server, 'exit');
    return { base: 'http://127.0.0.1:' + port, owner: openOperatorSession(f.stateRoot, root).credential,
      provider: f.state().agentId, caller: caller.agentId, close };
  } catch (error) { await close(); throw error; }
}
