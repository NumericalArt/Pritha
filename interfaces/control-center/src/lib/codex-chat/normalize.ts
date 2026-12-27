import { createHash } from "node:crypto";
import path from "node:path";
import type { ChatBinding } from "./private-store";
import type {
  ChatItemView,
  AttachmentMessage,
  MessageView,
  RuntimeProviderView,
  ThreadStatus,
  ThreadSummary,
  TurnStatus,
  TurnView,
} from "./types";

export type ActiveAttemptSnapshot = {
  attachmentMessage?: AttachmentMessage;
  turnId: string;
  nativeTurnId: string;
  userText: string;
  startedAt: string;
  assistantText: string;
  clientMessageId?: string;
};

export function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function stableId(prefix: "turn" | "item", chatId: string, nativeId: string) {
  const digest = createHash("sha256").update(`${prefix}:${chatId}:${nativeId}`).digest("hex").slice(0, 24);
  return `${prefix}_${digest}`;
}

export function turnIdFor(chatId: string, nativeTurnId: string) {
  return stableId("turn", chatId, nativeTurnId);
}

export function itemIdFor(chatId: string, nativeItemId: string) {
  return stableId("item", chatId, nativeItemId);
}

function isoTimestamp(value: unknown, fallback: string) {
  if (typeof value === "number" && Number.isFinite(value)) {
    const millis = value > 10_000_000_000 ? value : value * 1_000;
    return new Date(millis).toISOString();
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return fallback;
}

function boundedText(value: unknown, max: number) {
  return String(value || "").slice(0, max);
}

function safePathLabel(value: unknown, root: string) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  const absolute = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(root, raw);
  const relative = path.relative(root, absolute);
  if (relative && !relative.startsWith("..") && !path.isAbsolute(relative)) return relative;
  if (!relative) return ".";
  return path.basename(absolute);
}

function activeFlags(status: ThreadStatus) {
  return status === "active" ? (["streaming"] as ThreadSummary["activeFlags"]) : [];
}

export function threadStatusFromNative(value: unknown, archived = false): ThreadStatus {
  if (archived) return "archived";
  const status = asObject(value);
  const type = String(status?.type || value || "");
  if (type === "active") return "active";
  if (type === "idle") return "idle";
  if (type === "systemError") return "system_error";
  return "not_loaded";
}

export function summarizeThread(binding: ChatBinding, provider: RuntimeProviderView | null, nativeThread?: unknown): ThreadSummary {
  const native = asObject(nativeThread);
  const status = native ? threadStatusFromNative(native.status) : binding.lastStatus;
  const providerReady = provider?.availability === "ready";
  const identityMatches = Boolean(binding.stateIdentityHash && provider?.stateIdentityHash === binding.stateIdentityHash);
  const active = status === "active";
  const compatibility = !providerReady
    ? "probe_required"
    : !binding.stateIdentityHash
      ? "probe_required"
      : identityMatches
        ? "bound"
        : "mismatch";
  return {
    chatId: binding.chatId,
    ...(binding.subject?{subject:binding.subject}:{}),
    title: binding.title,
    preview: binding.preview || boundedText(native?.preview, 500),
    group: binding.group,
    origin: binding.origin,
    status,
    activeFlags: activeFlags(status),
    pinned: binding.pinned,
    archived: binding.archived,
    historyKind: "native",
    createdAt: isoTimestamp(native?.createdAt, binding.createdAt),
    updatedAt: isoTimestamp(native?.updatedAt, binding.updatedAt),
    runtime: {
      providerId: binding.providerId,
      connectorId: "codex",
      ...(binding.modelId ? { modelId: binding.modelId } : {}),
      version: provider?.version || null,
      protocol: "app_server",
      stateIdentityHash: provider?.stateIdentityHash || null,
      compatibility,
    },
    taskLinks: binding.taskLinks,
    continuationState: active
      ? "blocked_active_turn"
      : compatibility === "mismatch"
        ? "blocked_runtime_mismatch"
        : compatibility !== "bound"
          ? "blocked_history_unavailable"
          : binding.continuationEnabled
            ? "continuation_enabled"
            : "read_only",
  };
}

function itemStatus(value: unknown): ChatItemView["status"] {
  const raw = String(value || "");
  if (raw === "inProgress") return "in_progress";
  if (raw === "failed") return "failed";
  if (raw === "declined") return "declined";
  return "completed";
}

function userInput(item: Record<string, unknown> | undefined, digests?:Record<string,string>) {
  const content = Array.isArray(item?.content) ? item.content : [];
  const text = content
    .map((entry) => asObject(entry))
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && entry.type === "text"))
    .map((entry) => String(entry.text || ""))
    .filter(Boolean)
    .join("\n\n");
  const start = digests ? text.lastIndexOf('Pritha Task Chat handoff v1\n') : -1;
  if (digests && start >= 0) {
    const hash = createHash('sha256').update(text.slice(start)).digest('hex');
    // A native reader may coalesce text blocks or omit clientId. Only a digest
    // reserved for this exact session can identify the host-authored suffix.
    const client = item?.clientId ? (digests[String(item.clientId)] === hash ? String(item.clientId) : null)
      : Object.entries(digests).find(([,value])=>value === hash)?.[0];
    if (client) return {text:text.slice(0,start).replace(/\n{1,2}$/, ''),client};
  }
  return {text,client:null};
}

