"use client";

import { useEffect, useState } from "react";
import { ContinueConversation, withoutPastedKeys, type Message } from "./ContinueConversation";
import { answerFor, guideTurn, isGuideTurn, type GuideTurn } from "./setup-guide";
import styles from "./direct.module.css";
import type { Screen } from "@/lib/assistant-guide";

const storage = "pritha.desktop.setup-guide.v1";
const changed = "pritha:setup-guide-updated";
const providers = ["openrouter", "openai", "claude", "neuraldeep", "codex"] as const;
export function SetupGuide({ connect, screen }: { connect: (provider: typeof providers[number]) => void; screen?: Screen }) {
  const [turns, setTurns] = useState<GuideTurn[]>([]);
  const [question, setQuestion] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(() => {
    function restore() {
      try {
        const saved = JSON.parse(sessionStorage.getItem(storage) || "[]");
        if (Array.isArray(saved) && saved.every(isGuideTurn)) setTurns(saved);
      } catch { /* The guide also works without storage. */ }
    }
    restore();
    window.addEventListener(changed, restore);
    return () => window.removeEventListener(changed, restore);
  }, []);
  function remember(next: GuideTurn[]) {
    setTurns(next);
    try { sessionStorage.setItem(storage, JSON.stringify(next)); window.dispatchEvent(new Event(changed)); }
    catch { setNotice("This guide conversation will last until you leave the page."); }
  }
  function ask(value: string) {
    if (!value.trim()) return;
    setQuestion("");
    if (withoutPastedKeys(value) !== value) {
      setNotice("Enter a key only in the selected connection’s API key field.");
      return;
    }
    setNotice("");
    remember([...turns, guideTurn(value.trim(), turns.at(-1), screen)]);
  }
  const messages = turns.flatMap<Message>(turn => [
    { role: "user", content: turn.question }, { role: "assistant", content: answerFor(turn) },
  ]);
  const suggested = providers.find(p => p === turns.at(-1)?.topic);
  return <form className={styles.form} onSubmit={event => { event.preventDefault(); ask(question); }}>
    <p>Ask the offline guide about connections, files or a Control Center feature.</p>
    {!turns.length && <div className={styles.actions}>{[screen ? "What can I do on this screen?" : "Use a free OpenRouter model", "Connect an existing API key", "Work with files"].map(example =>
      <button key={example} type="button" className="outline-button" onClick={() => ask(example)}>{example}</button>)}</div>}
    <div role="log" aria-label="Setup conversation">{messages.map((message, index) => <article key={index}>
      <strong>{message.role === "user" ? "You" : "Setup guide"}</strong><p>{message.content}</p>
    </article>)}</div>
    {suggested && <button type="button" className="outline-button" onClick={() => connect(suggested)}>
      {suggested === "codex" ? "Open Codex setup" : "Set up " + ({ openrouter: "OpenRouter", openai: "OpenAI", claude: "Claude", neuraldeep: "NeuralDeep" })[suggested] + " assistant"}
    </button>}
    <label>Setup question<textarea id={screen ? undefined : "offline-setup-question"} rows={2} maxLength={2000} value={question} onChange={event => setQuestion(event.target.value)} /></label>
    <div className={styles.actions}><button type="submit" className="primary-action-button" disabled={!question.trim()}>Ask guide</button>
      {turns.length > 0 && <button type="button" className="outline-button" onClick={() => { remember([]); setQuestion(""); setNotice(""); }}>Clear conversation</button>}</div>
    {notice && <p role="status">{notice}</p>}
    <ContinueConversation messages={messages} source="offline setup guide" nextRequest={question} />
  </form>;
}
