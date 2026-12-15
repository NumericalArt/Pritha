// This foreground child belongs to one desktop window. Its IPC channel closes
// with Electron, including a parent crash. It never uses the managed service.
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { prepareWorkspace } from "./workspace.mjs";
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
  if (!handle || req.headers.host !== new URL(origin).host || req.headers["x-pritha-desktop"] !== secret) {
    res.writeHead(403).end();
    return;
  }
  delete req.headers["x-pritha-desktop"];
  handle(req, res);
});
server.on("upgrade", (_req, socket) => socket.destroy());
// Binding port zero on the actual HTTP server makes a separate live instance
// or a second app unable to claim the port between selection and startup.
await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
});
const port = server.address().port;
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
