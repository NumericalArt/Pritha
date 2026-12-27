import { conversationId, conversationText, turnWorkload, type TaskConversations } from "../../../../../scripts/lib/task-conversations.mjs";
import { ChatHistoryError } from "../../../../../scripts/neuraldeep/chat-history-store.mjs";
import type { TaskChatBackend } from "./driver-types";
import type { AttachmentView, ChatItemView, MessageView, TurnView } from "./types";

export const finishedTurn = (status: TurnView["status"]) => ["completed","interrupted","failed"].includes(status);
function gap(): never {
  throw new ChatHistoryError("conversation_history_gap", "Some original messages or results could not be verified. Reopen the source history and retry.");
}
function advance(cursor: string | null, seen: Set<string>) {
  if (cursor && seen.has(cursor)) gap();
  if (cursor) seen.add(cursor);
  return cursor;
}
async function fullText(backend: TaskChatBackend, chat: string, item: string, ref: string | undefined, inline: string) {
  if (!ref) return inline;
  const chunks: string[] = [], seen = new Set<string>();
  let cursor: string | null = ref;
  let length = 0;
  while (cursor) {
    advance(cursor,seen);
    const page = await backend.historyContent(chat,item,cursor);
    if (typeof page.text !== "string" || page.complete !== !page.nextCursor || (page.nextCursor && !page.text)) gap();
    length += page.text.length;
    if (length > 64 * 1024 * 1024) gap();
    chunks.push(page.text);
    cursor = page.nextCursor;
  }
  return chunks.join("");
}
function attachments(files?: AttachmentView[]) {
  return files?.map(({id,name,size,kind,mediaType,href}) => {
    if (!/^[a-f0-9-]{36}$/i.test(id) || href !== "/api/codex-chat/v1/attachments/" + id) gap();
    return {id,name:conversationText(name),size,kind,mediaType,href};
  });
}
function messageView(message: MessageView, markdown: string, id: string): MessageView {
  return {id,role:message.role,markdown:conversationText(markdown),status:message.status,createdAt:message.createdAt,
    ...(message.phase ? {phase:message.phase} : {}), ...(message.attachments?.length ? {attachments:attachments(message.attachments)} : {})};
}

// Native tool Details include the invocation and its arguments. Only the displayed result is recoverable dialogue.
function toolResult(body: string, native: boolean) {
  if (!native) return body;
  let row;
  try { row = JSON.parse(body); } catch { return ""; }
  const texts = Array.isArray(row?.result?.content) ? row.result.content.flatMap((entry: {type?:string;text?:string}) =>
    entry?.type === "text" && typeof entry.text === "string" ? [entry.text] : []) : [];
  return [...texts, typeof row?.error === "string" ? row.error : row?.error?.message].filter(value=>typeof value==="string").join("\n");
}

async function captureTurn(backend: TaskChatBackend, chat: string, session: string, turn: TurnView, native: boolean) {
  const local = (id: string) => conversationId("item",chat,session,id);
  const items: ChatItemView[] = [], bodies = new Map<string,string>();
  let user = messageView(turn.userMessage,await fullText(backend,session,"user",turn.userMessage.contentRef,turn.userMessage.markdown),local(turn.userMessage.id));
  const placeholder = native && !turn.userMessage.contentRef && turn.userMessage.markdown === "Request details are available in Activity.";
  let firstNativeUser = true;
  async function capture(item: ChatItemView) {
    const id = local(item.id);
    const base = {id,status:item.status,startedAt:item.startedAt,completedAt:item.completedAt};
    if (item.kind === "assistant_message" || item.kind === "user_message") {
      const text = await fullText(backend,session,item.id,item.message.contentRef,item.message.markdown);
      const message = messageView(item.message,text,id);
      if (item.kind === "user_message" && native && firstNativeUser) {
        firstNativeUser = false;
        if(turn.history && 'firstUserItemId' in turn.history){
          // A native summary can start at a later clarification. The first
          // original item determines the order when importing the full turn.
          if(placeholder)user=message;
          else if(turn.history.firstUserItemId!==item.id)user={...message,id:user.id};
          return;
        }
        if (placeholder) { user = message; return; }
        if (message.markdown === user.markdown) return;
      }
      items.push({...base,kind:item.kind,message});
      return;
    }
    if (!["completed","failed","declined"].includes(item.status)) return;
    if (item.kind === "command") {
      const output = item.contentRef ? await fullText(backend,session,item.id,item.contentRef,"") : item.outputPreview || "";
      const prefix = item.commandPreview + "\n\n";
      const result = conversationText(!item.contentRef ? output : output.startsWith(prefix) ? output.slice(prefix.length) :
        output === item.commandPreview ? "" : "The original output could not be separated from the command.");
      const label = item.exitCode == null ? "Command result" : "Command exited with code " + item.exitCode;
      items.push({...base,kind:"command",commandPreview:label,cwdLabel:null,outputPreview:null,exitCode:item.exitCode});
      bodies.set(id,[label,result].filter(Boolean).join("\n\n"));
    } else if (item.kind === "tool") {
      const result = item.contentRef ? toolResult(await fullText(backend,session,item.id,item.contentRef,""),native) : item.summary || "";
      items.push({...base,kind:"tool",toolName:conversationText(item.toolName),toolOrigin:item.toolOrigin,displayName:conversationText(item.displayName),summary:null});
      bodies.set(id,conversationText(result));
    } else if (item.kind === "file_change") {
      items.push({...base,kind:"file_change",changes:item.changes.map(change=>({path:conversationText(change.path),operation:change.operation})),diffPreview:null});
      bodies.set(id,conversationText(await fullText(backend,session,item.id,item.contentRef,item.diffPreview || "")));
    }
  }
  const workload=turnWorkload(turn);
  await visitItems(backend,session,turn,async item=>{workload.item(item);await capture(item);});
  if (placeholder && firstNativeUser) gap();
  const saved: TurnView = {turnId:conversationId("turn",chat,session,turn.turnId),clientMessageId:turn.clientMessageId,
    status:turn.status,startedAt:turn.startedAt,completedAt:turn.completedAt,userMessage:user,items,pendingRequestIds:[],
    error:turn.error ? {code:turn.error.code,message:conversationText(turn.error.message)} : null};
  return {turn:saved,bodies,work:workload.finish()};
}

