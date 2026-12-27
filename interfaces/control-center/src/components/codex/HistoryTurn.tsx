"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { controlCenterRequest } from "@/lib/control-center-request";
import type { ChatItemView, HistoryContentPage, HistoryItemsPage, MessageView, TurnView } from "@/lib/codex-chat/types";
import { HistoryActivity } from "./HistoryActivity";
import { CopyResponse } from "./CopyResponse";
import { HistoryText } from "./HistoryText";
import { AttachmentLinks } from "./ChatAttachments";
import { QuoteAnswer } from "./QuoteReply";

const requestOptions = { timeoutMs: 35_000, maxBodyBytes: 256 * 1024 };
function base(chatId: string) { return `/api/codex-chat/v1/threads/${encodeURIComponent(chatId)}/history`; }
async function content(chatId: string, id: string, cursor: string, signal: AbortSignal) {
  return (await controlCenterRequest<HistoryContentPage>(`${base(chatId)}/items/${encodeURIComponent(id)}/content?cursor=${encodeURIComponent(cursor)}`, { signal }, requestOptions)).data;
}
async function fullContent(chatId: string, id: string, cursor: string, signal: AbortSignal) {
  let text = "", next: string | null = cursor;
  const seen = new Set<string>();
  while (next) {
    if (seen.has(next)) throw new Error("History returned a repeated position."); seen.add(next);
    const page = await content(chatId, id, next, signal);
    text += page.text; next = page.nextCursor;
    if (text.length > 64 * 1024 * 1024) throw new Error("This response is too large to copy in the browser.");
  }
  return text;
}
export function HistoryTurn({ chatId, turn,branchAction }: { chatId: string; turn: TurnView;branchAction:(turn:TurnView,message:MessageView,id:string|null)=>ReactNode }) {
  const firstCursor = turn.conversation?turn.conversation.earlierMessages:turn.history?.moreDialogue?turn.history.itemsRef:null;
  const [earlier,setEarlier] = useState<ChatItemView[]>([]);
  const [cursor,setCursor] = useState(firstCursor);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState(false);
  const pending = useRef<AbortController|null>(null);
  useEffect(() => {
    setEarlier([]); setCursor(firstCursor); setBusy(false); setError(false);
    return () => { pending.current?.abort(); pending.current = null; };
  },[chatId,turn.turnId,firstCursor]);
  async function loadEarlier() {
    if (!cursor || pending.current) return;
    const request = new AbortController();
    pending.current = request; setBusy(true); setError(false);
    try {
      const page = (await controlCenterRequest<HistoryItemsPage>(
        `${base(chatId)}/turns/${encodeURIComponent(turn.turnId)}/items?cursor=${encodeURIComponent(cursor)}`,
        {signal:request.signal},requestOptions)).data;
      if (request.signal.aborted) return;
      const dialogue=page.data.filter(item=>item.kind==='user_message' || item.kind==='assistant_message' && item.message.phase!=='commentary');
      setEarlier(old=>turn.conversation?[...dialogue,...old]:[...old,...dialogue]); setCursor(page.nextCursor);
    } catch { if (!request.signal.aborted) setError(true); }
    finally { if (pending.current === request) { pending.current = null; setBusy(false); } }
  }
  async function copy(signal: AbortSignal) {
    let ref: string | null = turn.history?.itemsRef || null;
    const messages: string[] = [], seen = new Set<string>();
    while (ref) {
      if (seen.has(ref)) throw new Error("History returned a repeated position."); seen.add(ref);
      const page = (await controlCenterRequest<HistoryItemsPage>(`${base(chatId)}/turns/${encodeURIComponent(turn.turnId)}/items?cursor=${encodeURIComponent(ref)}`, { signal }, requestOptions)).data;
      for (const item of page.data) if (item.kind === "assistant_message") messages.push(item.message.contentRef ? await fullContent(chatId, item.id, item.message.contentRef, signal) : item.message.markdown);
      ref = page.nextCursor;
    }
    if (signal.aborted) throw new Error("Copy cancelled.");
    if (!messages.length) throw new Error("No assistant response is available for this turn.");
    return messages.join("\n\n");
  }
  const firstNativeUser=!turn.conversation && turn.history && 'firstUserItemId' in turn.history?earlier.find(item=>item.kind==='user_message'):undefined;
  const duplicate=turn.conversation?undefined:firstNativeUser?.id || turn.history?.firstUserItemId;
  const messages=new Map([...earlier,...turn.items].filter(item=>item.id!==duplicate).map(item=>[item.id,item]));
  const message = (value: MessageView, id: string, label: string,first=false) => <article data-scroll-anchor={`${turn.turnId}:${first?'user':id}`} className={`codex-message ${label === "You" ? "codex-user-message" : "codex-assistant-message"}`}>
    <div className="codex-message-label">{label}</div>
    <QuoteAnswer chatId={chatId} eligible={label !== "You" && turn.status === "completed" && value.status !== "streaming"}>
      <HistoryText chatId={chatId} id={id} preview={value.markdown} contentRef={value.contentRef} />
    </QuoteAnswer>
    {value.attachments?.length ? <AttachmentLinks files={value.attachments} /> : null}
    {branchAction(turn,value,first?null:id)}
  </article>;
  return <section className="codex-turn" aria-label={`Turn ${turn.status}`}>
    {firstNativeUser?.kind==='user_message' && firstNativeUser.id!==turn.history?.firstUserItemId?message(firstNativeUser.message,firstNativeUser.id,"You",true):message(turn.userMessage,"user","You",true)}
    {cursor ? <button type="button" className="codex-text-action" disabled={busy} onClick={()=>void loadEarlier()}>
      {busy ? "Loading messages…" : error ? "Retry earlier messages in this turn" : "Show earlier messages in this turn"}
    </button> : null}
    {Array.from(messages.values(),item => (item.kind === "assistant_message" && item.message.phase !== "commentary") || item.kind === "user_message" ? <div key={item.id}>{message(item.message, item.id, item.kind === "user_message" ? "You" : "Pritha")}</div> : null)}
    {turn.conversation && turn.error ? <div className="codex-inline-notice error">{turn.error.message}</div> : null}
    <HistoryActivity chatId={chatId} turn={turn} reference={turn.history?.itemsRef || null} />
    <CopyResponse turn={turn} loadText={copy} />
    {turn.error ? <p role="status">{turn.error.message}</p> : null}
  </section>;
}
