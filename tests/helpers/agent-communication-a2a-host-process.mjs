// A host process for the A2A interoperability test: the handler behind the
// Control Center route `/api/a2a/<agent>`, served over real HTTP on loopback
// for one temporary instance. It prints its port as one JSON line and runs
// until the test ends it.
// Usage: node agent-communication-a2a-host-process.mjs <config.json>
import fs from "node:fs";
import http from "node:http";
import { A2A_ROUTE, serveA2aHttpRequest } from "../../scripts/agent-communication/host.mjs";

const config = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const options = { root: config.root, stateRoot: config.stateRoot, agentParent: config.agentParent, readiness: () => config.readiness };

const server = http.createServer(async (incoming, outgoing) => {
  const chunks = [];
  for await (const chunk of incoming) chunks.push(chunk);
  const url = new URL(incoming.url, `http://${incoming.headers.host}`);
  if (!url.pathname.startsWith(`${A2A_ROUTE}/`)) { outgoing.writeHead(404).end(); return; }
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) headers.set(name, [].concat(value).join(", "));
  const request = new Request(url, { method: incoming.method, headers, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) });
  const response = await serveA2aHttpRequest(request, { ...options, agent: decodeURIComponent(url.pathname.slice(A2A_ROUTE.length + 1)) });
  outgoing.writeHead(response.status, Object.fromEntries(response.headers));
  outgoing.end(Buffer.from(await response.arrayBuffer()));
});
server.listen(0, "127.0.0.1", () => process.stdout.write(`${JSON.stringify({ port: server.address().port })}\n`));
