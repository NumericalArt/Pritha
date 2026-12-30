import { prithaEnvValue } from "@/lib/pritha-env";
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { getPrithaRuntimeSettings } from "@/lib/realtime/pritha-runtime";
import { DESKTOP_CODEX_BIN_CANDIDATES } from "@/lib/settings/codex-binaries";
import { codexAppTurnSettings,normalizeCodexModelList } from "@/lib/settings/codex-model-catalog";
import { resolvePrithaRoot } from "@/lib/pritha-paths";
import { captureNativeRequest, expireNativeRequests } from "./native-requests";
import { CodexChatPrivateStore } from "./private-store";
import { effectiveCodexHome, legacyIdentityMatches, storageIdentity, verifyNativeThreadIdentity } from "./storage-identity";
import { desktopAccountMessage, readDesktopCodexAccount } from "./desktop-account";
import type { RuntimeCapabilityMap, RuntimeProviderId, RuntimeProviderView, RuntimeStatus } from "./types";

export type RpcMessage = {
  id?: string | number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { message?: string; code?: number; data?: unknown };
};

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

type ProviderProbe = {
  providerId: RuntimeProviderId;
  binary: string;
  view: RuntimeProviderView;
  probedAt: number;
};

export type RuntimeNotificationOrigin = { stateIdentityHash: string; runtimeVersion: string | null };
type NotificationHandler = (providerId: RuntimeProviderId, message: RpcMessage, origin: RuntimeNotificationOrigin) => void | Promise<void>;
type ExitHandler = (providerId: RuntimeProviderId, exitCode: number | null, signal: NodeJS.Signals | null) => void | Promise<void>;
export type RuntimeToolHandler = (providerId: RuntimeProviderId, message: RpcMessage, origin: RuntimeNotificationOrigin) => Promise<unknown>;

const PROBE_TTL_MS = 60_000;
const VERSION_FAILURE_TTL_MS = 5_000;
const REQUEST_TIMEOUT_MS = 20_000;
const runCommand = promisify(execFile);

function asText(value: unknown, max = 500) {
  return String(value || "").trim().slice(0, max);
}

function transportFailure(value: unknown) {
  const message = String(value instanceof Error ? value.message : value || "");
  return /unavailable|exited|connection closed|broken pipe|EPIPE|write after end|could not start|startup timed out/i.test(message);
}

function retryableReadFailure(value: unknown) {
  const message = String(value instanceof Error ? value.message : value || "");
  return transportFailure(value) || /request timed out: thread\/read/i.test(message);
}

function emptyCapabilities(): RuntimeCapabilityMap {
  return {
    fullChat: false,
    nativeHistory: false,
    listThreads: false,
    readThread: false,
    forkThread: false,
    archiveThread: false,
    unarchiveThread: false,
    renameThread: false,
    pinThread: false,
    steerTurn: false,
    interruptTurn: false,
    commandApprovals: false,
    fileChangeApprovals: false,
    permissionApprovals: false,
    requestUserInput: false,
    historyPagination: false,
    audioInput: false,
  };
}

function childEnvironment(home = effectiveCodexHome()) {
  const env: NodeJS.ProcessEnv = { ...process.env, CODEX_HOME: home };
  if (prithaEnvValue("PRITHA_REALTIME_CODEX_USE_PROXY") === "1") return env;
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]) delete env[key];
  env.NO_PROXY = env.NO_PROXY || "127.0.0.1,localhost";
  env.no_proxy = env.no_proxy || env.NO_PROXY;
  return env;
}

type VersionProbe = { version: string | null; warning: string | null };

async function readCodexVersion(binary: string, cwd: string): Promise<VersionProbe> {
  const helper = path.join(/* turbopackIgnore: true */ resolvePrithaRoot(), "scripts", "lib", "codex-version-probe.mjs");
  // The helper enforces the CLI deadline. A timer on the HTTP thread can
  // destroy the pipes after a successful exit but before Node reads them.
  try {
    const { stdout } = await runCommand(process.execPath, [helper, binary], {
      cwd, env: childEnvironment(), encoding: "utf8", maxBuffer: 4_096,
    });
    return JSON.parse(stdout) as VersionProbe;
  } catch {
    return { version: null, warning: "The Codex version check could not run." };
  }
}

