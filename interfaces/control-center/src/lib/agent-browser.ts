import type { ControlCenterAgent, ControlCenterStatus } from "./control-center/types";
import type { AccessMode } from "./access-mode";

export type BrowserConnection = "Local" | "Tailscale" | "External" | "LAN" | "Pritha";
export type BrowserPage = {
  href: string;
  agentId?: string;
  connection: BrowserConnection;
  kind: "website" | "agent" | "status" | "interaction" | "unavailable";
  embed: boolean;
  requestedHref?: string;
};
// Navigation never needs credentials, command plans, delivery evidence or agent history.
export type BrowserAgent = Pick<ControlCenterAgent, "id" | "name" | "url" | "browser"> & {
  identity?: Pick<NonNullable<ControlCenterAgent["identity"]>, "status" | "agentId" | "routeAliases">;
  ui: Pick<ControlCenterAgent["ui"], "activity" | "state">;
  readiness: Pick<ControlCenterAgent["readiness"], "status">;
  operations: Pick<ControlCenterAgent["operations"], "interactionUrl">;
};

export function browserRouteFromAgent(agent: ControlCenterAgent): BrowserAgent {
  const { id, name, url, browser, identity, ui, readiness, operations } = agent;
  return { id, name, url, browser,
    identity: identity && { status: identity.status, agentId: identity.agentId, routeAliases: identity.routeAliases },
    ui: { state: ui.state, activity: ui.activity }, readiness: { status: readiness.status },
    operations: { interactionUrl: operations.interactionUrl },
  };
}

export function browserDetailFromAgent(agent: ControlCenterAgent) {
  const { id, name, mission, identity, url, ui, readiness, folder, health, control, operations, lifecycle,
    version, versionStatus, resultReadiness, communication } = agent;
  return { id, name, mission, identity, url, ui, readiness, folder, health, version, versionStatus,
    operations: { status: operations.status, localUrl: operations.localUrl, issue: operations.issue },
    lifecycle: { outcome: lifecycle.outcome, delivery: lifecycle.delivery },
    control: { executionMode: control.executionMode, reason: control.reason }, resultReadiness, communication };
}
export type BrowserAgentDetail = ReturnType<typeof browserDetailFromAgent>;

export type BrowserEnvironment = {
  agents: BrowserAgent[];
  access: ControlCenterStatus["access"];
  origin: string;
  mode?: AccessMode;
};

export function webUrl(raw?: string, base?: string) {
  if (!raw) return undefined;
  try {
    const url = new URL(raw, base);
    if (/^https?:$/.test(url.protocol) && !url.username && !url.password) return url;
  } catch { /* Relative file paths and unsupported input are not websites. */ }
}

function isLoopback(url: URL) {
  return url.hostname === "localhost" || url.hostname.endsWith(".localhost") ||
    url.hostname === "[::1]" || /^127\.(?:\d{1,3}\.){2}\d{1,3}$/.test(url.hostname);
}

