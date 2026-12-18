// A fake specialist as a real process, for recovery tests. It writes the
// managed service record for its own pid, answers /health, appends every
// product input to a log file so the test can count requests, and never
// answers an input whose text starts with "HOLD": the test ends the process.
// Usage: node agent-communication-specialist-process.mjs <project> <route> <log>
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { randomUUID } from "node:crypto";

const [project, route, log] = process.argv.slice(2);
const instanceId = randomUUID();
const server = http.createServer(async (request, response) => {
  response.setHeader("content-type", "application/json");
  if (request.method === "GET" && request.url === "/health") { response.end(JSON.stringify({ status: "ok", instance_id: instanceId, pid: process.pid })); return; }
  if (request.method !== "POST" || request.url !== route) { response.statusCode = 404; response.end("{}"); return; }
  let body = "";
  for await (const chunk of request) body += chunk;
  const input = JSON.parse(body);
  fs.appendFileSync(log, `${JSON.stringify(input)}\n`);
  if (String(input.text).startsWith("HOLD")) return;
  response.end(JSON.stringify({ bullets: String(input.text).split(/(?<=\.)\s+/).filter(Boolean).slice(0, input.bullets) }));
});
server.listen(0, "127.0.0.1", () => {
  const root = fs.realpathSync(project);
  fs.writeFileSync(path.join(root, ".state/service.pid.json"), JSON.stringify({
    pid: process.pid, instance_id: instanceId, project_root: root, server_path: path.join(root, "scripts/server.mjs"), port: server.address().port,
  }));
  process.stdout.write("ready\n");
});