function fileOperation(value: unknown): "add" | "modify" | "delete" | "rename" | "unknown" {
  const structured = asObject(value);
  if (structured?.type === "update" && (typeof structured.move_path === "string" || typeof structured.movePath === "string")) return "rename";
  const kind = String(structured?.type || value || "").toLowerCase();
  if (kind.includes("add") || kind.includes("create")) return "add";
  if (kind.includes("delete") || kind.includes("remove")) return "delete";
  if (kind.includes("rename") || kind.includes("move")) return "rename";
  if (kind.includes("update") || kind.includes("modify")) return "modify";
  return "unknown";
}

function planSteps(text: string) {
  return text
    .split("\n")
    .map((line) => line.replace(/^\s*(?:[-*]|\d+[.)])\s*/, "").trim())
    .filter(Boolean)
    .slice(0, 20)
    .map((label) => ({ label: label.slice(0, 500), status: "completed" as const }));
}

export function normalizeNativeItem(
  chatId: string,
  raw: unknown,
  root: string,
  createdAt: string,
  handoffDigests?:Record<string,string>,
): ChatItemView | null {
  const item = asObject(raw);
  if (!item) return null;
  const nativeId = String(item.id || `${item.type || "unknown"}:${createdAt}`);
  const id = itemIdFor(chatId, nativeId);
  const base = {
    id,
    status: itemStatus(item.status),
    startedAt: createdAt,
    completedAt: item.status === "inProgress" ? null : createdAt,
  };
  const type = String(item.type || "");

  if (type === "hookPrompt") return null;
  if (type === "userMessage") {
    const markdown=userInput(item,handoffDigests).text;
    return markdown ? { ...base, kind:"user_message", message:{id,role:"user",markdown,status:"completed",createdAt} } : null;
  }
  if (type === "agentMessage") {
    const message: MessageView = {
      id,
      role: "assistant",
      ...(item.phase === "commentary" || item.phase === "final_answer" ? { phase: item.phase } : {}),
      markdown: String(item.text || ""),
      status: item.status === "failed" ? "failed" : item.status === "inProgress" ? "streaming" : "completed",
      createdAt,
    };
    return { ...base, kind: "assistant_message", message };
  }
  if (type === "reasoning") {
    const summary = Array.isArray(item.summary) ? item.summary.map(String).join("\n\n") : "";
    return summary ? { ...base, kind: "reasoning_summary", markdown: boundedText(summary, 32_000) } : null;
  }
  if (type === "commandExecution") {
    return {
      ...base,
      kind: "command",
      commandPreview: boundedText(item.command, 4_000),
      cwdLabel: safePathLabel(item.cwd, root),
      outputPreview: item.aggregatedOutput == null ? null : boundedText(item.aggregatedOutput, 16_384),
      exitCode: Number.isFinite(Number(item.exitCode)) ? Number(item.exitCode) : null,
    };
  }
  if (type === "fileChange") {
    const changes = (Array.isArray(item.changes) ? item.changes : [])
      .map((entry) => asObject(entry))
      .filter((entry): entry is Record<string, unknown> => Boolean(entry))
      .slice(0, 100)
      .map((entry) => ({
        path: safePathLabel(entry.path, root) || "unknown",
        operation: fileOperation(entry.kind),
      }));
    const diffPreview = (Array.isArray(item.changes) ? item.changes : [])
      .map((entry) => boundedText(asObject(entry)?.diff, 16_384))
      .filter(Boolean)
      .join("\n")
      .slice(0, 65_536);
    return { ...base, kind: "file_change", changes, diffPreview: diffPreview || null };
  }
  if (type === "mcpToolCall" || type === "dynamicToolCall" || type === "collabAgentToolCall") {
    const toolName = boundedText(item.tool || type, 160);
    return {
      ...base,
      kind: "tool",
      toolName,
      toolOrigin:type==='mcpToolCall'?(item.server==='pritha'?'workspace':item.server?'external':'unverified'):'external',
      displayName: toolName.replace(/[_-]+/g, " "),
      summary: item.status ? `Status: ${String(item.status)}` : null,
    };
  }
  if (type === "webSearch") {
    return { ...base, kind: "web_search", query: boundedText(item.query, 1_000), statusText: "Search completed" };
  }
  if (type === "plan") {
    return { ...base, kind: "plan", steps: planSteps(boundedText(item.text, 32_000)) };
  }
  if (type === "contextCompaction") {
    return { ...base, kind: "notice", tone: "info", text: "Codex compacted the conversation context." };
  }
  return { ...base, kind: "unsupported", label: boundedText(type || "Unsupported activity", 120) };
}

