import { spawnSync } from "node:child_process";
import { checkCodexAppServerAvailable } from "@/lib/realtime/codex-task/codex-app-server-client";
import { resolvePrithaRoot } from "@/lib/realtime/pritha-runtime";
import { resolveCodexAppBinary, resolveCodexCliBinary } from "./codex-binaries";

function runCodexVersion() {
  const result = spawnSync(resolveCodexCliBinary(), ["--version"], {
    cwd: resolvePrithaRoot(),
    encoding: "utf8",
    timeout: 5_000,
  });
  return {
    available: result.status === 0,
    detail: result.status === 0 ? (result.stdout || result.stderr || "").trim() : (result.stderr || result.error?.message || "Codex CLI unavailable").trim(),
  };
}

export async function getCodexAuthStatus() {
  const root = resolvePrithaRoot();
  const cli = runCodexVersion();
  const codexAppBin = resolveCodexAppBinary();
  const appServer = codexAppBin
    ? await checkCodexAppServerAvailable(codexAppBin, root)
    : { available: false, detail: "Codex desktop bundled binary is unavailable." };
  const desktop = process.env.PRITHA_DESKTOP === "1";
  const account = desktop ? await (await import("../codex-chat/gateway")).getCodexChatGateway()
    .runtimeStatus(undefined, { connectorId: "codex" }).then(result => result.desktopCodexAccount).catch(() => undefined) : undefined;
  return {
    codexBin: resolveCodexCliBinary(),
    codexAppBin: codexAppBin || null,
    root,
    cli,
    appServer,
    desktop,
    auth: desktop ? {
      status: account || "unavailable",
      method: account === "connected" ? "Connected" : account === "sign-in" ? "Sign in" : "Unavailable",
      detail: account === "connected" ? "Codex can use this Pritha profile." : "Open the Codex connection to check this profile and sign in through your browser.",
    } : {
      status: "unknown" as const,
      method: "external" as const,
      detail: "Codex authentication is managed by Codex App / CLI. Pritha uses the available Codex session and does not store Codex credentials.",
    },
    commands: {
      chatgptLogin: "codex login",
      deviceLogin: "codex login --device-auth",
      openApp: `codex app ${JSON.stringify(root)}`,
      check: "codex doctor",
    },
  };
}

export function codexLoginPlan(kind: "chatgpt" | "device") {
  const command = kind === "device" ? "codex login --device-auth" : "codex login";
  return {
    ok: true,
    command,
    executionMode: "manual" as const,
    reason: "Run this in a trusted terminal. Pritha does not collect ChatGPT credentials or write Codex auth files from Settings.",
  };
}
