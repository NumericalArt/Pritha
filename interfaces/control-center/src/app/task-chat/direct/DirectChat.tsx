"use client";
import { useEffect, useRef, useState } from "react";
import styles from "./direct.module.css";

type Message = { role: "user" | "assistant"; content: string };
const savedChat = "pritha-desktop-direct-chat-v1";

export function DirectChat() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [model, setModel] = useState("");
  const [key, setKey] = useState("");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => {
    try {
      const row = JSON.parse(localStorage.getItem(savedChat) || "null");
      if (typeof row?.model === "string" && Array.isArray(row.messages) &&
          row.messages.every((m: Message) => ["user", "assistant"].includes(m?.role) && typeof m.content === "string")) {
        setModel(row.model); setMessages(row.messages);
      }
    } catch { /* An empty conversation is usable if storage is unavailable. */ }
    return () => active.current?.abort();
  }, []);
  async function send(event: React.FormEvent) {
    event.preventDefault();
    if (active.current || !draft.trim() || !key || !model.trim()) return;
    const controller = new AbortController();
    active.current = controller; setBusy(true); setError("");
    const next: Message[] = [...messages, { role: "user", content: draft.trim() }];
    try {
      const response = await fetch("/api/desktop/direct-chat", { method: "POST", cache: "no-store",
        headers: { "content-type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ model: model.trim(), key, messages: next }) });
      const result = await response.json();
      if (!response.ok || typeof result.text !== "string") throw new Error(result.error || "The provider returned an invalid response.");
      next.push({ role: "assistant", content: result.text });
      setMessages(next); setDraft("");
      try { localStorage.setItem(savedChat, JSON.stringify({ model: model.trim(), messages: next })); }
      catch { setError("This conversation could not be saved on this device."); }
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "The request failed.");
    } finally { active.current = null; setBusy(false); }
  }
  return <section className={styles.chat}>
    <h1>OpenRouter chat</h1>
    <p>Send this conversation to a model on OpenRouter. Your API key is held for this visit. Your workspace files stay on your device.</p>
    <form onSubmit={send} className={styles.form}>
      <label>OpenRouter model ID<input required maxLength={192} placeholder="provider/model" value={model}
        disabled={busy || messages.length > 0} onChange={event => setModel(event.target.value)} /></label>
      <label>OpenRouter API key<input required type="password" autoComplete="off" spellCheck={false} maxLength={8192}
        value={key} onChange={event => setKey(event.target.value)} /></label>
      <div role="log" aria-label="Conversation">{messages.map((m, i) => <article key={i}>
        <strong>{m.role === "user" ? "You" : model}</strong><p>{m.content}</p>
      </article>)}</div>
      <label>Message<textarea required maxLength={32000} rows={3} value={draft} onChange={event => setDraft(event.target.value)} /></label>
      <div className={styles.actions}><button className="primary-action-button" disabled={busy} type="submit">{busy ? "Sending…" : "Send"}</button>
        {busy && <button className="outline-button" type="button" onClick={() => active.current?.abort()}>Stop</button>}
        {messages.length > 0 && !busy && <button className="outline-button" type="button" onClick={() => {
          try { localStorage.removeItem(savedChat); } catch { setError("Could not clear the saved conversation."); return; }
          setMessages([]); setError(""); setDraft("");
        }}>Clear conversation</button>}</div>
      {error && <p role="alert">{error}</p>}
    </form>
  </section>;
}