/** Project only known recovery advice. Upstream messages can include private request data. */
export function nativeTurnFailure(value: unknown) {
  const error = value as { message?: unknown; codexErrorInfo?: unknown } | null;
  const info = error?.codexErrorInfo;
  const tag = typeof info === "string" ? info : info && typeof info === "object" ? Object.keys(info)[0] : "";
  const details = info && typeof info === "object" && tag ? (info as Record<string, {httpStatusCode?: number} | null>)[tag] : null;
  const message = typeof error?.message === "string" ? error.message.slice(0, 2048) : "";
  const hint = tag + " " + message;
  if (details?.httpStatusCode === 401 || /unauthorized|authentication|expired.*token|not logged in|sign.in|401/i.test(hint)) {
    return { code: "codex_auth_required", message: "Codex needs a valid sign-in for this Pritha installation. Reconnect Codex and retry." };
  }
  if (/model.*(not found|not supported|not available|not allowed)|model_not_found/i.test(hint)) {
    return { code: "codex_model_unavailable", message: "This account cannot use the selected model. Choose an available model in a new chat." };
  }
  if (details?.httpStatusCode === 429 || /usageLimitExceeded|rate.limit|quota/i.test(hint)) {
    return { code: "codex_usage_limit", message: "Codex reached an account or request limit. Check your usage before retrying." };
  }
  if (/contextWindowExceeded|context.length/i.test(hint)) return { code: "codex_context_full", message: "This conversation exceeds the model context. Start a shorter chat." };
  if (/connectionFailed|streamConnection|streamDisconnected|serverOverloaded|network|timed? out/i.test(hint)) {
    return { code: "codex_connection_failed", message: "The connection to the model was interrupted. Check connectivity and retry." };
  }
  return { code: "codex_turn_failed", message: "Codex ended the turn without an answer. Check the account and selected model before retrying." };
}

function turnStatus(value: unknown): TurnStatus {
  const raw = String(value || "");
  if (raw === "inProgress") return "in_progress";
  if (raw === "interrupted") return "interrupted";
  if (raw === "failed") return "failed";
  return "completed";
}

export function normalizeNativeTurn(
  binding: ChatBinding,
  raw: unknown,
  root: string,
  active?: ActiveAttemptSnapshot | null,
): TurnView | null {
  const turn = asObject(raw);
  const nativeTurnId = String(turn?.id || active?.nativeTurnId || "");
  if (!nativeTurnId) return null;
  const storedReceipt = Object.values(binding.messageReceipts).find((receipt) => receipt.nativeTurnId === nativeTurnId);
  const storedTurnId = storedReceipt?.turnId;
  const turnId = active?.turnId || storedTurnId || turnIdFor(binding.chatId, nativeTurnId);
  const startedAt = isoTimestamp(turn?.startedAt, active?.startedAt || binding.updatedAt || binding.createdAt);
  const completedAt = turn?.completedAt == null ? null : isoTimestamp(turn.completedAt, startedAt);
  const nativeItems = Array.isArray(turn?.items) ? turn.items : [];
  const userItem = nativeItems.map(asObject).find((item) => item?.type === "userMessage") || undefined;
  const nativeClientMessageId = /^[A-Za-z0-9_-]{8,128}$/.test(String(userItem?.clientId || ""))
    ? String(userItem?.clientId)
    : null;
  const original = userInput(userItem,binding.handoffDigests);
  const clientMessageId = active?.clientMessageId || storedReceipt?.clientMessageId || nativeClientMessageId || original.client;
  const attachmentMessage = active?.attachmentMessage || (clientMessageId ? binding.attachmentMessages?.[clientMessageId] : undefined);
  let text = active ? active.userText : original.text;
  if (!active && attachmentMessage?.manifest && text.endsWith(attachmentMessage.manifest)) text = text.slice(0, -attachmentMessage.manifest.length).trimEnd();
  if (!text && !attachmentMessage?.attachments.length) text = "Codex request";
  const items = nativeItems
    .filter((item) => item !== userItem)
    .map((item) => normalizeNativeItem(binding.chatId, item, root, startedAt,binding.handoffDigests))
    .filter((item): item is ChatItemView => Boolean(item));

  if (active?.assistantText && !items.some((item) => item.kind === "assistant_message")) {
    const id = itemIdFor(binding.chatId, `${nativeTurnId}:streaming-assistant`);
    items.push({
      id,
      kind: "assistant_message",
      status: "in_progress",
      startedAt,
      completedAt: null,
      message: { id, role: "assistant", markdown: active.assistantText, status: "streaming", createdAt: startedAt },
    });
  }

  const nativeStatus = turnStatus(turn?.status);
  const status = active && nativeStatus === "in_progress" ? "in_progress" : nativeStatus;
  return {
    turnId,
    clientMessageId,
    status,
    userMessage: {
      id: itemIdFor(binding.chatId, `${nativeTurnId}:user`),
      role: "user",
      markdown: text,
      ...(attachmentMessage ? { attachments: attachmentMessage.attachments } : {}),
      status: "completed",
      createdAt: startedAt,
    },
    items,
    pendingRequestIds: [],
    startedAt,
    completedAt: status === "in_progress" ? null : completedAt || new Date().toISOString(),
    error: status === "failed" ? nativeTurnFailure(turn?.error) : null,
  };
}
