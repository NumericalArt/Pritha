"use client";

import { useState } from "react";
import { connections, screens, type AssistantProvider, type Screen } from "@/lib/assistant-guide";
import { ContinueConversation } from "@/app/task-chat/direct/ContinueConversation";
import { useAssistant } from "./AssistantProvider";
import { TEXT_TRANSPORT_LABELS } from "../../../../../scripts/lib/assistant-text-routes.mjs";
import styles from "@/app/task-chat/direct/direct.module.css";

export function AssistantActivation({ provider, onProvider }: { provider: AssistantProvider; onProvider: (provider: AssistantProvider) => void }) {
  const assistant = useAssistant();
  const [key, setKey] = useState("");
  const [settings, setSettings] = useState(false);
  const [freeOnly, setFreeOnly] = useState(true);
  const selected = connections[provider];

  return <form className={styles.form} aria-label="Activate your Pritha assistant" onSubmit={async event => {
    event.preventDefault();
    if (await assistant.activate({ provider, key: settings ? "" : key.trim(), source: settings ? "settings" : "entered", freeOnly })) setKey("");
  }}>
    <h2>Activate your Pritha assistant</h2>
    <p>Connect once to ask for help on any screen. Pritha checks the available models and selects one for you.</p>
    <label>Assistant provider<select value={provider} disabled={assistant.busy} onChange={event => onProvider(event.target.value as AssistantProvider)}>
      {Object.entries(connections).map(([id, info]) => <option value={id} key={id}>{id === "claude" ? "Anthropic (Claude)" : info.name}</option>)}</select></label>
    {!settings && <label>Assistant API key<input type="password" autoComplete="off" spellCheck={false} required maxLength={8192}
      value={key} disabled={assistant.busy} onChange={event => setKey(event.target.value)} /></label>}
    <div className={styles.actions}>
      <label className={styles.toggle}><input type="checkbox" checked={settings} disabled={assistant.busy}
        onChange={event => { setSettings(event.target.checked); setKey(""); }} />Use a key from Settings</label>
      {!settings && <a href={selected.keys} target="_blank" rel="noreferrer">Get an API key from {selected.name}</a>}
    </div>
    {provider === "openrouter" && <label className={styles.toggle}><input type="checkbox" checked={freeOnly} disabled={assistant.busy}
      onChange={event => setFreeOnly(event.target.checked)} />Free models only</label>}
    <small>{settings ? "Pritha uses the selected provider’s existing key in this installation." : "Activation saves this key in the private Pritha profile on this computer."} Your assistant questions go to {selected.name} when you send them.</small>
    <div className={styles.actions}><button type="submit" className="primary-action-button" disabled={!assistant.loaded || assistant.busy || (!settings && !key.trim())}>
      {assistant.busy ? "Connecting…" : "Activate assistant"}</button></div>
    {assistant.error && <p role="alert">{assistant.error}</p>}
    {!assistant.loaded && assistant.error && <button type="button" className="outline-button" onClick={() => void assistant.refresh()}>Check connection again</button>}
  </form>;
}

export function SharedConnectionControls({ showModel = false }: { showModel?: boolean }) {
  const assistant = useAssistant();
  if (!assistant.connection) return null;
  return <>{showModel && <p>{connections[assistant.connection.provider].name} · {assistant.connection.model}</p>}
    <button type="button" disabled={assistant.busy} className="outline-button" onClick={() => void assistant.disconnect()}>Disconnect assistant</button></>;
}

export function AssistantConversation({ screen, manage = false, directState }: {
  screen: Screen; manage?: boolean; directState?: ReturnType<typeof useAssistant>;
}) {
  const contextual = useAssistant();
  const assistant = directState ?? contextual;
  const direct = Boolean(directState && assistant.connection?.source === "assignment");
  const connection = assistant.connection;
  if (!connection) return null;
  const name = connections[connection.provider].name;
  return <form className={styles.form} aria-label={direct ? "Direct chat" : "Pritha assistant conversation"} onSubmit={event => { event.preventDefault(); void assistant.ask(screen); }}>
    <div><h2>{direct ? "Direct chat" : "Pritha assistant"}</h2><small>{name} · {connection.transport && TEXT_TRANSPORT_LABELS[connection.transport] + " · "}{connection.model}</small></div>
    {direct ? <small>Sends this message and recent direct chat messages to the selected model. <a href="/settings#providers">Manage Connect &amp; Chat assignment</a></small>
      : connection.source === "assignment" && <small>Sends this question, recent messages from this Help conversation and the built-in guide for this screen.</small>}
    <div className={styles.transcript} role="log" aria-label={direct ? "Direct chat replies" : "Assistant replies"}>{assistant.messages.map((m, i) =>
      <article key={i}><strong>{m.role === "user" ? "You" : direct ? connection.model : "Pritha"}</strong><p>{m.content}</p></article>)}</div>
    <label>{direct ? "Message" : "Ask your assistant"}<textarea rows={2} maxLength={16000} value={assistant.draft} disabled={assistant.busy}
      placeholder={direct ? "Write a message" : "Ask about " + screens[screen].title} onChange={event => assistant.setDraft(event.target.value)} /></label>
    <div className={styles.actions}><button type="submit" className="primary-action-button" disabled={assistant.busy || !assistant.draft.trim()}>
      {assistant.busy ? "Working…" : direct ? "Send" : "Ask assistant"}</button>
      {assistant.messages.length > 0 && <button type="button" className="outline-button" disabled={assistant.busy} onClick={assistant.clearChat}>{direct ? "Clear direct chat" : "Clear assistant conversation"}</button>}</div>
    {assistant.error && <p role="alert">{assistant.error}</p>}
    <ContinueConversation source={direct ? "Connect & Chat · " + name + " · " + connection.model : "Pritha assistant · " + name} messages={assistant.messages} nextRequest={assistant.draft} disabled={assistant.busy} />
    {manage && <details><summary>Manage connection</summary><p>Disconnect to remove this assistant connection and its saved conversation.</p>
      <SharedConnectionControls /></details>}
  </form>;
}