function commandPath(command: string) {
  if (path.isAbsolute(command)) return existsSync(command) ? command : null;
  return String(process.env.PATH || "").split(path.delimiter).filter(Boolean)
    .map(directory => path.resolve(directory, command)).find(candidate => {
      try { const stat = statSync(candidate); return stat.isFile() && Boolean(stat.mode & 0o111); } catch { return false; }
    }) || null;
}

function firstExisting(candidates: Array<string | undefined | null>) {
  for (const candidate of candidates) {
    const value = asText(candidate, 2_000);
    if (!value) continue;
    const resolved = commandPath(value);
    if (resolved) return resolved;
  }
  return null;
}

function resolveProviderBinary(providerId: RuntimeProviderId) {
  if (providerId === "desktop_bundled") {
    return firstExisting([
      process.env.PRITHA_CODEX_CHAT_DESKTOP_BIN,
      process.env.PRITHA_DESKTOP_CODEX_BIN,
      ...DESKTOP_CODEX_BIN_CANDIDATES,
    ]);
  }
  return firstExisting([
    process.env.PRITHA_CODEX_CHAT_CLI_BIN,
    process.env.CODEX_BIN,
    path.join(os.homedir(), ".local", "bin", "codex"),
    "/opt/homebrew/bin/codex",
    "/usr/local/bin/codex",
    "codex",
  ]);
}

function fileNamesRecursively(directory: string, output = new Set<string>()) {
  if (!existsSync(directory)) return output;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) fileNamesRecursively(absolute, output);
    else if (entry.isFile()) output.add(entry.name);
  }
  return output;
}

function has(files: Set<string>, name: string) {
  return files.has(`${name}.json`);
}

function capabilitiesFromSchema(files: Set<string>) {
  const capabilities = emptyCapabilities();
  capabilities.goalControl = has(files, "ThreadGoalGetParams") && has(files, "ThreadGoalSetParams");
  capabilities.listThreads = has(files, "ThreadListParams") && has(files, "ThreadListResponse");
  capabilities.readThread = has(files, "ThreadReadParams") && has(files, "ThreadReadResponse");
  capabilities.nativeHistory = capabilities.readThread;
  capabilities.forkThread = has(files, "ThreadForkParams");
  capabilities.archiveThread = has(files, "ThreadArchiveParams");
  capabilities.unarchiveThread = has(files, "ThreadUnarchiveParams");
  capabilities.renameThread = has(files, "ThreadNameSetParams");
  capabilities.pinThread = has(files, "ThreadMetadataUpdateParams");
  capabilities.steerTurn = has(files, "TurnSteerParams");
  capabilities.interruptTurn = has(files, "TurnInterruptParams");
  capabilities.commandApprovals = [...files].some((name) => /Command.*Approval.*Params\.json/i.test(name));
  capabilities.fileChangeApprovals = [...files].some((name) => /(FileChange|ApplyPatch).*Approval.*Params\.json/i.test(name));
  capabilities.permissionApprovals = [...files].some((name) => /Permission.*Request.*Params\.json/i.test(name));
  capabilities.requestUserInput = has(files, "ToolRequestUserInputParams");
  capabilities.historyPagination = has(files, "ThreadTurnsListParams") && has(files, "ThreadItemsListParams");
  capabilities.audioInput = false;
  capabilities.fullChat = [
    "ThreadStartParams",
    "ThreadResumeParams",
    "ThreadListParams",
    "ThreadReadParams",
    "TurnStartParams",
    "AgentMessageDeltaNotification",
    "TurnCompletedNotification",
  ].every((name) => has(files, name));
  return capabilities;
}

function sandboxModeForAppServer(value: string) {
  if (value === "read-only") return "read-only";
  if (value === "danger-full-access") return "danger-full-access";
  return "workspace-write";
}

function sandboxModeForView(value: string): RuntimeStatus["selected"]["sandboxMode"] {
  if (value === "read-only") return "read_only";
  if (value === "danger-full-access") return "danger_full_access";
  return "workspace_write";
}

export class AppServerConnection {
  runtimeVersion: string | null = null;
  generation = randomUUID();
  readonly codexHome = effectiveCodexHome();
  readonly stateIdentityHash = storageIdentity(this.codexHome);
  private child: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private pending = new Map<string | number, PendingRequest>();
  private loadedThreads = new Set<string>();
  private loadedModels = new Map<string, string>();
  private emptyHandoffs = new Map<string,{cwd:string;model:string;file:string;stamp:string}>();
  private startPromise: Promise<void> | null = null;
  private notificationHandler: NotificationHandler;
  private disposing = false;

