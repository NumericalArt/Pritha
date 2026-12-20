import assert from "node:assert/strict";
import test from "node:test";
import { addressUrl, agentHome, connectionOptions, resolveBrowserLink } from "../interfaces/control-center/src/lib/agent-browser.ts";

const local = "http://127.0.0.1:4123/app";
const tail = "https://agent.example/served/atlas";
const origin = "https://control.example";
const agent = { id: "atlas", identity: { status: "identified", agentId: "atlas", routeAliases: ["old-atlas"] },
  url: { local, tailscale: tail, external: "https://public.example/atlas" }, browser: { embedOrigins: [origin], embedPaths: ["/reports"] },
  readiness: { status: "local_ready" }, operations: {}, ui: { activity: "active" } };
const env = { origin, agents: [agent], access: { localhost: "http://127.0.0.1:3420" }, mode: "localhost" };

test("a remote device maps a registered loopback link through the agent's served prefix, retaining the resource", () => {
  const page = resolveBrowserLink("http://localhost:4123/app/reports/weekly?view=short#summary", env);
  assert.equal(page.href, tail + "/reports/weekly?view=short#summary");
  assert.equal(page.agentId, agent.id);
  assert.equal(page.connection, "Tailscale");
  assert.equal(page.embed, true);
  assert.equal(resolveBrowserLink(local + "/reportshop", env).embed, false);
  assert.equal(resolveBrowserLink(local + "/reports", { ...env, origin: "https://another.example" }).embed, false);
  assert.equal(resolveBrowserLink("https://public.example/atlas/reports", env).connection, "External");
});

test("matching uses complete path prefixes and refuses ambiguous ownership", () => {
  const child = { ...agent, id: "child", url: { tailscale: tail + "/child" } };
  assert.equal(resolveBrowserLink(tail + "/child/r", { ...env, agents: [agent, child] }).agentId, "child");
  assert.equal(resolveBrowserLink(tail + "s", env).kind, "website");
  assert.equal(resolveBrowserLink(tail, { ...env, agents: [agent, { ...agent, id: "another" }] }).kind, "website");
  assert.equal(resolveBrowserLink("/agents/old-atlas#try-agent", env).kind, "interaction");
  assert.equal(resolveBrowserLink("/agents/../settings", env), undefined);
  assert.equal(resolveBrowserLink("https://user:pass@public.example/atlas", env), undefined);
});

test("a declared agent on a shared origin may embed only its own served paths", () => {
  const instance = { ...env, agents: [{ ...agent, url: { tailscale: origin + "/served/atlas" } }] };
  assert.equal(resolveBrowserLink(origin + "/served/atlas/reports/weekly", instance).embed, true);
  assert.equal(resolveBrowserLink(origin + "/settings", instance), undefined);
  assert.equal(agentHome({ ...agent, url: { tailscale: origin } }, instance).kind, "status");
});

test("choosing another private connection keeps the report and choosing External starts at its registered base", () => {
  const host = { ...env, origin: env.access.localhost, mode: "tailscale" };
  const report = "/reports/weekly?view=short#summary";
  const page = resolveBrowserLink(tail + report, host);
  const byRoute = Object.fromEntries(connectionOptions(agent, page, host).map(choice => [choice.connection, choice.href]));
  assert.equal(byRoute.Local, local + report);
  assert.equal(byRoute.Tailscale, tail + report);
  assert.equal(byRoute.External, agent.url.external);
  assert.ok(connectionOptions(agent, page, env).every(choice => choice.connection !== "Local"));
});

test("missing private routes, legacy framing support and stopped or API-only agents", () => {
  const unavailable = { ...agent, url: { local, external: "https://public.example/atlas" } };
  const missing = resolveBrowserLink(local + "/reports/weekly", { ...env, agents: [unavailable] });
  assert.equal(missing.kind, "unavailable");
  assert.equal(missing.requestedHref, local + "/reports/weekly");
  assert.equal(agentHome({ ...agent, browser: undefined }, env).embed, false);
  assert.equal(agentHome({ ...agent, readiness: { status: "stopped" } }, env).kind, "status");
  assert.equal(agentHome({ ...agent, operations: { interactionUrl: "/agents/atlas#try-agent" } }, env).kind, "interaction");
  assert.equal(addressUrl("localhost:4123/app").href, local.replace("127.0.0.1", "localhost"));
  assert.equal(addressUrl("walking routes"), undefined);
});
