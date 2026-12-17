"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { CodexConnection } from "./CodexConnection";
import styles from "./direct.module.css";

const connections = {
  claude: { label: "Claude · Anthropic API", name: "Claude", keys: "https://platform.claude.com/settings/keys" },
  openrouter: { label: "OpenRouter · API", name: "OpenRouter", keys: "https://openrouter.ai/settings/keys" },
  neuraldeep: { label: "NeuralDeep · API", name: "NeuralDeep", keys: "https://neuraldeep.ru" },
} as const;
type ApiProvider = keyof typeof connections;
type Connection = ApiProvider | "codex" | "";
type Message = { role: "user" | "assistant"; content: string };
type Model = { id: string; label: string };
const savedConnection = "pritha-desktop-connection-v1";
const previousChat = "pritha-desktop-direct-chat-v1";

function isConnection(value: unknown): value is Exclude<Connection, ""> {
  return typeof value === "string" && (value === "codex" || Object.hasOwn(connections, value));
}

export function DirectChat() {
  const [connection, setConnection] = useState<Connection>("");
  useEffect(() => {
    const requested = new URLSearchParams(location.search).get("connect");
    if (isConnection(requested)) { setConnection(requested); return; }
    try {
      const saved = localStorage.getItem(savedConnection);
      if (isConnection(saved)) setConnection(saved);
      else if (localStorage.getItem(previousChat)) setConnection("openrouter");
    } catch { /* Connection selection is still available with storage disabled. */ }
  }, []);
  return <section className={styles.chat}>
    <h1>Connect &amp; chat</h1>
    <p>Choose how Pritha should reach your model.</p>
    <label className={styles.field}>Connection
      <select value={connection} onChange={event => {
        const value = event.currentTarget.value;
        if (!isConnection(value)) return;
        setConnection(value);
        try { localStorage.setItem(savedConnection, value); } catch { /* Applies for this visit. */ }
      }}>
        <option value="" disabled>Choose a connection</option>
        <optgroup label="Installed application"><option value="codex">Codex · App Server</option></optgroup>
        <optgroup label="Text chat with an API key">{Object.entries(connections).map(([id, info]) =>
          <option value={id} key={id}>{info.label}</option>)}</optgroup>
      </select>
    </label>
    {connection === "codex" ? <CodexConnection /> : connection ? <ApiChat key={connection} provider={connection} /> : null}
    <Link className={styles.offline} href="/knowledge">Browse Knowledge offline</Link>
  </section>;
}

function ApiChat({ provider }: { provider: ApiProvider }) {
  const info = connections[provider];
  const storage = provider === "openrouter" ? previousChat : previousChat + "-" + provider;
  const [messages, setMessages] = useState<Message[]>([]);
  const [model, setModel] = useState("");
  const [models, setModels] = useState<Model[]>([]);
  const [key, setKey] = useState("");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<"models" | "message" | null>(null);
  const [notice, setNotice] = useState("");
  const active = useRef<AbortController | null>(null);

  useEffect(() => {
    try {
      const row = JSON.parse(localStorage.getItem(storage) || "null");
      if (typeof row?.model === "string" && Array.isArray(row.messages) &&
          row.messages.every((m: Message) => ["user", "assistant"].includes(m?.role) && typeof m.content === "string")) {
        setModel(row.model); setMessages(row.messages);
      }
    } catch { /* Saved history is optional. */ }
    return () => active.current?.abort();
  }, [storage]);

  async function submit(action: "models" | "message") {
    if (active.current || !key.trim() || (action === "message" && (!draft.trim() || !model.trim()))) return;
    const controller = new AbortController();
    active.current = controller; setBusy(action); setNotice("");
    const next: Message[] = [...messages, { role: "user", content: draft.trim() }];
    try {
      const response = await fetch(action === "models" ? "/api/desktop/direct-chat/models" : "/api/desktop/direct-chat", {
        method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ provider, key: key.trim(), ...(action === "message" ? { model: model.trim(), messages: next } : {}) }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "The provider could not complete the request.");
      if (action === "models") {
        const rows: Model[] = result.models;
        if (!Array.isArray(rows) || !rows.length) throw new Error("No text models are available for this key.");
        setModels(rows);
        if (!messages.length && !rows.some(row => row.id === model)) setModel(rows[0].id);
      } else {
        if (typeof result.text !== "string" || !result.text.trim()) throw new Error("The provider returned no text.");
        next.push({ role: "assistant", content: result.text });
        setMessages(next); setDraft("");
        try { localStorage.setItem(storage, JSON.stringify({ model: model.trim(), messages: next })); }
        catch { setNotice("This conversation could not be saved on this device."); }
      }
    } catch (error) {
      if (!controller.signal.aborted) setNotice(error instanceof Error ? error.message : "The request failed.");
    } finally { active.current = null; setBusy(null); }
  }

  return <form className={styles.form} onSubmit={event => { event.preventDefault(); void submit("message"); }}>
    <p>Messages go to {info.name} using your API account. Your key stays in this form for this visit.</p>
    <label>{info.name} API key
      <input type="password" autoComplete="off" spellCheck={false} required maxLength={8192} value={key} disabled={!!busy}
        onChange={event => { setKey(event.currentTarget.value); setModels([]); setNotice(""); }} />
    </label>
    <div className={styles.actions}>
      <button type="button" className="outline-button" disabled={!key.trim() || !!busy} onClick={() => void submit("models")}>{busy === "models" ? "Loading models…" : "Find models"}</button>
      <a href={info.keys} target="_blank" rel="noreferrer">Get an API key</a>
    </div>
    <label>{info.name} model ID
      {models.length && !messages.length ? <select required disabled={!!busy} value={model} onChange={e => setModel(e.target.value)}>
        {models.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
      </select> : <input required disabled={!!busy || messages.length > 0} maxLength={192} placeholder="Find models or enter an exact model ID"
        value={model} onChange={e => setModel(e.target.value)} />}
    </label>
    <div role="log" aria-label="Conversation">{messages.map((m, i) => <article key={i}>
      <strong>{m.role === "user" ? "You" : model}</strong><p>{m.content}</p>
    </article>)}</div>
    <label>Message<textarea required maxLength={32000} rows={3} value={draft} placeholder="Write your first message"
      onChange={e => setDraft(e.target.value)} disabled={!!busy} /></label>
    <div className={styles.actions}>
      <button className="primary-action-button" disabled={!!busy || !draft.trim() || !key.trim() || !model.trim()} type="submit">{busy === "message" ? "Sending…" : "Send"}</button>
      {busy && <button className="outline-button" type="button" onClick={() => active.current?.abort()}>Stop</button>}
      {messages.length > 0 && !busy && <button className="outline-button" type="button" onClick={() => {
        try { localStorage.removeItem(storage); } catch { setNotice("Could not clear the saved conversation."); return; }
        setMessages([]); setNotice(""); setDraft("");
      }}>Clear conversation</button>}
    </div>
    {notice && <p role="alert">{notice}</p>}
  </form>;
}
