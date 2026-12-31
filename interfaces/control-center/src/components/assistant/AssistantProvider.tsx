"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { AssistantConnection, AssistantProvider as Provider, Screen } from "@/lib/assistant-guide";
import { withoutPastedKeys, type Message } from "@/app/task-chat/direct/ContinueConversation";

const endpoint = "/api/pritha-assistant";
const pageHeaders = { "x-pritha-function": "help.page" };

function restore(storage: string, id?: string): Message[] {
  try {
    const saved = JSON.parse(localStorage.getItem(storage) || "null");
    if (id && saved?.id === id && Array.isArray(saved.messages) && saved.messages.every((m: Message) =>
      m && ["assistant", "user"].includes(m.role) && typeof m.content === "string")) return saved.messages;
  } catch { /* The assistant also works without browser storage. */ }
  return [];
}

function recentTurns(messages: Message[]) {
  // Keep complete exchanges that fit the text transport; the local transcript stays intact.
  let start = messages.length - 1;
  let bytes = new TextEncoder().encode(JSON.stringify(messages[start])).length;
  while (start >= 2 && messages.length - start < 97) {
    const pair = new TextEncoder().encode(JSON.stringify(messages.slice(start - 2, start))).length;
    if (bytes + pair > 192 * 1024) break;
    bytes += pair;
    start -= 2;
  }
  return messages.slice(start);
}

type Activation = { provider: Provider; source: "entered" | "settings"; key: string; freeOnly: boolean };
function useAssistantState(page = false, active = true) {
  const savedChat = page ? "pritha.help.page.conversation.v1" : "pritha.assistant.conversation.v1";
  const [connection, setConnection] = useState<AssistantConnection | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const pending = useRef<AbortController | null>(null);
  const currentId = useRef<string | null>(null);
  const refreshVersion = useRef(0);

  const acceptConnection = useCallback((value: AssistantConnection | null) => {
    const id = value?.id ?? null;
    if (currentId.current !== id) {
      currentId.current = id;
      setMessages(restore(savedChat, value?.id));
      setDraft("");
    }
    setConnection(value);
    setLoaded(true);
  }, [savedChat]);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const version = ++refreshVersion.current;
    try {
      const response = await fetch(endpoint, { cache: "no-store", signal, headers: page ? pageHeaders : undefined });
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!signal?.aborted && refreshVersion.current === version) { acceptConnection(data.connection ?? null); setError(""); }
    } catch { if (!signal?.aborted && refreshVersion.current === version) setError("Could not check the assistant connection. The offline guide is available."); }
  }, [acceptConnection, page]);
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void refresh(controller.signal);
    const changed = () => { void refresh(controller.signal); };
    if (page) window.addEventListener("pritha-function-assignment-changed", changed);
    return () => { controller.abort(); window.removeEventListener("pritha-function-assignment-changed", changed); };
  }, [refresh, page, active]);

  async function submit(action: string, fields: Record<string, unknown>, apply: (data: { connection?: AssistantConnection; text?: string }) => void, fromPage = page) {
    if (pending.current || !loaded) return false;
    const controller = new AbortController();
    const id = currentId.current;
    pending.current = controller; setBusy(true); setError("");
    try {
      const response = await fetch(endpoint, { method: "POST", cache: "no-store", signal: controller.signal,
        headers: { "content-type": "application/json", ...(fromPage ? pageHeaders : {}) }, body: JSON.stringify({ action, connectionId: id, ...fields }) });
      const data = await response.json();
      if (!response.ok) {
        if (response.status === 409) {
          if (fromPage && !page) window.dispatchEvent(new Event("pritha-function-assignment-changed"));
          await refresh(controller.signal);
        }
        throw new Error(typeof data.error === "string" ? data.error : "The assistant request failed.");
      }
      if (controller.signal.aborted || currentId.current !== id) return false;
      apply(data);
      return true;
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "The assistant is unavailable.");
      return false;
    } finally { if (pending.current === controller) { pending.current = null; setBusy(false); } }
  }

  function clearChat() {
    try { localStorage.removeItem(savedChat); } catch { /* Storage is optional. */ }
    setMessages([]); setDraft("");
  }
  function activate(input: Activation) {
    return submit("activate", input, data => {
      if (!data.connection?.id) throw new Error("The new connection could not be confirmed.");
      clearChat(); acceptConnection(data.connection);
    });
  }
  async function ask(screen: Screen, fromPage = page) {
    if (!connection || !draft.trim()) return;
    if (withoutPastedKeys(draft) !== draft) { setError("Enter API keys only in the assistant connection form."); return; }
    const next: Message[] = [...messages, { role: "user", content: draft.trim() }];
    await submit("ask", { screen, messages: recentTurns(next) }, data => {
      if (!data.text?.trim()) throw new Error("The provider returned an empty reply.");
      const result: Message[] = [...next, { role: "assistant", content: data.text }];
      setMessages(result); setDraft("");
      try { localStorage.setItem(savedChat, JSON.stringify({ id: connection.id, messages: result })); }
      catch { setError("The reply is available here, but this conversation could not be saved on this device."); }
    }, fromPage);
  }
  function disconnect() {
    return submit("disconnect", {}, () => { clearChat(); acceptConnection(null); });
  }
  return { connection, loaded, messages, draft, setDraft, busy, error, refresh, activate, ask, disconnect, clearChat };
}

const AssistantContext = createContext<ReturnType<typeof useAssistantState> | null>(null);
export function AssistantProvider({ children }: { children: ReactNode }) {
  const state = useAssistantState();
  return <AssistantContext.Provider value={state}>{children}</AssistantContext.Provider>;
}
export function PageAssistantProvider({ children, active }: { children: ReactNode; active: boolean }) {
  const shared = useAssistant();
  const scoped = useAssistantState(true, active);
  const assigned = scoped.connection?.source === "assignment";
  const same = scoped.connection?.id === shared.connection?.id;
  const refreshShared = shared.refresh;
  useEffect(() => {
    if (scoped.loaded && !assigned && !same) void refreshShared();
  }, [scoped.loaded, assigned, same, refreshShared]);
  // An inherited connection keeps the existing shared conversation. Every page question
  // still checks its effective destination on the server before dispatch.
  const state = scoped.loaded && !assigned && same ? { ...shared, ask: (screen: Screen) => shared.ask(screen, true) } : scoped;
  return <AssistantContext.Provider value={state}>{children}</AssistantContext.Provider>;
}
export function useAssistant() {
  const ctx = useContext(AssistantContext);
  if (!ctx) throw new Error("The assistant requires the Control Center shell.");
  return ctx;
}
