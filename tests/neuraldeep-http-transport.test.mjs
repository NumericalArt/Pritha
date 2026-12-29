import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import test from 'node:test';
import {fetchNeuralDeepMetadata, neuralDeepConnector} from '../scripts/neuraldeep/http-transport.mjs';

const require = createRequire(new URL('../interfaces/control-center/package.json', import.meta.url));
const failure = code => Object.assign(new Error(code), {code});

test('a cold batch of metadata GETs uses a single connection for the origin without an extra probe', async t => {
  const sockets = new Set();
  const paths = [];
  const server = createServer((req, res) => {
    sockets.add(req.socket);
    paths.push(req.url);
    res.end(req.url);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const wanted = ['/wallet-prices', '/tier-limits', '/free-tier', '/payments-status'];
  const received = await Promise.all(wanted.map(async path => {
    const response = await fetchNeuralDeepMetadata(origin + path, {method:'GET', redirect:'error'});
    return response.text();
  }));
  assert.deepEqual(received, wanted);
  assert.deepEqual(paths.toSorted(), wanted.toSorted());
  assert.equal(sockets.size, 1);
});

test('NeuralDeep sends one POST after two failed handshakes and never resends an accepted POST on disconnect', async t => {
  const {Agent, buildConnector} = require('undici');
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({path:req.url, method:req.method, body});
    if (req.url === '/lost-response') req.socket.destroy();
    else res.end('received');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const attempts = [];
  const connect = neuralDeepConnector(options => {
    const dial = buildConnector(options);
    return (destination, callback) => {
      attempts.push(options.timeout);
      if (attempts.length <= 2) queueMicrotask(() => callback(failure('UND_ERR_CONNECT_TIMEOUT')));
      else dial(destination, callback);
    };
  });
  const agent = new Agent({connect, connections:1});
  t.after(async () => {
    await agent.destroy();
    await new Promise(resolve => server.close(resolve));
  });
  const post = path => fetch(origin + path, {method:'POST', body:path, dispatcher:agent});
  assert.equal(await (await post('/complete')).text(), 'received');
  assert.equal(attempts.length, 3);
  assert.ok(attempts[0] > 0 && attempts[0] === attempts[1]);
  assert.equal(attempts[2], undefined, 'The last dial uses the normal TLS handshake timeout');
  await assert.rejects(post('/lost-response'));
  assert.deepEqual(requests, ['/complete', '/lost-response'].map(path => ({path, method:'POST', body:path})));
});

test('NeuralDeep bounds cold connection attempts and propagates TLS validation failures immediately', async () => {
  const destination = {hostname:'fixture.invalid', protocol:'https:', port:443};
  for (const [code, expected] of [['UND_ERR_CONNECT_TIMEOUT', 3], ['ERR_TLS_CERT_ALTNAME_INVALID', 1], ['ECONNRESET', 1]]) {
    const error = failure(code);
    let attempts = 0;
    const connect = neuralDeepConnector(() => (options, callback) => {
      assert.equal(options, destination);
      attempts++;
      queueMicrotask(() => callback(error));
    });
    const received = await new Promise(resolve => connect(destination, resolve));
    assert.equal(received, error);
    assert.equal(attempts, expected);
  }
});