export function addressUrl(input: string) {
  const value = input.trim();
  if (/^https?:\/\//i.test(value)) return webUrl(value);
  if (!/^(?:localhost|\[[\da-f:]+\]|[\w-]+(?:\.[\w-]+)+)(?::\d+)?(?:[/?#][^\s]*)?$/i.test(value)) return undefined;
  const url = webUrl("https://" + value);
  if (url && isLoopback(url)) url.protocol = "http:";
  return url;
}

function pathBase(url: URL) { return url.pathname.replace(/\/+$/, ""); }
function inside(path: string, base: string) { return path === base || path.startsWith(base + "/"); }
function controlRoute(url: URL) {
  return /^\/(?:$|(?:agents|api|voice|task-chat|codex|settings|knowledge|dev|_next)(?:\/|$))/.test(url.pathname);
}
type Endpoint = { agent: BrowserAgent; base: URL; connection: BrowserConnection };

function sameEndpoint(a: URL, b: URL) {
  const loopbackNames = ["localhost", "127.0.0.1", "[::1]"];
  return a.origin === b.origin || (a.protocol === b.protocol && a.port === b.port &&
    loopbackNames.includes(a.hostname) && loopbackNames.includes(b.hostname));
}

function endpoints(agent: BrowserAgent, env: BrowserEnvironment): Endpoint[] {
  const items: Endpoint[] = [];
  function add(raw: string | undefined, connection: BrowserConnection) {
    const base = webUrl(raw);
    if (base && (connection !== "External" || base.protocol === "https:")) items.push({ agent, base, connection });
  }
  add(agent.url.local, "Local");
  add(agent.url.tailscale, "Tailscale");
  add(agent.url.external, "External");
  const local = webUrl(agent.url.local);
  const lan = webUrl(env.access.lanUrl);
  if (local && isLoopback(local) && lan && env.access.lan === "ready") {
    local.hostname = lan.hostname;
    local.protocol = lan.protocol;
    local.port ||= lan.port;
    add(local.href, "LAN");
  }
  return items;
}

function statusPage(agent: BrowserAgent, env: BrowserEnvironment, kind: BrowserPage["kind"] = "status", connection: BrowserConnection = "Pritha"): BrowserPage {
  const url = new URL("/agents/" + encodeURIComponent(agent.id), env.origin);
  if (kind === "interaction") url.hash = "try-agent";
  return { href: url.href, agentId: agent.id, connection, kind, embed: true };
}

function matchStatus(url: URL, env: BrowserEnvironment) {
  const path = /^\/agents\/([^/]+)\/?$/.exec(url.pathname);
  const controlOrigins = [env.origin, env.access.localhost, env.access.tailscaleUrl, env.access.lanUrl];
  if (!path || !controlOrigins.some(value => webUrl(value)?.origin === url.origin)) return undefined;
  let id: string;
  try { id = decodeURIComponent(path[1]); } catch { return undefined; }
  const agent = env.agents.find(item => item.id === id);
  const aliases = env.agents.filter(item => item.identity?.status !== "conflict" &&
    (item.identity?.agentId === id || item.identity?.routeAliases?.includes(id)));
  return agent || (aliases.length === 1 ? aliases[0] : undefined);
}

function agentPage(endpoint: Endpoint, url: URL, env: BrowserEnvironment): BrowserPage {
  const { agent } = endpoint;
  if (agent.identity?.status === "conflict" || agent.readiness.status === "stopped") return statusPage(agent, env);
  if (agent.browser?.apiOnly || agent.operations.interactionUrl) return statusPage(agent, env, agent.operations.interactionUrl ? "interaction" : "status");
  const choices = endpoints(agent, env);
  let target = endpoint;
  if (endpoint.connection === "Local" && (env.mode === "tailscale" || (isLoopback(endpoint.base) && !isLoopback(new URL(env.origin))))) {
    const remote = choices.find(item => item.connection === (env.mode === "lan" ? "LAN" : "Tailscale"));
    if (!remote) return { ...statusPage(agent, env, "unavailable", env.mode === "lan" ? "LAN" : "Tailscale"), requestedHref: url.href };
    target = remote;
  }
  const href = new URL(target.base);
  const suffix = url.pathname.slice(pathBase(endpoint.base).length);
  href.pathname = pathBase(target.base) + suffix;
  href.search = url.search;
  href.hash = url.hash;
  if (href.origin === env.origin && controlRoute(href)) return statusPage(agent, env);
  const permitted = agent.browser?.embedOrigins.includes(env.origin) === true &&
    (agent.browser.embedPaths || ["/"]).some(path => inside(suffix || "/", path.replace(/\/+$/, "")));
  return { href: href.href, agentId: agent.id, connection: target.connection, kind: "agent",
    embed: permitted && !(env.origin.startsWith("https:") && href.protocol === "http:" && !isLoopback(href)) };
}

export function agentHome(agent: BrowserAgent, env: BrowserEnvironment): BrowserPage {
  if (agent.identity?.status === "conflict" || agent.readiness.status === "stopped") return statusPage(agent, env);
  if (agent.operations.interactionUrl) return statusPage(agent, env, "interaction");
  const choices = endpoints(agent, env);
  const endpoint = choices.find(item => env.mode === "tailscale" ? item.connection === "Tailscale" : env.mode === "lan" && item.connection === "LAN") || choices[0];
  if (!endpoint || (agent.ui.activity !== "active" && endpoint.connection !== "External")) return statusPage(agent, env);
  return agentPage(endpoint, endpoint.base, env);
}

export function connectionOptions(agent: BrowserAgent, current: BrowserPage, env: BrowserEnvironment): BrowserPage[] {
  const choices = endpoints(agent, env);
  const url = webUrl(current.requestedHref || current.href);
  const source = url && choices.find(item => sameEndpoint(item.base, url) && inside(url.pathname, pathBase(item.base)));
  return choices.filter(item => item.connection !== "Local" || !isLoopback(item.base) || isLoopback(new URL(env.origin))).map(item => {
    const target = new URL(item.base);
    if (source && url && item.connection !== "External" && source.connection !== "External") {
      target.pathname = pathBase(item.base) + url.pathname.slice(pathBase(source.base).length);
      target.search = url.search;
      target.hash = url.hash;
    }
    return agentPage(item, target, { ...env, mode: item.connection === "Local" ? "localhost" : env.mode });
  }).filter(item => item.kind === "agent");
}

export function resolveBrowserLink(raw: string, env: BrowserEnvironment): BrowserPage | undefined {
  if (!/^https?:\/\//i.test(raw) && !/^\/agents\/[^/]/.test(raw)) return;
  const url = webUrl(raw, env.origin);
  if (!url) return;
  const agent = matchStatus(url, env);
  if (agent) return statusPage(agent, env, url.hash === "#try-agent" ? "interaction" : "status");
  const sameOrigin = url.origin === env.origin;
  if (sameOrigin && controlRoute(url)) return;
  const matches = env.agents.filter(item => item.identity?.status !== "conflict").flatMap(item => endpoints(item, env))
    .filter(item => sameEndpoint(item.base, url) && (!sameOrigin || pathBase(item.base) !== "") && inside(url.pathname, pathBase(item.base)))
    .sort((a, b) => pathBase(b.base).length - pathBase(a.base).length);
  const best = matches[0];
  if (best && !matches.some(item => item.agent.id !== best.agent.id && pathBase(item.base).length === pathBase(best.base).length)) return agentPage(best, url, env);
  if (sameOrigin) return;
  return { href: url.href, connection: "External", kind: "website", embed: false };
}
