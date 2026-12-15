import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { directChat } from "../interfaces/desktop/direct-chat.mjs";
import { childProviderConfiguration, requestChildModel } from "../scripts/lib/child-model-client.mjs";

test("desktop direct chat sends only submitted text to the selected API model without any client or tools", async t => {
  const calls = [];
  const model = "example/text-model";
  const messages = [{ role: "user", content: "First" }, { role: "assistant", content: "Previous answer" }, { role: "user", content: "Next" }];
  const fetchImpl = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body), redirect: options.redirect });
    return Response.json({ model, choices: [{ finish_reason: "stop", message: { role: "assistant", content: "An answer." } }] });
  };
  let origin;
  const server = createServer((req, res) => void directChat(req, res, origin, { configure: childProviderConfiguration,
    requestModel: (config, input, auth) => requestChildModel(config, input, { ...auth, fetchImpl }) }));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  origin = "http://127.0.0.1:" + server.address().port;
  const call = (site, selected = model) => fetch(origin, { method: "POST", headers: { origin: site, "content-type": "application/json" },
    body: JSON.stringify({ model: selected, key: "synthetic-only", messages }) });
  assert.equal((await call("https://example.test")).status, 403);
  assert.equal((await call(origin, "invalid")).status, 400);
  const response = await call(origin);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { text: "An answer." });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://openrouter.ai/api/v1/chat/completions");
  assert.deepEqual(calls[0].body.messages, messages);
  assert.equal(calls[0].body.model, model);
  assert.equal(calls[0].body.tools, undefined);
  assert.equal(calls[0].redirect, "error");
});
