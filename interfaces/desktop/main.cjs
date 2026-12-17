const { app, BrowserWindow, dialog, Menu, session, shell } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

app.commandLine.appendSwitch("lang", "en-US");

const bundle = path.join(process.resourcesPath, "desktop");
let window;
let backend;
let origin;
let closing = false;

function focusWindow() {
  if (window?.isMinimized()) window.restore();
  window?.show();
  window?.focus();
}

async function start() {
  const profile = app.getPath("userData");
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
  const partition = session.fromPartition("persist:pritha-control-center");
  window = new BrowserWindow({
    title: "Pritha", width: 1370, height: 900, minWidth: 700, minHeight: 480,
    backgroundColor: "#11141f",
    webPreferences: { session: partition, nodeIntegration: false, contextIsolation: true, sandbox: true, webviewTag: false },
  });
  const view = window.webContents;
  const local = url => { try { return Boolean(origin) && new URL(url).origin === origin; } catch { return false; } };
  view.on("will-navigate", (event, url) => { if (!local(url)) event.preventDefault(); });
  view.on("will-redirect", (event, url) => { if (!local(url)) event.preventDefault(); });
  view.on("will-attach-webview", event => event.preventDefault());
  view.setWindowOpenHandler(({ url }) => {
    if (local(url)) void window.loadURL(url);
    else if (/^https:\/\//i.test(url)) {
      void dialog.showMessageBox(window, { type: "question", buttons: ["Cancel", "Open browser"], defaultId: 0,
        message: "Open this website in your browser?", detail: new URL(url).origin }).then(({ response }) => {
        if (response === 1) return shell.openExternal(url);
      });
    }
    return { action: "deny" };
  });
  partition.setPermissionCheckHandler((contents, permission, requestingOrigin) =>
    contents === view && local(requestingOrigin) && (permission === "media" || permission === "clipboard-sanitized-write"));
  partition.setPermissionRequestHandler((contents, permission, callback, details) => {
    if (contents !== view || !local(contents.getURL()) || !local(details.requestingUrl)) return callback(false);
    if (permission === "clipboard-sanitized-write") return callback(true);
    if (permission !== "media" || !details.isMainFrame || !details.mediaTypes?.every(type => type === "audio")) return callback(false);
    void dialog.showMessageBox(window, { type: "question", buttons: ["Cancel", "Allow microphone"],
      message: "Allow Pritha to use your microphone for Voice?" }).then(result => callback(result.response === 1), () => callback(false));
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === "darwin" ? [{ role: "appMenu" }] : []),
    { label: "File", submenu: [{ label: "Open workspace folder", click: () => shell.openPath(path.join(profile, "Workspace")) },
      { type: "separator" }, { role: "quit" }] }, { role: "editMenu" },
    { label: "Go", submenu: [["Agents", "/agents"], ["Knowledge", "/knowledge"], ["Connect & chat", "/task-chat/direct"],
      ["Task Chat", "/task-chat"], ["Voice", "/voice"], ["Settings", "/settings"]].map(([label, route]) =>
      ({ label, click: () => { if (origin) void window.loadURL(origin + route); } })) },
    { label: "View", submenu: [{ role: "reload" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { role: "togglefullscreen" }] },
  ]));
  await window.loadFile(path.join(__dirname, "loading.html"));
  const bin = path.join(bundle, "bin");
  const node = path.join(bin, process.platform === "win32" ? "node.exe" : "node");
  // Keep the new instance independent of shell-selected roots and provider secrets.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(systemroot|windir|comspec|pathext|temp|tmp|tmpdir|home|userprofile|localappdata|appdata|lang|lc_all|display|wayland_display|xdg_runtime_dir)$/i.test(key)));
  env.PATH = bin + path.delimiter + (process.env.PATH || "");
  env.PRITHA_DESKTOP_VERSION = app.getVersion();
  env.NODE_PATH = path.join(bundle, "Pritha/interfaces/control-center/node_modules");
  env.CODEX_HOME = path.join(profile, "State", "private", "codex");
  fs.mkdirSync(env.CODEX_HOME, { recursive: true, mode: 0o700 });
  const logDir = path.join(profile, "State", "logs");
  fs.mkdirSync(logDir, { recursive: true, mode: 0o700 });
  const log = fs.openSync(path.join(logDir, "desktop-startup.log"), "w", 0o600);
  try {
    backend = spawn(node, [path.join(bundle, "server.mjs"), profile], {
      env, cwd: bundle, windowsHide: true, stdio: ["ignore", log, log, "ipc"],
    });
  } finally { fs.closeSync(log); }
  const ready = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Startup timed out.")), 240_000);
    backend.once("error", error => { clearTimeout(timeout); reject(error); });
    backend.once("exit", () => {
      clearTimeout(timeout);
      if (!origin) reject(new Error("The local Control Center stopped during startup."));
      else if (!closing) failed(new Error("The local Control Center stopped."));
    });
    backend.once("message", data => { clearTimeout(timeout); resolve(data); });
  });
  const address = new URL(ready.origin);
  if (address.protocol !== "http:" || address.hostname !== "127.0.0.1" || !address.port || !ready.secret) throw new Error("Invalid local Control Center address.");
  origin = address.origin;
  partition.webRequest.onBeforeSendHeaders({ urls: [origin + "/*"] }, (details, callback) => {
    if (details.webContentsId === view.id && local(details.url)) details.requestHeaders["X-Pritha-Desktop"] = ready.secret;
    callback({ requestHeaders: details.requestHeaders });
  });
  const lastPageFile = path.join(profile, "State", "desktop-last-page");
  const pages = new Set(["/task-chat/direct", "/agents", "/knowledge", "/settings", "/voice", "/dev", "/task-chat"]);
  let lastPage = "/task-chat/direct";
  try {
    const saved = fs.readFileSync(lastPageFile, "utf8");
    if (pages.has(saved)) lastPage = saved;
  } catch { /* A fresh profile opens the model connection screen. */ }
  const rememberPage = (_event, url) => {
    if (!local(url)) return;
    const route = new URL(url).pathname;
    if (!pages.has(route) || route === lastPage) return;
    lastPage = route;
    try { fs.writeFileSync(lastPageFile, route, { mode: 0o600 }); } catch { /* Navigation still works. */ }
  };
  view.on("did-navigate", rememberPage);
  view.on("did-navigate-in-page", rememberPage);
  await window.loadURL(origin + lastPage);
}

function failed(error) {
  if (closing) return;
  dialog.showErrorBox("Pritha could not open Control Center", error.message + "\n\nStartup details: " + path.join(app.getPath("userData"), "State", "logs", "desktop-startup.log"));
  app.quit();
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  const browserData = path.join(app.getPath("userData"), "State", "browser");
  fs.mkdirSync(browserData, { recursive: true, mode: 0o700 });
  app.setPath("sessionData", browserData);
  app.on("second-instance", focusWindow);
  app.on("before-quit", () => { closing = true; if (backend?.connected) backend.disconnect(); });
  app.on("window-all-closed", () => app.quit());
  app.whenReady().then(start).catch(failed);
}
