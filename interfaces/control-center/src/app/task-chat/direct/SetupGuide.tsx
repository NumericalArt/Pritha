"use client";

import { useEffect, useState } from "react";
import { ContinueConversation, withoutPastedKeys, type Message } from "./ContinueConversation";
import { answerFor, guideTurn, isGuideTurn, type GuideTurn } from "./setup-guide";
import styles from "./direct.module.css";

const storage = "pritha.desktop.setup-guide.v1";
const providers = ["openrouter", "openai", "claude", "neuraldeep", "codex"] as const;
export function SetupGuide({ connect }: { connect: (provider: typeof providers[number]) => void }) {
  const [turns, setTurns] = useState<GuideTurn[]>([]);
  const [question, setQuestion] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storage) || "[]");
      if (Array.isArray(saved) && saved.every(isGuideTurn)) setTurns(saved);
    } catch { /* The guide also works without storage. */ }
  }, []);
  function remember(next: GuideTurn[]) {
    setTurns(next);
    try { sessionStorage.setItem(storage, JSON.stringify(next)); }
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
    remember([...turns, guideTurn(value.trim(), turns.at(-1))]);
  }
  const messages = turns.flatMap<Message>(turn => [
    { role: "user", content: turn.question }, { role: "assistant", content: answerFor(turn) },
  ]);
  const suggested = providers.find(p => p === turns.at(-1)?.topic);
  return <form className={styles.form} onSubmit={event => { event.preventDefault(); ask(question); }}>
    <p>The offline setup guide answers questions in English about connections, files and the Control Center.</p>
    {!turns.length && <div className={styles.actions}>{["Use a free OpenRouter model", "Connect an existing API key", "Work with files"].map(example =>
      <button key={example} type="button" className="outline-button" onClick={() => ask(example)}>{example}</button>)}</div>}
    <div role="log" aria-label="Setup conversation">{messages.map((message, index) => <article key={index}>
      <strong>{message.role === "user" ? "You" : "Setup guide"}</strong><p>{message.content}</p>
    </article>)}</div>
    {suggested && <button type="button" className="outline-button" onClick={() => connect(suggested)}>
      Open {({ openrouter: "OpenRouter", openai: "OpenAI", claude: "Claude", neuraldeep: "NeuralDeep", codex: "Codex" })[suggested]} connection
    </button>}
    <label>Setup question<textarea rows={2} maxLength={2000} value={question} onChange={event => setQuestion(event.target.value)} /></label>
    <div className={styles.actions}><button type="submit" className="primary-action-button" disabled={!question.trim()}>Ask guide</button>
      {turns.length > 0 && <button type="button" className="outline-button" onClick={() => { remember([]); setQuestion(""); setNotice(""); }}>Clear conversation</button>}</div>
    {notice && <p role="status">{notice}</p>}
    <ContinueConversation messages={messages} source="offline setup guide" nextRequest={question} />
  </form>;
}
