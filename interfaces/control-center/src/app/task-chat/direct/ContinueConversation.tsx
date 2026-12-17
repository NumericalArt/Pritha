"use client";

import { useEffect, useState } from "react";
import { stageConversationDraft } from "@/lib/codex-chat/draft-session";
import { DRAFT_TEXT_LIMIT } from "@/lib/codex-chat/quote-reply";
import styles from "./direct.module.css";

export type Message = { role: "user" | "assistant"; content: string };

export function withoutPastedKeys(text: string) {
  return text.replace(/\b(?:sk[-_][A-Za-z0-9_-]{8,}|nd-[A-Za-z0-9_-]{10,}|Bearer[ \t]+[A-Za-z0-9._~+/=-]{12,}|[A-Z_]*API_KEY[ \t]*=[ \t]*[A-Za-z0-9._~+/=-]{6,})/gi, "[API key removed]");
}

export function ContinueConversation({ messages, source, nextRequest, disabled }: {
  messages: Message[]; source: string; nextRequest: string; disabled?: boolean;
}) {
  const [revision, setRevision] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [label, setLabel] = useState("Continue in Task Chat");
  useEffect(() => {
    if (/^ru(?:-|$)/i.test(navigator.language)) setLabel("Продолжить в Task Chat");
  }, []);
  useEffect(() => { setRevision(null); setError(""); }, [messages, nextRequest, source]);
  if (!messages.length) return null;

  function openDraft() {
    const discussion = messages.map(message =>
      (message.role === "user" ? "User" : "Assistant") + "\n" +
      message.content.split("\n").map(line => "> " + line).join("\n")
    ).join("\n\n");
    const text = withoutPastedKeys((revision ?? [
      nextRequest.trim(), "Earlier conversation from Connect & chat (" + source + "), for context:", discussion,
    ].filter(Boolean).join("\n\n")).trim());
    if (!text || new TextEncoder().encode(text).length > DRAFT_TEXT_LIMIT) {
      setRevision(text);
      setError("Edit the context to fit one Task Chat message (up to 64,000 UTF-8 bytes). The original conversation is saved separately.");
      return;
    }
    if (!stageConversationDraft(text)) {
      setRevision(text);
      setError("Could not save a new Task Chat draft in this window. Your conversation is still here.");
      return;
    }
    window.location.assign("/task-chat?group=my_chats");
  }

  return <div className={styles.handoff}>
    {revision !== null && <label>Conversation for Task Chat<textarea rows={8} value={revision}
      onChange={event => setRevision(event.target.value)} /></label>}
    <button type="button" className="outline-button" disabled={disabled} onClick={openDraft}>{label}</button>
    <small>Review the draft and choose a task provider before sending.</small>
    {error && <p role="alert">{error}</p>}
  </div>;
}
