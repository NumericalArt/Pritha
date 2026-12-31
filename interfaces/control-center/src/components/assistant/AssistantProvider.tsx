"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { AssistantConnection, AssistantProvider as Provider, Screen } from "@/lib/assistant-guide";
import type { TextFunction } from "../../../../../scripts/lib/assistant-text-routes.mjs";
import { withoutPastedKeys, type Message } from "@/app/task-chat/direct/ContinueConversation";

const endpoint = "/api/pritha-assistant";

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
function useAssistantState(scope?: TextFunction, active = true) {
  const savedChat = "pritha." + (scope ?? "assistant") + ".conversation.v1";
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
      const response = await fetch(endpoint, { cache: "no-store", signal, headers: scope ? { "x-pritha-function": scope } : undefined });
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!signal?.aborted && refreshVersion.current === version) { acceptConnection(data.connection ?? null); setError(""); }
    } catch { if (!signal?.aborted && refreshVersion.current === version) setError("Could not check the assistant connection. The offline guide is available."); }
  }, [acceptConnection, scope]);
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void refresh(controller.signal);
    const changed = () => { void refresh(controller.signal); };
    if (scope) window.addEventListener("pritha-function-assignment-changed", changed);
    return () => { controller.abort(); window.removeEventListener("pritha-function-assignment-changed", changed); };
  }, [refresh, scope, active]);

  async function submit(action: string, fields: Record<string, unknown>, apply: (data: { connection?: AssistantConnection; text?: string }) => void, fromFunction = scope) {
    if (pending.current || !loaded) return false;
    const controller = new AbortController();
    const id = currentId.current;
    pending.current = controller; setBusy(true); setError("");
    try {
      const response = await fetch(endpoint, { method: "POST", cache: "no-store", signal: controller.signal,
        headers: { "content-type": "application/json", ...(fromFunction ? { "x-pritha-function": fromFunction } : {}) }, body: JSON.stringify({ action, connectionId: id, ...fields }) });
      const data = await response.json();
      if (!response.ok) {
        if (response.status === 409) {
          if (fromFunction && !scope) window.dispatchEvent(new Event("pritha-function-assignment-changed"));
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
      window.dispatchEvent(new Event("pritha-function-assignment-changed"));
    });
  }
  async function ask(screen: Screen, fromFunction = scope) {
    if (!connection || !draft.trim()) return;
    if (withoutPastedKeys(draft) !== draft) { setError("Enter API keys only in the assistant connection form."); return; }
    const next: Message[] = [...messages, { role: "user", content: draft.trim() }];
    await submit("ask", { screen, messages: recentTurns(next) }, data => {
      if (!data.text?.trim()) throw new Error("The provider returned an empty reply.");
      const result: Message[] = [...next, { role: "assistant", content: data.text }];
      setMessages(result); setDraft("");
      try { localStorage.setItem(savedChat, JSON.stringify({ id: connection.id, messages: result })); }
      catch { setError("The reply is available here, but this conversation could not be saved on this device."); }
    }, fromFunction);
  }
  function disconnect() {
    return submit("disconnect", {}, () => {
      clearChat(); acceptConnection(null);
      window.dispatchEvent(new Event("pritha-function-assignment-changed"));
    });
  }
  return { connection, loaded, messages, draft, setDraft, busy, error, refresh, activate, ask, disconnect, clearChat };
}

const AssistantContext = createContext<ReturnType<typeof useAssistantState> | null>(null);
export function AssistantProvider({ children }: { children: ReactNode }) {
  const state = useAssistantState();
  return <AssistantContext.Provider value={state}>{children}</AssistantContext.Provider>;
}
export function useFunctionAssistant(scope: TextFunction, active = true) {
  const shared = useAssistant();
  const scoped = useAssistantState(scope, active);
  const assigned = scoped.connection?.source === "assignment";
  const same = scoped.connection?.id === shared.connection?.id;
  const refreshShared = shared.refresh;
  useEffect(() => {
    if (active && scoped.loaded && !assigned && !same) void refreshShared();
  }, [active, scoped.loaded, assigned, same, refreshShared]);
  // Inherited conversations share their history. Each send still binds its function on the server.
  if (!scoped.loaded || assigned) return scoped;
  if (same) return { ...shared, ask: (screen: Screen) => shared.ask(screen, scope) };
  return { ...scoped, connection: null, loaded: false, error: shared.error || scoped.error, refresh: refreshShared };
}
export function PageAssistantProvider({ children, active }: { children: ReactNode; active: boolean }) {
  const state = useFunctionAssistant("help.page", active);
  return <AssistantContext.Provider value={state}>{children}</AssistantContext.Provider>;
}
export function useAssistant() {
  const ctx = useContext(AssistantContext);
  if (!ctx) throw new Error("The assistant requires the Control Center shell.");
  return ctx;
}
