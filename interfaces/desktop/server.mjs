// This foreground child belongs to one desktop window. Its IPC channel closes
// with Electron, including a parent crash. It never uses the managed service.
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { directChat } from "./direct-chat.mjs";
import { childProviderConfiguration, requestChildModel } from "./Pritha/scripts/lib/child-model-client.mjs";
import { desktopChatModels, requestOpenAIText } from "./Pritha/scripts/lib/desktop-chat-models.mjs";
import { prepareWorkspace } from "./workspace.mjs";
import { tokenPattern as familyToken } from "./Pritha/scripts/family-memory/policy.mjs";
import { prithaRootEnvironment, resolvePrithaStateRoot, resolvePrithaAgentParent } from "./Pritha/scripts/lib/paths.mjs";
import { resolvePrithaMemoryDatabase } from "./Pritha/scripts/lib/state-files.mjs";

if (!process.send || !process.argv[2] || !path.isAbsolute(process.argv[2])) throw new Error("Open Pritha from its desktop application.");
process.once("disconnect", () => process.exit(0));
process.once("SIGTERM", () => process.exit(0));
const bundle = path.dirname(fileURLToPath(import.meta.url));
const release = JSON.parse(readFileSync(path.join(bundle, "release.json"), "utf8"));
const { workspace, state, agents } = prepareWorkspace(bundle, process.argv[2], release);
Object.assign(process.env, prithaRootEnvironment(workspace), {
  PRITHA_STATE_ROOT: resolvePrithaStateRoot({ root: workspace, stateRoot: state }),
  PRITHA_AGENT_PARENT: resolvePrithaAgentParent({ root: workspace, agentParent: agents }),
  PRITHA_DESKTOP: "1", PRITHA_INSTANCE_ID: "desktop", PRITHA_INSTANCE_ROLE: "desktop",
  PRITHA_CONTROL_CENTER_HOST: "127.0.0.1", PRITHA_CONTROL_CENTER_RELEASE_COMMIT: release.commit,
  PRITHA_PROVIDER_PROFILE: "local", NEXT_TELEMETRY_DISABLED: "1", NODE_ENV: "production",
});
const indexReceipt = path.join(state, "desktop-index-version");
if (!existsSync(resolvePrithaMemoryDatabase()) || !existsSync(indexReceipt) || readFileSync(indexReceipt, "utf8") !== release.commit) {
  execFileSync(process.execPath, [path.join(bundle, "Pritha/scripts/rebuild-memory.mjs")], {
    cwd: workspace, windowsHide: true, stdio: ["ignore", "ignore", "inherit"], timeout: 180_000,
  });
  writeFileSync(indexReceipt, release.commit, { mode: 0o600 });
}
const dir = path.join(bundle, "Pritha/interfaces/control-center");
process.chdir(dir);
const require = createRequire(path.join(dir, "package.json"));
const next = require("next");
const secret = randomBytes(32).toString("base64url");
let handle;
let origin;
const server = createServer((req, res) => {
  // The host handlers authenticate the grant. A child never receives the window credential.
  const bearer = req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1] || "";
  const childRequest = !req.headers.origin && !req.headers["sec-fetch-site"];
  const childDictionary = childRequest && req.method === "POST" && req.url === "/api/family-memory" && familyToken.test(bearer);
  const nativePeer = req.method === "POST" && req.url === "/api/agent-communication";
  const a2aPeer = (req.method === "GET" || req.method === "POST") &&
    /^\/api\/a2a\/[A-Za-z0-9][A-Za-z0-9._-]{0,159}(?:\?A2A-Version=\d+(?:\.\d+){0,2})?$/.test(req.url || "");
  const childPeer = childRequest && (nativePeer || a2aPeer) && /^[a-f0-9]{64}$/.test(bearer);
  const childModel = childRequest && req.method === "POST" && req.url === "/api/child-model" && /^[a-f0-9]{64}$/.test(bearer);
  if (!handle || req.headers.host !== new URL(origin).host || (!childDictionary && !childPeer && !childModel && req.headers["x-pritha-desktop"] !== secret)) {
    res.writeHead(403).end();
    return;
  }
  delete req.headers["x-pritha-desktop"];
  if (req.url === "/api/desktop/direct-chat" || req.url === "/api/desktop/direct-chat/models") {
    void directChat(req, res, origin, { configure: childProviderConfiguration, requestModel: requestChildModel, listModels: desktopChatModels, requestOpenAI: requestOpenAIText });
    return;
  }
  handle(req, res);
});
server.on("upgrade", (_req, socket) => socket.destroy());
// A stable origin keeps browser preferences across visits. If the saved port
// now belongs to another program, bind a new port on our own server.
const portFile = path.join(state, "desktop-port");
const preferred = existsSync(portFile) ? Number(readFileSync(portFile, "utf8")) : 0;
function listen(port) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => { server.removeListener("error", reject); resolve(); });
  });
}
try { await listen(Number.isInteger(preferred) && preferred >= 1024 && preferred <= 65535 ? preferred : 0); }
catch (error) { if (!["EADDRINUSE", "EACCES"].includes(error.code)) throw error; await listen(0); }
const port = server.address().port;
writeFileSync(portFile, String(port), { mode: 0o600 });
origin = "http://127.0.0.1:" + port;
process.env.PRITHA_CONTROL_CENTER_PORT = String(port);
const app = next({ dev: false, dir, hostname: "127.0.0.1", port });
await app.prepare();
handle = app.getRequestHandler();
const health = await fetch(origin + "/api/health", { headers: { "x-pritha-desktop": secret }, signal: AbortSignal.timeout(45_000) });
const status = await health.json();
if (!health.ok || status.service !== "pritha-control-center" || status.instance?.id !== "desktop" ||
    status.instance?.port !== port || status.release?.buildId !== release.buildId ||
    status.release?.commit !== release.commit.slice(0, 12) || !status.execution?.runtimeReady) {
  throw new Error("The packaged Control Center failed its startup check.");
}
process.send({ origin, secret });
