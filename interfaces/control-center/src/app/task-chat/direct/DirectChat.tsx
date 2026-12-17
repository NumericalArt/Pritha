"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { CodexConnection } from "./CodexConnection";
import { ContinueConversation, type Message } from "./ContinueConversation";
import { SetupGuide } from "./SetupGuide";
import styles from "./direct.module.css";

const connections = {
  openai: { label: "OpenAI · API", name: "OpenAI", keys: "https://platform.openai.com/api-keys" },
  claude: { label: "Claude · Anthropic API", name: "Claude", keys: "https://platform.claude.com/settings/keys" },
  openrouter: { label: "OpenRouter · API", name: "OpenRouter", keys: "https://openrouter.ai/settings/keys" },
  neuraldeep: { label: "NeuralDeep · API", name: "NeuralDeep", keys: "https://neuraldeep.ru" },
} as const;
type ApiProvider = keyof typeof connections;
type Connection = ApiProvider | "codex" | "help";
type Model = { id: string; label: string };
const savedConnection = "pritha-desktop-connection-v1";
const previousChat = "pritha-desktop-direct-chat-v1";
const openRouterFreePreference = "pritha-desktop-openrouter-free-only-v1";

function isConnection(value: unknown): value is Connection {
  return typeof value === "string" && (value === "codex" || value === "help" || Object.hasOwn(connections, value));
}

export function DirectChat() {
  const [connection, setConnection] = useState<Connection>("help");
  const [startFree, setStartFree] = useState(false);
  function choose(value: Connection, onlyFree = false) {
    setStartFree(onlyFree);
    setConnection(value);
    try { localStorage.setItem(savedConnection, value); } catch { /* Applies for this visit. */ }
  }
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
    <label className={styles.field}>Connection
      <select value={connection} onChange={event => {
        const value = event.currentTarget.value;
        if (!isConnection(value)) return;
        choose(value);
      }}>
        <option value="help">Setup guide · offline</option>
        <optgroup label="Installed application"><option value="codex">Codex · App Server</option></optgroup>
        <optgroup label="Text chat with an API key">{Object.entries(connections).map(([id, info]) =>
          <option value={id} key={id}>{info.label}</option>)}</optgroup>
      </select>
    </label>
    {connection === "help" ? <SetupGuide connect={provider => choose(provider, provider === "openrouter")} /> :
      connection === "codex" ? <CodexConnection /> : <ApiChat key={connection} provider={connection} startFree={startFree} />}
    {connection !== "help" && <button type="button" className="codex-text-action" onClick={() => choose("help")}>Ask the setup guide</button>}
    <Link className={styles.offline} href="/knowledge">Browse Knowledge offline</Link>
  </section>;
}

function ApiChat({ provider, startFree }: { provider: ApiProvider; startFree: boolean }) {
  const info = connections[provider];
  const storage = provider === "openrouter" ? previousChat : previousChat + "-" + provider;
  const [messages, setMessages] = useState<Message[]>([]);
  const [model, setModel] = useState("");
  const [models, setModels] = useState<Model[]>([]);
  const [freePreference, setFreePreference] = useState<boolean | null>(startFree ? true : null);
  const freeOnly = provider === "openrouter" && (freePreference ?? (messages.length > 0 && model.endsWith(":free")));
  const [key, setKey] = useState("");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<"models" | "message" | null>(null);
  const [notice, setNotice] = useState("");
  const active = useRef<AbortController | null>(null);

  function chooseFreeModels(value: boolean) {
    setFreePreference(value);
    try { localStorage.setItem(openRouterFreePreference, String(value)); } catch { /* Applies for this visit. */ }
  }

  useEffect(() => {
    if (provider === "openrouter") {
      if (startFree) chooseFreeModels(true);
      else {
        try {
          const saved = localStorage.getItem(openRouterFreePreference);
          if (saved === "true" || saved === "false") setFreePreference(saved === "true");
        } catch { /* Use the saved conversation's model when available. */ }
      }
    }
    try {
      const row = JSON.parse(localStorage.getItem(storage) || "null");
      if (typeof row?.model === "string" && Array.isArray(row.messages) &&
          row.messages.every((m: Message) => ["user", "assistant"].includes(m?.role) && typeof m.content === "string")) {
        setModel(row.model); setMessages(row.messages);
      }
    } catch { /* Saved history is optional. */ }
    return () => active.current?.abort();
  }, [storage, provider, startFree]);

  async function submit(action: "models" | "message") {
    if (active.current || !key.trim() || (action === "message" && (!draft.trim() || !model.trim()))) return;
    if (action === "message" && freeOnly && !model.trim().endsWith(":free")) {
      setNotice("Choose a specific OpenRouter model ending in :free.");
      return;
    }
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
        if (!Array.isArray(result.models)) throw new Error("Could not read the model catalog.");
        const rows: Model[] = freeOnly ? result.models.filter((row: Model) => row.id.endsWith(":free")) : result.models;
        if (!rows.length) throw new Error(freeOnly ? "No free models are available for this key right now." : "No text models are available for this key.");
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
    {provider === "openrouter" && <label className={styles.toggle}>
      <input type="checkbox" checked={freeOnly} disabled={!!busy} onChange={event => {
        chooseFreeModels(event.target.checked); setModels([]); setNotice("");
        if (!messages.length) setModel("");
      }} /> Only free models
    </label>}
    {freeOnly && messages.length > 0 && !model.endsWith(":free") && <p role="status">
      This saved conversation uses {model}. Clear the conversation to choose a free model, or turn off Only free models to keep using it.
    </p>}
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
        if (freeOnly && !model.endsWith(":free")) setModel(models[0]?.id ?? "");
      }}>Clear conversation</button>}
    </div>
    {notice && <p role="alert">{notice}</p>}
    <ContinueConversation messages={messages} source={info.name + " · " + model} nextRequest={draft} disabled={!!busy} />
  </form>;
}