async function visitItems(backend:TaskChatBackend,session:string,turn:TurnView,capture:(item:ChatItemView)=>void|Promise<void>) {
  let cursor = turn.history?.itemsRef || null;
  if (turn.history && turn.history.itemsState !== "complete" && !cursor) gap();
  if (cursor) {
    const seen = new Set<string>(), ids = new Set<string>();
    while (cursor) {
      advance(cursor,seen);
      const page = await backend.historyItems(session,turn.turnId,cursor,false);
      for (const item of page.data) {
        if (ids.has(item.id)) gap();
        ids.add(item.id);
        await capture(item);
      }
      cursor = page.nextCursor;
    }
    // A summary that references an item the full reader did not return is a gap.
    if (turn.items.some(item=>!ids.has(item.id))) gap();
  } else {
    for (const item of turn.items) await capture(item);
  }
}

// Drivers page newest-first, in batches ordered oldest-first. Write only in conversation order.
// Keep compact headers while walking back; materialize at most one turn's original bodies at a time.
export async function captureSession(store: TaskConversations, backend: TaskChatBackend, chat: string, revision: number,
  session: string, native: boolean, mode: "active" | "seal" | "destination") {
  const pages: TurnView[][] = [], seen = new Set<string>(), turnIds = new Set<string>();
  let cursor: string | null = null;
  do {
    const page = await backend.historyPage(session,cursor || undefined,20);
    if ((page as {completeness?:string}).completeness === "legacy-gaps-possible" || page.hasOlder !== Boolean(page.olderCursor) || (page.hasOlder && !page.data.length)) gap();
    const batch: TurnView[] = [];
    let reachedSaved = false;
    for (const turn of [...page.data].reverse()) {
      if (!turn.turnId || turnIds.has(turn.turnId)) gap();
      turnIds.add(turn.turnId);
      const saved = store.known(session,turn.turnId);
      if (mode === "destination" && (!saved || !finishedTurn(turn.status))) {
        throw new ChatHistoryError("conversation_destination_history","The destination contains work outside this conversation.");
      }
      if (mode === "seal" && !finishedTurn(turn.status)) {
        throw new ChatHistoryError("conversation_session_busy","Wait for the current turn to finish before switching.");
      }
      if(mode==='seal' && /unknown|unconfirmed/.test(turn.error?.code || ''))
        throw new ChatHistoryError('workspace_handoff_unknown','Reconcile the unfinished operation before choosing a continuation.');
      if (saved && finishedTurn(saved.status as TurnView["status"])) {
        if (saved.status !== turn.status) gap();
        const local=conversationId('turn',chat,session,turn.turnId);
        if(mode==='seal' && !store.handoffs.hasWork(chat,local)){
          const workload=turnWorkload(turn);
          await visitItems(backend,session,turn,item=>workload.item(item));
          store.handoffs.recordWork(chat,local,workload.finish());
        }
        if (mode === "active") { reachedSaved = true; break; }
      } else batch.push(turn);
    }
    pages.push(batch.reverse());
    cursor = reachedSaved ? null : advance(page.olderCursor,seen);
  } while (cursor);
  if (mode === "destination" && store.sourceCount(session) !== turnIds.size) gap();
  for (const batch of pages.reverse()) for (const turn of batch) {
    const result = await captureTurn(backend,chat,session,turn,native);
    const reported = (turn as {usage?:Record<string,unknown>}).usage;
    const usage:Record<string,number> = {};
    for (const key of ["inputTokens","cachedInputTokens","outputTokens","reasoningTokens","totalTokens"]) {
      const n = reported?.[key];
      if (typeof n === "number" && Number.isSafeInteger(n) && n >= 0) usage[key] = n;
    }
    store.saveTurn(chat,revision,session,turn.turnId,result.turn,result.bodies,{usage});
    if(finishedTurn(turn.status))store.handoffs.recordWork(chat,result.turn.turnId,result.work);
  }
  if (mode !== "destination" && backend.workspaceObservations) {
    for (const source of mode === "seal" ? turnIds : pages.flat().map(turn=>turn.turnId)) {
      if (!store.known(session,source)) continue;
      const results = backend.workspaceObservations(session,source);
      if (results.commands.length || results.recoveredFiles.length || results.observations?.length) store.handoffs.recordResults(chat,conversationId("turn",chat,session,source),results);
    }
  }
  if (mode === "seal" && store.sourceCount(session) !== turnIds.size) gap();
}


// Persist the original visible request as soon as the adapter acknowledges it.
// A terminal provider preview still needs a verified content read before sealing.
export function rememberAccepted(store:TaskConversations,chat:string,revision:number,session:string,turn:TurnView,text:string) {
  const local = conversationId("turn",chat,session,turn.turnId);
  const user = messageView(turn.userMessage,text,conversationId("item",chat,session,turn.userMessage.id));
  store.saveTurn(chat,revision,session,turn.turnId,{turnId:local,clientMessageId:turn.clientMessageId,
    startedAt:turn.startedAt,completedAt:null,status:"in_progress",userMessage:user,items:[],pendingRequestIds:[],error:null},new Map(),{provisional:true});
  return store.turn(chat,local);
}