  constructor(
    readonly providerId: RuntimeProviderId,
    readonly binary: string,
    private readonly cwd: string,
    notificationHandler: NotificationHandler,
    private readonly exitHandler?: ExitHandler,
    private readonly historyOnly = false,
    private toolHandler?: RuntimeToolHandler,
  ) {
    this.notificationHandler = notificationHandler;
  }

  setNotificationHandler(handler: NotificationHandler) {
    this.notificationHandler = handler;
  }

  setToolHandler(handler?: RuntimeToolHandler) { this.toolHandler = handler; }

  notificationOrigin(): RuntimeNotificationOrigin {
    return { stateIdentityHash: this.stateIdentityHash, runtimeVersion: this.runtimeVersion };
  }

  isRunning() {
    return Boolean(this.child && this.child.exitCode === null && !this.child.killed);
  }

  async start() {
    if (this.startPromise) return this.startPromise;
    if (this.isRunning()) return;
    this.startPromise = this.startConnection();
    try {
      await this.startPromise;
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error("Codex App Server could not start.");
      this.close(error);
      throw error;
    } finally {
      this.startPromise = null;
    }
  }

  async request(method: string, params: unknown, timeoutMs = REQUEST_TIMEOUT_MS) {
    if (this.historyOnly && !["thread/read", "thread/turns/list", "thread/items/list"].includes(method)) {
      throw new Error("History connection permits read methods only.");
    }
    await this.start();
    const stdin = this.child?.stdin;
    if (!stdin?.writable) throw new Error("Codex App Server is unavailable.");
    if (method==='turn/start') this.emptyHandoffs.delete(String((params as {threadId?:string})?.threadId));
    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex App Server request timed out: ${method}`));
      }, Math.max(1_000, timeoutMs));
      this.pending.set(id, { resolve, reject, timer });
      stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  notify(method: string, params: unknown = {}) {
    const stdin = this.child?.stdin;
    if (!stdin?.writable) throw new Error("Codex App Server is unavailable.");
    stdin.write(`${JSON.stringify({ method, params })}\n`);
  }

  markThreadLoaded(threadId: string, model?: string) {
    if (threadId) this.loadedThreads.add(threadId);
    if (model) this.loadedModels.set(threadId, model);
  }
  rememberEmptyHandoff(thread:Record<string,unknown>,model:string,cwd:string) {
    const stamp=this.rolloutStamp(thread.path);
    if (typeof thread.id==='string' && Array.isArray(thread.turns) && thread.turns.length===0 &&
        stamp && typeof thread.path==='string' && verifyNativeThreadIdentity(thread,thread.id,cwd))
      this.emptyHandoffs.set(thread.id,{model,cwd,file:thread.path,stamp});
  }
  private rolloutStamp(file:unknown) {
    if(typeof file!=='string' || path.resolve(file)!==file || !file.startsWith(path.resolve(effectiveCodexHome(),'sessions')+path.sep))return null;
    try {const stat=lstatSync(file,{bigint:true});return stat.isFile()?[stat.dev,stat.ino,stat.size,stat.ctimeNs].join(':'):null;}
    catch(error){return (error as NodeJS.ErrnoException).code==='ENOENT'?'absent':null;}
  }
  ownsEmptyHandoff(thread:Record<string,unknown>,model:string,cwd:string) {
    const saved=this.emptyHandoffs.get(String(thread.id));
    return this.isRunning() && saved?.model===model && saved.cwd===cwd && saved.file===thread.path && this.rolloutStamp(thread.path)===saved.stamp &&
      thread.preview==='' && verifyNativeThreadIdentity(thread,String(thread.id),cwd);
  }

  async ensureThreadLoaded(threadId: string, expectedWorkspace?:string) {
    if (!expectedWorkspace && this.loadedThreads.has(threadId)) return this.loadedModels.get(threadId) || null;
    const response = await this.request("thread/resume", { threadId }) as { model?: unknown; thread?:Record<string,unknown> } | null;
    if (expectedWorkspace && (!response?.thread || !verifyNativeThreadIdentity(response.thread,threadId,expectedWorkspace) || typeof response.model !== 'string'))
      throw new Error("Unverified Codex workspace resume.");
    if (typeof response?.model === "string") this.loadedModels.set(threadId, response.model);
    this.loadedThreads.add(threadId);
    return this.loadedModels.get(threadId) || null;
  }

  close(reason = new Error("Codex App Server connection closed.")) {
    try { if (!this.historyOnly) expireNativeRequests(this.generation); } catch { /* Pending requests remain unconfirmed; live callbacks have expired. */ }
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(reason);
    }
    this.pending.clear();
    this.loadedThreads.clear();
    this.loadedModels.clear();
    this.emptyHandoffs.clear();
    this.child?.stdin.end();
    this.child?.kill("SIGTERM");
    this.child = null;
  }

  async dispose(reason = new Error("Codex App Server connection disposed.")) {
    if (this.disposing) return;
    this.disposing = true;
    const child = this.child;
    this.close(reason);
    if (!child || child.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (child.exitCode === null) child.kill("SIGKILL");
        resolve();
      }, 5_000);
      timer.unref?.();
      child.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private async startConnection() {
    this.generation = randomUUID();
    const child = spawn(this.binary, ["app-server", "--listen", "stdio://"], {
      cwd: this.cwd,
      env: childEnvironment(this.codexHome),
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    if (this.historyOnly) {
      let chunks: Buffer[] = [], bytes = 0;
      child.stdout.on("data", (chunk: Buffer) => {
        let start = 0;
        for (let end = chunk.indexOf(10); ; end = chunk.indexOf(10, start)) {
          const part = chunk.subarray(start, end < 0 ? chunk.length : end);
          bytes += part.length;
          if (bytes > 64 * 1024 * 1024) {
            chunks = []; bytes = 0;
            this.close(Object.assign(new Error("History exceeds the compatible reader limit. Update this Codex runtime."), { code: "history_response_too_large" }));
            return;
          }
          chunks.push(part);
          if (end < 0) break;
          this.handleLine(Buffer.concat(chunks, bytes).toString("utf8"));
          chunks = []; bytes = 0; start = end + 1;
        }
      });
    } else readline.createInterface({ input: child.stdout }).on("line", (line) => this.handleLine(line));
    child.stderr.on("data", () => undefined);
    child.once("close", (exitCode, signal) => {
      void this.exitHandler?.(this.providerId, exitCode, signal);
      if (this.child === child) this.close(new Error("Codex App Server exited."));
    });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Codex App Server startup timed out.")), 10_000);
      child.once("spawn", () => {
        clearTimeout(timer);
        resolve();
      });
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    const initialized = await this.requestWithoutStart(
      "initialize",
      {
        clientInfo: { name: "pritha_control_center", title: "Pritha Control Center", version: "0.1.0" },
        capabilities: {
          experimentalApi: this.historyOnly || Boolean(this.toolHandler),
          requestAttestation: false,
          optOutNotificationMethods: ["item/reasoning/textDelta", "item/reasoning/summaryTextDelta"],
        },
      },
      15_000,
    );
    this.runtimeVersion = typeof (initialized as { userAgent?: unknown })?.userAgent === "string" ? (initialized as { userAgent: string }).userAgent.slice(0, 200) : null;
    this.notify("initialized", {});
  }

  private requestWithoutStart(method: string, params: unknown, timeoutMs: number) {
    const stdin = this.child?.stdin;
    if (!stdin?.writable) return Promise.reject(new Error("Codex App Server is unavailable."));
    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex App Server request timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  private handleLine(line: string) {
    const trimmed = line.trim();
    if (!trimmed) return;
    let message: RpcMessage;
    try {
      message = JSON.parse(trimmed) as RpcMessage;
    } catch {
      return;
    }

    if (message.id !== undefined && !message.method) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(Object.assign(new Error(message.error.message || "Codex App Server rejected the request."), { rpcCode: message.error.code }));
      else pending.resolve(message.result);
      return;
    }

    if (message.id !== undefined && message.method) {
      const generation=this.generation;
      if (!this.historyOnly && message.method === 'item/tool/call' && this.toolHandler) {
        const respond=(result:unknown)=>{
          if(this.generation===generation && this.child?.stdin.writable)this.child.stdin.write(`${JSON.stringify({id:message.id,result})}\n`);
        };
        void this.toolHandler(this.providerId,message,this.notificationOrigin()).then(respond,()=>respond({success:false,contentItems:[{type:'inputText',text:'The bound factory tool could not complete this step.'}]}));
        return;
      }
      try {
      if (!this.historyOnly && captureNativeRequest(message,this.stateIdentityHash,generation,result=>{
        if (this.generation!==generation || !this.child?.stdin.writable) throw new Error("native_request_connection_expired");
        return new Promise<void>((resolve,reject)=>this.child!.stdin!.write(`${JSON.stringify({id:message.id,result})}\n`,error=>error?reject(error):resolve()));
      })) return;
      } catch {
        this.child?.stdin?.write(`${JSON.stringify({id:message.id,error:{code:-32603,message:"Request coordination is unavailable."}})}\n`);
        return;
      }
      void this.notificationHandler(this.providerId, message, this.notificationOrigin());
      this.child?.stdin.write(`${JSON.stringify({ id: message.id, error: { code: -32601, message: "Unsupported in Codex Chat core v1" } })}\n`);
      return;
    }

    if (message.method==='turn/started' || message.method==='turn/completed' || message.method==='thread/closed')
      this.emptyHandoffs.delete(String(message.params?.threadId));
    if (message.method) void this.notificationHandler(this.providerId, message, this.notificationOrigin());
  }
}

export class CodexRuntimeManager {
  private modelViews = new Map<string, { at: number; rows: Record<string, unknown>[] }>();
  private probes = new Map<RuntimeProviderId, ProviderProbe>();
  private probePromises = new Map<RuntimeProviderId, Promise<ProviderProbe>>();
  private connections = new Map<RuntimeProviderId, AppServerConnection>();
  private historyConnections = new Map<RuntimeProviderId, AppServerConnection>();

  constructor(
    private readonly store: CodexChatPrivateStore,
    private readonly onNotification: NotificationHandler,
    private readonly root = resolvePrithaRoot(),
    private readonly onTool?: RuntimeToolHandler,
  ) {}

  async desktopAccount(providerId: RuntimeProviderId) {
    try { return await readDesktopCodexAccount(await this.connection(providerId)); }
    catch { return "unknown" as const; }
  }

  async status(boundProvider?: RuntimeProviderId): Promise<RuntimeStatus> {
    const settings = getPrithaRuntimeSettings();
    const preferredProvider = this.preferredProvider();
    const providers = await Promise.all([this.probe("desktop_bundled"), this.probe("standalone_cli")]);
    const ordered = preferredProvider === "standalone_cli" ? [...providers].reverse() : providers;
    const effective = ordered.find((row) => row.view.availability === "ready" && (!boundProvider || row.providerId === boundProvider))?.view || null;
    const account = effective && process.env.PRITHA_DESKTOP === "1" ? await this.desktopAccount(effective.providerId) : undefined;
    const accountWarning = account && account !== "connected" ? desktopAccountMessage[account] : null;
    const modalities = effective ? await this.modelInputModalities(effective.providerId, settings.codexModel) : null;
    const turnSettings = codexAppTurnSettings({
      model: settings.codexModel,
      effort: settings.codexReasoningEffort,
      serviceTier: settings.codexServiceTier,
    });
    return {
      preferredProvider,
      effectiveProvider: effective?.providerId || null,
      effectiveProtocol: effective?.protocol || null,
      availability: accountWarning ? "degraded" : effective ? "ready" : providers.some((row) => row.view.availability === "degraded") ? "degraded" : "unavailable",
      ...(account ? { desktopCodexAccount: account } : {}),
      fallbackEnabled: true,
      providers: providers.map((row) => accountWarning && row.providerId === effective?.providerId
        ? { ...row.view, availability: "degraded", warning: accountWarning } : row.view),
      models: settings.codexModel
        ? [{
            id: settings.codexModel,
            label: settings.codexModel,
            effortIds: [settings.codexReasoningEffort],
            serviceTierIds: [turnSettings.serviceTier],
            defaultEffortId: settings.codexReasoningEffort,
            inputModalities: modalities,
          }]
        : [],
      selected: {
        modelId: turnSettings.model || null,
        effortId: turnSettings.effort || null,
        serviceTierId: turnSettings.serviceTier || null,
        sandboxMode: sandboxModeForView(settings.codexSandbox),
        approvalMode: "never",
      },
      probedAt: new Date().toISOString(),
    };
  }

  preferredProvider(): "auto" | RuntimeProviderId {
    const explicit = asText(process.env.PRITHA_CODEX_CHAT_RUNTIME, 40).toLowerCase();
    if (explicit === "auto") return "auto";
    if (explicit === "desktop_bundled" || explicit === "standalone_cli") return explicit;
    return getPrithaRuntimeSettings().deepTaskPrimaryTransport === "codex-cli" ? "standalone_cli" : "desktop_bundled";
  }

  async effectiveProvider() {
    const preferred = this.preferredProvider();
    const order: RuntimeProviderId[] = preferred === "standalone_cli"
      ? ["standalone_cli", "desktop_bundled"]
      : ["desktop_bundled", "standalone_cli"];
    for (const providerId of order) {
      const probe = await this.probe(providerId);
      if (probe.view.availability === "ready") return probe;
    }
    return null;
  }

  async provider(providerId: RuntimeProviderId) {
    return this.probe(providerId);
  }

  liveRuntimeOrigin(providerId: RuntimeProviderId) {
    return this.connections.get(providerId)?.notificationOrigin() || null;
  }

  private async modelRows(providerId:RuntimeProviderId) {
    try {
      const probe = await this.probe(providerId);
      const key = `${providerId}:${probe.view.stateIdentityHash}:${probe.view.version}`;
      let cached = this.modelViews.get(key);
      if (!cached || Date.now() - cached.at > PROBE_TTL_MS) {
        const connection = await this.connection(providerId);
        const rows: Record<string, unknown>[] = [];
        let cursor: string | null = null;
        for (let page = 0; page < 10; page++) {
          const result = await connection.request("model/list", { includeHidden: true, ...(cursor ? { cursor } : {}) }, 5000) as { data?: Record<string, unknown>[]; nextCursor?: string | null };
          if (!Array.isArray(result.data)) return null;
          rows.push(...result.data);
          cursor = result.nextCursor || null;
          if (!cursor) break;
        }
        cached = { at: Date.now(), rows }; this.modelViews.set(key, cached);
      }
      return cached.rows;
    } catch { return null; }
  }

  private modalities(row?:Record<string,unknown>) {
    return Array.isArray(row?.inputModalities)?row.inputModalities.filter((v):v is string=>typeof v==='string').map(v=>v.toLowerCase()):null;
  }
  async modelInputModalities(providerId:RuntimeProviderId,modelId:string|undefined) {
    if(!modelId)return null;
    return this.modalities((await this.modelRows(providerId))?.find(row=>row.id===modelId || row.model===modelId));
  }
  async modelOptions(providerId:RuntimeProviderId):Promise<RuntimeStatus['models']> {
    const data=await this.modelRows(providerId);
    if(!data)return [];
    const positive=(n:unknown)=>typeof n==='number' && Number.isSafeInteger(n) && n>0?n:undefined;
    return normalizeCodexModelList({data}).map(model=>{
      const row=data.find(value=>value.id===model.id || value.model===model.id);
      return {id:model.id,label:model.label,inputModalities:this.modalities(row),effortIds:model.supportedReasoningEfforts.map(e=>e.id),
        defaultEffortId:model.defaultReasoningEffort,serviceTierIds:['default',...(model.serviceTiers.some(t=>t.id==='fast' || t.id==='priority')?['priority']:[])],
        contextTokens:positive(row?.contextWindow ?? row?.contextWindowTokens),outputTokens:positive(row?.maxOutputTokens)};
    });
  }

  async canRecoverIdentity(providerId: RuntimeProviderId, identity: string | null) {
    const probe = await this.probe(providerId);
    const versions = new Set<string>(probe.view.version ? [probe.view.version] : []);
    if (existsSync(this.store.capabilitiesRoot)) {
      for (const entry of readdirSync(this.store.capabilitiesRoot, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^[a-f0-9]{20}$/.test(entry.name)) continue;
        try {
          const saved = JSON.parse(readFileSync(path.join(this.store.capabilitiesRoot, entry.name, "capabilities.json"), "utf8"));
          if (typeof saved.version === "string" && saved.version.length <= 120) versions.add(saved.version);
        } catch { /* damaged caches cannot authorize recovery */ }
      }
    }
    return legacyIdentityMatches(identity, providerId, [...versions], effectiveCodexHome());
  }

  async connection(providerId: RuntimeProviderId) {
    const probe = await this.probe(providerId);
    if (probe.view.availability !== "ready") throw new Error("Selected Codex runtime is unavailable.");
    let existing = this.connections.get(providerId);
    if (existing && (existing.codexHome !== effectiveCodexHome() || existing.binary !== probe.binary)) {
      this.discardConnection(providerId, existing, new Error("Runtime environment changed."));
      existing = undefined;
    }
    if (existing) {
      existing.setNotificationHandler(this.onNotification);
      existing.setToolHandler(this.onTool);
      try {
        await existing.start();
        return existing;
      } catch (error) {
        this.discardConnection(providerId, existing, error);
        throw error;
      }
    }
    const connection = new AppServerConnection(
      providerId,
      probe.binary,
      this.root,
      this.onNotification,
      (exitedProvider, exitCode, signal) => this.store.recordRuntimeEvent("app-server-exit", {
        providerId: exitedProvider,
        exitCode,
        signal,
      }),
      false,
      this.onTool,
    );
    this.connections.set(providerId, connection);
    try {
      await connection.start();
      return connection;
    } catch (error) {
      this.discardConnection(providerId, connection, error);
      throw error;
    }
  }

  async historyRequest(providerId: RuntimeProviderId, method: string, params: unknown, deadline: number) {
    const probe = await this.probe(providerId);
    if (probe.view.availability !== "ready") throw new Error("Selected Codex runtime is unavailable.");
    for (let attempt = 0; attempt < 2; attempt++) {
      if (Date.now() >= deadline) throw new Error("History request timed out.");
      let connection = this.historyConnections.get(providerId);
      if (connection && (connection.binary !== probe.binary || connection.codexHome !== effectiveCodexHome())) {
        connection.close(); this.historyConnections.delete(providerId); connection = undefined;
      }
      if (!connection) {
        connection = new AppServerConnection(providerId, probe.binary, this.root, () => {}, undefined, true);
        this.historyConnections.set(providerId, connection);
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          connection.request(method, params, Math.min(12_000, Math.max(1, deadline - Date.now()))),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("History request timed out.")), Math.max(1, deadline - Date.now())); }),
        ]);
      } catch (error) {
        if (!retryableReadFailure(error) && !/timed out/i.test(String(error))) throw error;
        connection.close(); this.historyConnections.delete(providerId);
        if (attempt || Date.now() >= deadline) throw error;
      } finally { if (timer) clearTimeout(timer); }
    }
    throw new Error("History request timed out.");
  }

  async readThread(providerId: RuntimeProviderId, threadId: string, includeTurns: boolean) {
    let lastError: Error = new Error("Codex App Server thread read failed.");
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let connection: AppServerConnection | null = null;
      try {
        connection = await this.connection(providerId);
        return await connection.request("thread/read", { threadId, includeTurns });
      } catch (cause) {
        lastError = cause instanceof Error ? cause : lastError;
        if (connection && transportFailure(lastError)) this.discardConnection(providerId, connection, lastError);
        if (!retryableReadFailure(lastError)) break;
      }
    }
    throw lastError;
  }

  threadDefaults() {
    const settings = getPrithaRuntimeSettings();
    const turnSettings = codexAppTurnSettings({
      model: settings.codexModel,
      effort: settings.codexReasoningEffort,
      serviceTier: settings.codexServiceTier,
    });
    return {
      cwd: this.root,
      model: turnSettings.model || undefined,
      approvalPolicy: "never",
      sandbox: sandboxModeForAppServer(settings.codexSandbox),
      personality: "pragmatic",
      serviceTier: turnSettings.serviceTier,
      serviceName: "pritha_control_center",
    };
  }

  turnDefaults() {
    const settings = getPrithaRuntimeSettings();
    const turnSettings = codexAppTurnSettings({
      model: settings.codexModel,
      effort: settings.codexReasoningEffort,
      serviceTier: settings.codexServiceTier,
    });
    return {
      cwd: this.root,
      model: turnSettings.model || undefined,
      effort: turnSettings.effort,
      serviceTier: turnSettings.serviceTier,
      approvalPolicy: "never",
      summary: "none",
      personality: "pragmatic",
    };
  }

  async dispose() {
    for (const connection of this.historyConnections.values()) await connection.dispose();
    this.historyConnections.clear();
    const connections = [...this.connections.values()];
    this.connections.clear();
    await Promise.allSettled(connections.map((connection) => connection.dispose()));
  }

  private discardConnection(providerId: RuntimeProviderId, connection: AppServerConnection, reason: unknown) {
    if (this.connections.get(providerId) !== connection) return;
    this.connections.delete(providerId);
    connection.close(reason instanceof Error ? reason : new Error("Codex App Server connection was reset."));
  }

  private async probe(providerId: RuntimeProviderId) {
    const cached = this.probes.get(providerId);
    if (cached) {
      const ttl = cached.binary && !cached.view.version ? VERSION_FAILURE_TTL_MS : PROBE_TTL_MS;
      if (Date.now() - cached.probedAt < ttl) return cached;
    }
    const inFlight = this.probePromises.get(providerId);
    if (inFlight) return inFlight;
    const promise = this.runProbe(providerId).finally(() => this.probePromises.delete(providerId));
    this.probePromises.set(providerId, promise);
    return promise;
  }

  private async runProbe(providerId: RuntimeProviderId) {
    const binary = resolveProviderBinary(providerId);
    const label = providerId === "desktop_bundled" ? "Codex Desktop runtime" : "Codex CLI runtime";
    const locationLabel = providerId === "desktop_bundled" ? "Desktop bundled" : "Standalone CLI";
    if (!binary) {
      const missing: ProviderProbe = {
        providerId,
        binary: "",
        probedAt: Date.now(),
        view: {
          providerId,
          label,
          availability: "unavailable",
          version: null,
          protocol: null,
          locationLabel,
          stateIdentityHash: null,
          capabilities: emptyCapabilities(),
          warning: `${locationLabel} Codex binary was not found.`,
        },
      };
      this.probes.set(providerId, missing);
      return missing;
    }

    const { version, warning: versionWarning } = await readCodexVersion(binary, this.root);
    let capabilities = emptyCapabilities();
    let warning = versionWarning;
    if (version) {
      const key = createHash("sha256").update(`factory-v1:${providerId}:${version}:${binary}`).digest("hex").slice(0, 20);
      const schemaRoot = path.join(this.store.capabilitiesRoot, key, "schemas");
      const markerPath = path.join(this.store.capabilitiesRoot, key, "capabilities.json");
      try {
        mkdirSync(schemaRoot, { recursive: true, mode: 0o700 });
        if (!existsSync(markerPath)) {
          await runCommand(binary, ["app-server", "generate-json-schema", "--experimental", "--out", schemaRoot], {
            cwd: this.root,
            env: childEnvironment(),
            encoding: "utf8",
            timeout: 30_000,
          }).catch(()=>runCommand(binary,["app-server","generate-json-schema","--out",schemaRoot],{cwd:this.root,env:childEnvironment(),encoding:'utf8',timeout:30_000}));
          const probedCapabilities = capabilitiesFromSchema(fileNamesRecursively(schemaRoot));
          writeFileSync(markerPath, `${JSON.stringify({ version, capabilities: probedCapabilities }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
        }
        const saved = JSON.parse(readFileSync(markerPath, "utf8")) as { capabilities?: RuntimeCapabilityMap };
        capabilities = saved.capabilities || capabilitiesFromSchema(fileNamesRecursively(schemaRoot));
        // Older cache markers predate Goal controls; derive this capability from
        // the installed runtime's existing schema instead of a missing field.
        capabilities.goalControl = capabilitiesFromSchema(fileNamesRecursively(schemaRoot)).goalControl;
        capabilities.fileMetadata = has(fileNamesRecursively(schemaRoot), "FsGetMetadataParams");
        try {
          const schema=JSON.parse(readFileSync(path.join(schemaRoot,'v2','ThreadStartParams.json'),'utf8'));
          capabilities.factoryTools=Boolean(schema.properties?.dynamicTools) && has(fileNamesRecursively(schemaRoot),'DynamicToolCallParams');
        } catch {capabilities.factoryTools=false;}
        try {
          const schema = JSON.parse(readFileSync(path.join(schemaRoot, "v2", "TurnStartParams.json"), "utf8"));
          capabilities.turnWithoutEnvironment = Boolean(schema.properties?.environments?.items);
          capabilities.imageInput = schema.definitions?.UserInput?.oneOf?.some((variant: { properties?: { type?: { enum?: string[] } } }) => variant.properties?.type?.enum?.includes("localImage")) === true;
        } catch { capabilities.imageInput = false; }
        if (!capabilities.fullChat) warning = "This Codex runtime does not expose the required stable chat core.";
      } catch {
        warning = "The installed Codex runtime schema could not be verified.";
      }
    }

    const stateIdentityHash = version ? storageIdentity(effectiveCodexHome()) : null;
    const ready = Boolean(version && capabilities.fullChat);
    const probe: ProviderProbe = {
      providerId,
      binary,
      probedAt: Date.now(),
      view: {
        providerId,
        label,
        availability: ready ? "ready" : version ? "degraded" : "unavailable",
        version,
        protocol: ready ? "app_server" : null,
        locationLabel,
        stateIdentityHash,
        capabilities,
        warning,
      },
    };
    this.probes.set(providerId, probe);
    return probe;
  }
}
