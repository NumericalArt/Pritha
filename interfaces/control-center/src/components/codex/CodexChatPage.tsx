"use client";

import {
  AlertTriangle,
  Bot,
  ChevronDown,
  Globe2,
  LoaderCircle,
  Menu,
  Mic,
  Plus,
  Paperclip,
  Search,
  Send,
  X,
} from "lucide-react";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from "react";
import dynamic from "next/dynamic";
import { useChatAttachments } from "./useChatAttachments";
import { readDraftSession, writeDraftSession,composeDraftSubject,composeDraftFactoryIntent,newAgentRequest,requestedFactoryIntent,type DraftFactorySelection,type DraftProviderSelection } from "@/lib/codex-chat/draft-session";
import {FACTORY_PHASES,type ChatSubject,type FactoryIntent} from '../../../../../scripts/lib/chat-subject.mjs';
import {FactoryProgress} from "./DeliveryPanel";
import {FactoryChatSelector} from './FactoryChatSelector';
import {DIRECT_CHAT_TRANSPORT,DIRECT_AGENT_TRANSPORT,PROVIDER_LABELS,TASK_TRANSPORTS,supportsDirectChat,type ProviderConnectorId} from '@/lib/settings/provider-profile';
import {factoryChatModelAdvice} from '@/lib/codex-chat/factory-model-advice';
import {NewChatProviderSelector} from './NewChatProviderSelector';
import {SwitchExecutor,type BranchControl} from './SwitchExecutor';
import { AttachmentLinks, DraftAttachments } from "./ChatAttachments";
import { TaskChatControls, type TaskChatComposerHandle } from "./TaskChatControls";
import { ActivityFeed } from "./ActivityFeed";
import { ActivityAction } from "./ActivityAction";
import { HistoryTurn } from "./HistoryTurn";
import { useTranscriptScroll } from "./useTranscriptScroll";
import { WorkingIndicator } from "./WorkingIndicator";
import { CopyResponse } from "./CopyResponse";
import { QuoteAnswer, QuoteReplyProvider } from "./QuoteReply";
import { appendQuote } from "@/lib/codex-chat/quote-reply";
import { GoalBudgetPanel } from "./GoalBudgetPanel";
import type { TaskDeliveryView } from "@/lib/codex-chat/delivery-types";
import { parseBudgetIntent } from "@/lib/codex-chat/budget-intent";
import { CodexMarkdown } from "./CodexMarkdown";
import {
  checkControlCenterHealth,
  ControlCenterRequestError,
  controlCenterRequest as api,
  deliveryMayBeUnknown,
} from "@/lib/control-center-request";
import {
  DICTATION_LANGUAGE_CHANGED_EVENT,
  DICTATION_LANGUAGE_OPTIONS,
  type DictationLanguage,
  readStoredDictationLanguage,
  recognitionLanguageTag,
  writeStoredDictationLanguage,
} from "@/lib/codex-chat/dictation-preferences";
import {
  consumeTaskChatHandoff,
  createTaskChatNavigation,
  reportControlCenterUiActivity,
  reportTaskChatUiActivity,
  type TaskChatNavigationContext,
  type TaskChatUiActivitySource,
} from "@/lib/codex-chat/ui-activity-client";
import type {
  AcceptedTurn,
  ChatEvent,
  ChatItemView,
  MessageView,
  CreatedThreadTurn,
  RuntimeStatus,
  ThreadDetail,
  ThreadPage,
  ThreadSummary,
  TaskChatMessageReceipt,
  TurnPage,
  TurnView,
  ThreadGoalView,
} from "@/lib/codex-chat/types";

type ConnectionState = "idle" | "connecting" | "ready" | "reconnecting";
const ImageAnnotationEditor = dynamic(() => import("./ImageAnnotationEditor"), { ssr: false });
type DictationState = "idle" | "listening" | "error";
type HistoryState = "idle" | "loading" | "slow" | "ready" | "error";
type ChatGroup = "my_chats" | "voice_work";
type ChatFailure = {
  message: string;
  source: "bootstrap" | "history" | "mutation" | "turn";
  kind: "backend_offline" | "runtime_unavailable" | "stream_reconnecting" | "turn_failed" | "request_failed";
  chatId?: string | null;
  code?: string;
  retryable?: boolean;
  replacementAllowed?: boolean;
};

type PendingDelivery = {
  expectedConversationRevision?: number;
  runId?: string;
  attachments?: string[];
  modelId?: string;
  effortId?: string;
  serviceTierId?: string;
  chatId: string;
  clientMessageId: string;
  text: string;
  status: "sending" | "delivery_unknown";
};

// Result of the read-only "Check history" action for one uncertain delivery.
type DeliveryHistoryCheck = { clientMessageId: string; state: "checking" | "found" | "not_found" | "failed" };

type PendingNewChatDelivery = {
  transport?:string;
  factoryIntent?:FactoryIntent;
  subject?:ChatSubject;
  connectorId?:ProviderConnectorId;
  draftId: string;
  draftRevision: number;
  navigationEpoch: number;
  attachments?: string[];
  modelId?: string;
  effortId?: string;
  serviceTierId?: string;
  clientThreadId: string;
  workspace?: {baseRevision?:string;mode?:"isolated"|"configured"|"read-only"};
  clientMessageId: string;
  text: string;
  status: "sending" | "delivery_unknown";
};

type RecognitionResultLike = {
  isFinal: boolean;
  0: { transcript: string };
};

type RecognitionEventLike = {
  resultIndex: number;
  results: ArrayLike<RecognitionResultLike>;
};

type RecognitionLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: RecognitionEventLike) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
};

type SpeechWindow = Window & {
  SpeechRecognition?: new () => RecognitionLike;
  webkitSpeechRecognition?: new () => RecognitionLike;
};

const HISTORY_SLOW_MS = 2_500;
const HISTORY_TIMEOUT_MS = 35_000;
const TURN_START_TIMEOUT_MS = 30_000;
const VOICE_LIST_REFRESH_MS = 30_000;
const NEW_CHAT_DRAFT_KEY = "__new_chat__";

function requestErrorCode(cause: unknown) {
  if (cause instanceof ControlCenterRequestError && /^[a-z0-9_]{1,64}$/.test(cause.code)) return cause.code;
  return "unknown_error";
}

function failure(cause: unknown, fallback: string, source: ChatFailure["source"], chatId?: string | null): ChatFailure {
  const requestError = cause instanceof ControlCenterRequestError ? cause : null;
  const runtimeUnavailable = requestError?.code === "runtime_unavailable" || requestError?.code === "runtime_incompatible";
  return {
    message: requestError?.message || fallback,
    source,
    chatId,
    code: requestError?.code,
    retryable: requestError?.retryable ?? true,
    replacementAllowed: requestError?.details?.replacementAllowed === true,
    kind: requestError && (requestError.kind === "network" || requestError.kind === "gateway" || requestError.kind === "invalid_response")
      ? "backend_offline"
      : runtimeUnavailable
        ? "runtime_unavailable"
        : source === "turn"
          ? "turn_failed"
          : source === "history"
            ? "stream_reconnecting"
            : "request_failed",
  };
}

// Budget commands and messages with files are confirmed by their own receipts,
// so only an ordinary text turn can be looked up in the chat history.
function ordinaryTextDelivery(delivery: { text: string; attachments?: string[] }) {
  return !delivery.attachments?.length && !["goal_budget", "delivery_budget"].includes(parseBudgetIntent(delivery.text).kind);
}

function relativeTime(value: string) {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return "";
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1_000));
  if (seconds < 60) return "now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

async function loadThreadPage(group: ChatGroup, options: { cursor?: string | null; search?: string; view?: "current" | "legacy" | "all"; archived?: boolean } = {}) {
  const query = new URLSearchParams({ group, limit: "50", view: options.view || "all", archived: String(options.archived === true) });
  if (options.cursor) query.set("cursor", options.cursor);
  if (options.search) query.set("search", options.search);
  const response = await api<ThreadPage>(`/api/codex-chat/v1/threads?${query.toString()}`);
  return response.data;
}

function upsertTurn(rows: TurnView[], turn: TurnView) {
  const index = rows.findIndex((row) => row.turnId === turn.turnId);
  const next = [...rows];
  if (index < 0) next.push(turn); else next[index] = turn;
  if (index >= 0 && rows[index].conversation?.order === turn.conversation?.order) return next;
  return next.sort((left,right) => left.conversation && right.conversation
    ? left.conversation.order - right.conversation.order
    : Date.parse(left.startedAt) - Date.parse(right.startedAt));
}

function upsertItem(rows: TurnView[], turnId: string, item: ChatItemView) {
  return rows.map((turn) => {
    if (turn.turnId !== turnId) return turn;
    const index = turn.items.findIndex((row) => row.id === item.id);
    const items = [...turn.items];
    if (index < 0) items.push(item);
    else items[index] = item;
    return { ...turn, items };
  });
}

function appendDelta(rows: TurnView[], event: ChatEvent): TurnView[] {
  if (!event.turnId) return rows;
  const delta = String(event.payload.delta || "");
  if (!delta) return rows;
  return rows.map((turn) => {
    if (turn.turnId !== event.turnId) return turn;
    const itemId = event.itemId || `${turn.turnId}-assistant`;
    const existingIndex = turn.items.findIndex((item) => item.id === itemId && item.kind === "assistant_message");
    const items = [...turn.items];
    if (existingIndex >= 0) {
      const item = items[existingIndex];
      if (item.kind === "assistant_message") {
        items[existingIndex] = {
          ...item,
          status: "in_progress",
          message: { ...item.message, markdown: `${item.message.markdown}${delta}`, status: "streaming" },
        };
      }
    } else {
      items.push({
        id: itemId,
        kind: "assistant_message",
        status: "in_progress",
        startedAt: event.occurredAt,
        completedAt: null,
        message: { id: itemId, role: "assistant", markdown: delta, status: "streaming", createdAt: event.occurredAt },
      });
    }
    return { ...turn, status: "in_progress" as const, items };
  });
}

function ActivityItem({ item, chatId, completed }: { item: ChatItemView; chatId: string; completed: boolean }) {
  if (item.kind === "user_message") return <article className="codex-message codex-user-message"><div className="codex-message-label">You · clarification</div><CodexMarkdown markdown={item.message.markdown} /></article>;
  if (item.kind === "assistant_message") {
    return (
      <article className={`codex-message codex-assistant-message ${item.message.status === "streaming" ? "streaming" : ""}`}>
        <div className="codex-message-label"><Bot size={15} /> Pritha</div>
        <QuoteAnswer chatId={chatId} eligible={completed && item.message.status !== "streaming" && item.message.phase !== "commentary"}><CodexMarkdown markdown={item.message.markdown || "…"} /></QuoteAnswer>
      </article>
    );
  }
  return <ActivityAction item={item} />;
}

// Older chats kept a default name; their first message is a better one.
const DEFAULT_THREAD_TITLES = new Set(["New task chat", "New Codex chat"]);
function threadDisplay(thread: Pick<ThreadSummary, "title" | "preview" | "runtime">) {
  const derived = DEFAULT_THREAD_TITLES.has(thread.title) && Boolean(thread.preview?.trim());
  const connector = thread.runtime?.connectorId as ProviderConnectorId | undefined;
  return {
    title: derived ? thread.preview.replace(/\s+/g, " ").trim().slice(0, 72) : thread.title,
    detail: derived ? (connector && PROVIDER_LABELS[connector]) || connector || "" : thread.preview,
  };
}

function ThreadRow({ thread, active, onSelect, onArchive, busy }: { thread: ThreadSummary; active: boolean; onSelect: () => void; onArchive: () => void; busy: boolean }) {
  const display = threadDisplay(thread);
  return (
    <div className="codex-thread-entry"><button className={`codex-thread-row ${active ? "active" : ""}`} type="button" onClick={onSelect}>
      <span className="codex-thread-title">{display.title}</span>
      <span className="codex-thread-meta">
        <span>{thread.status === "active" ? "Working" : display.detail || "No messages yet"}</span>
        <time>{relativeTime(thread.updatedAt)}</time>
      </span>
      {thread.taskLinks.length ? <span className="codex-thread-task-links">{thread.taskLinks.slice(-3).map((link) => `#${link.shortId || link.taskId.slice(-6)}`).join(" · ")}</span> : null}
      {thread.runtime.compatibility === "mismatch" ? <span className="codex-thread-status">Needs attention</span> : null}
    </button>
    {active ? <button type="button" className="codex-text-action codex-archive-action" onClick={onArchive} disabled={busy}>{thread.archived ? "Restore from archive" : "Archive"}</button> : null}
    </div>
  );
}

export function CodexChatPage() {
  const [runtime, setRuntime] = useState<RuntimeStatus | null>(null);
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [activeGroup, setActiveGroup] = useState<ChatGroup>("my_chats");
  const activeGroupRef = useRef<ChatGroup>("my_chats");
  const selectedByGroupRef = useRef<Record<ChatGroup, string | null>>({ my_chats: null, voice_work: null });
  const [selectedChatId, setSelectedChatId] = useState<string | null>(null);
  const [initialRouteReady, setInitialRouteReady] = useState(false);
  const [detail, setDetail] = useState<ThreadDetail | null>(null);
  const [turns, setTurns] = useState<TurnView[]>([]);
  const branchControl=useRef<BranchControl>(null);
  const [branchLabel,setBranchLabel]=useState('Create branch');
  useEffect(()=>{if(navigator.language.toLowerCase().startsWith('ru'))setBranchLabel('Создать ветку');},[]);
  const [draftsByChat, setDraftsByChat] = useState<Record<string, string>>({});
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [nextCursorByGroup, setNextCursorByGroup] = useState<Record<ChatGroup, string | null>>({ my_chats: null, voice_work: null });
  const [listLoading, setListLoading] = useState(true);
  const [listPageLoading, setListPageLoading] = useState(false);
  const [admissionPaused,setAdmissionPaused]=useState(false);
  const [admissionCounts,setAdmissionCounts]=useState<{capacity:number;active:number;queued:number;waitingForOperator:number;unknown:number}|null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [voiceSync, setVoiceSync] = useState<ThreadPage["sync"]>(undefined);
  const [loading, setLoading] = useState(true);
  const [newDraftId, setNewDraftId] = useState(NEW_CHAT_DRAFT_KEY);
  const [newDraftIds, setNewDraftIds] = useState<string[]>([]);
  const newDraftIdRef = useRef(newDraftId);
  const navigationEpochRef = useRef(0);
  const draftRevisionsRef = useRef<Record<string, number>>({});
  const creationIdsRef = useRef<Record<string,string>>({});
  const [workspaceModes,setWorkspaceModes]=useState<Record<string,"isolated"|"configured"|"read-only">>({});
  const workspaceModesRef=useRef(workspaceModes);workspaceModesRef.current=workspaceModes;
  const [factorySelections,setFactorySelections]=useState<Record<string,DraftFactorySelection>>({});
  const factorySelectionsRef=useRef(factorySelections);factorySelectionsRef.current=factorySelections;
  let factoryInvalid=false;try{composeDraftSubject(factorySelections[newDraftId]);composeDraftFactoryIntent(factorySelections[newDraftId]);}catch{factoryInvalid=true;}
  const [providerSelections,setProviderSelections]=useState<Record<string,DraftProviderSelection>>({});
  const providerSelectionsRef=useRef(providerSelections);providerSelectionsRef.current=providerSelections;
  const runtimeRequest=useRef(0);
  // Names the chat, or the draft and its exact selection, that the stored runtime answer was requested for.
  // An answer for anything else is stale, even if it still says "ready".
  const [runtimeScope,setRuntimeScope]=useState<string|null>(null);
  const workspaceMode=workspaceModes[newDraftId] || "isolated";
  newDraftIdRef.current = newDraftId;
  const [error, setError] = useState<ChatFailure | null>(null);
  const [recovering, setRecovering] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [goalRevision, setGoalRevision] = useState(0);
  const [composerNotice, setComposerNotice] = useState<{ chatId: string; text: string } | null>(null);
  const [historyState, setHistoryState] = useState<HistoryState>("idle");
  const loadedHistoryChatRef = useRef<string | null>(null);
  const [historyHasImages, setHistoryHasImages] = useState(false);
  const [olderCursor, setOlderCursor] = useState<string | null>(null);
  const [olderLoading, setOlderLoading] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);
  const expandedHistoryRef = useRef(false);
  const olderRequestRef = useRef<AbortController | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyIssue, setHistoryIssue] = useState<{ code: string; retryable: boolean; replacementAllowed: boolean } | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const archiveViewRef = useRef(false);
  archiveViewRef.current = showArchived;
  const listRequestVersion = useRef(0);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [connection, setConnection] = useState<ConnectionState>("idle");
  const [streamRevision, setStreamRevision] = useState(0);
  const [pendingDeliveries, setPendingDeliveries] = useState<Record<string, PendingDelivery>>({});
  const [pendingNewChatDeliveries, setPendingNewChatDeliveries] = useState<Record<string,PendingNewChatDelivery>>({});
  const pendingNewChatDeliveriesRef = useRef<Record<string,PendingNewChatDelivery>>({});
  const pendingNewChatDelivery = pendingNewChatDeliveries[newDraftId] || null;
  const [deliveryChecks, setDeliveryChecks] = useState<Record<string, DeliveryHistoryCheck>>({});
  const deliveryChecksRef = useRef<Record<string, DeliveryHistoryCheck>>({});
  const setDeliveryCheck = useCallback((chatId: string, value: DeliveryHistoryCheck | null) => {
    const next = { ...deliveryChecksRef.current };
    if (value) next[chatId] = value; else delete next[chatId];
    deliveryChecksRef.current = next;
    setDeliveryChecks(next);
  }, []);
  const [workspaceChoices,setWorkspaceChoices] = useState<Record<string,string>>({});
  const workspacePreflights = useRef(new Set<string>());
  const saveSessionRef = useRef(()=>{});
  const sessionLoadedRef = useRef(false);
  const setPendingNewChatDelivery = useCallback((draftId: string, value: PendingNewChatDelivery | null) => {
    const next = {...pendingNewChatDeliveriesRef.current};
    if (value) next[draftId] = value; else delete next[draftId];
    pendingNewChatDeliveriesRef.current = next;
    setPendingNewChatDeliveries(next);
    saveSessionRef.current();
  }, []);
  const [dictation, setDictation] = useState<DictationState>("idle");
  const [dictationSupported, setDictationSupported] = useState(false);
  const [dictationLanguage, setDictationLanguage] = useState<DictationLanguage>("browser");
  const recognitionRef = useRef<RecognitionLike | null>(null);
  const historyLoadPromises = useRef(new Map<string, Promise<boolean>>());
  const { transcriptRef, contentRef: transcriptContentRef, preservePosition } = useTranscriptScroll(selectedChatId);
  const listSentinelRef = useRef<HTMLDivElement | null>(null);
  const selectedChatIdRef = useRef<string | null>(null);
  const initialRouteReadyRef = useRef(initialRouteReady);
  const displayedChatIdRef = useRef<string | null>(null);
  const draftsByChatRef = useRef<Record<string, string>>({});
  const pendingDeliveriesRef = useRef<Record<string, PendingDelivery>>({});
  const pendingNewChatDeliveryRef = useRef<PendingNewChatDelivery | null>(null);
  const newChatDraftActiveRef = useRef(false);
  const conversationRouteRef = useRef<{chatId:string;revision:number} | null>(null);
  const detailRequestRef = useRef<{ chatId: string; token: symbol; controller: AbortController } | null>(null);
  const historyRequestRef = useRef<{ chatId: string; token: symbol; controller: AbortController } | null>(null);
  const navigationRef = useRef<TaskChatNavigationContext | null>(null);
  const completedInteractionsRef = useRef<Set<string>>(new Set());
  const listRefreshMountedRef = useRef(false);
  const connectionRef = useRef<ConnectionState>("idle");
  selectedChatIdRef.current = selectedChatId;
  initialRouteReadyRef.current = initialRouteReady;
  activeGroupRef.current = activeGroup;
  connectionRef.current = connection;
  pendingNewChatDeliveryRef.current = selectedChatId ? null : pendingNewChatDelivery;

  const draftKey = selectedChatId || newDraftId;
  const draft = draftsByChat[draftKey] || "";
  const attachmentDraft = useChatAttachments(draftKey);
  const [imageEditor, setImageEditor] = useState<{ owner: string; id: string; href: string; name: string } | null>(null);
  const imageEditorRef = useRef(imageEditor); imageEditorRef.current = imageEditor;
  const imageEditorOpener = useRef<HTMLElement | null>(null);
  const [draftSubmissionLocks, setDraftSubmissionLocks] = useState<Record<string, boolean>>({});
  const draftSubmissionLocksRef = useRef(draftSubmissionLocks); draftSubmissionLocksRef.current = draftSubmissionLocks;
  const onDraftLockChange = useCallback((chatId: string, locked: boolean) => {
    draftSubmissionLocksRef.current = { ...draftSubmissionLocksRef.current, [chatId]: locked };
    setDraftSubmissionLocks(draftSubmissionLocksRef.current);
  }, []);
  const annotationBusy = Boolean(imageEditor?.owner === draftKey || attachmentDraft.items.some(file => file.edit?.state === "uploading" || file.restoring));
  useEffect(() => {
    if (imageEditor && imageEditor.owner !== draftKey) {
      attachmentDraft.cancelEdit(imageEditor.owner, imageEditor.id); setImageEditor(null);
    }
  }, [draftKey, imageEditor, attachmentDraft.cancelEdit]);
  const filePickerRef = useRef<HTMLInputElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const composerControlRef = useRef<TaskChatComposerHandle | null>(null);
  const attachmentIds = attachmentDraft.items.flatMap(file => file.state === "ready" ? [file.id] : []);
  const attachmentsIncomplete = attachmentDraft.items.some(file => file.state !== "ready");
  const selectedModalities = runtime?.models.find(model => model.id === runtime.selected.modelId)?.inputModalities;
  const imageCapabilityMissing = attachmentDraft.items.some(file => file.view?.kind === "image") && !selectedModalities?.includes("image");
  const fileCapabilityMissing=attachmentDraft.items.some(file=>file.view?.kind!=='image') && runtime?.providers.find(row=>row.providerId===runtime.effectiveProvider)?.capabilities.fileMetadata===false;
  const pendingDelivery = selectedChatId ? pendingDeliveries[selectedChatId] || null : pendingNewChatDelivery;
  const sending = pendingDelivery?.status === "sending";
  const historyCheckAvailable = Boolean(selectedChatId && pendingDelivery?.status === "delivery_unknown" && ordinaryTextDelivery(pendingDelivery));
  // A result belongs to one exact message; it is never shown for another delivery.
  const deliveryCheck = selectedChatId && pendingDelivery && deliveryChecks[selectedChatId]?.clientMessageId === pendingDelivery.clientMessageId ? deliveryChecks[selectedChatId] : null;

  const updateDraftForChat = useCallback((chatId: string | null, value: SetStateAction<string>) => {
    const key = chatId || newDraftIdRef.current;
    draftRevisionsRef.current[key] = (draftRevisionsRef.current[key] || 0) + 1;
    const current = draftsByChatRef.current[key] || "";
    const nextValue = typeof value === "function" ? value(current) : value;
    const next = { ...draftsByChatRef.current };
    if (nextValue) next[key] = nextValue;
    else delete next[key];
    draftsByChatRef.current = next;
    setDraftsByChat(next);
  }, []);

  const setDraft = useCallback((value: SetStateAction<string>) => {
    if (!selectedChatIdRef.current) {
      newChatDraftActiveRef.current = true;
      const id = newDraftIdRef.current;
      setNewDraftIds(ids => ids.includes(id) ? ids : [...ids,id]);
    }
    updateDraftForChat(selectedChatIdRef.current, value);
  }, [updateDraftForChat]);

  const setPendingForChat = useCallback((chatId: string, value: PendingDelivery | null) => {
    const next = { ...pendingDeliveriesRef.current };
    if (value) next[chatId] = value;
    else delete next[chatId];
    pendingDeliveriesRef.current = next;
    setPendingDeliveries(next);
    saveSessionRef.current();
  }, []);
  const clearDeliveredAttachments = attachmentDraft.clear;
  const confirmPendingDelivery = useCallback((delivery: PendingDelivery) => {
    const { chatId, clientMessageId } = delivery;
    if (pendingDeliveriesRef.current[chatId]?.clientMessageId !== clientMessageId) return;
    setPendingForChat(chatId, null);
    clearDeliveredAttachments(chatId, delivery.attachments);
    updateDraftForChat(chatId, current => current.trim() === delivery.text ? "" : current);
    setError(current => current?.source === "turn" && current.chatId === chatId ? null : current);
  }, [setPendingForChat, clearDeliveredAttachments, updateDraftForChat]);

  saveSessionRef.current = () => {
    if(!sessionLoadedRef.current)return;
    writeDraftSession({version:1,workspaceModes:workspaceModesRef.current,factorySelections:factorySelectionsRef.current,providerSelections:providerSelectionsRef.current,drafts:draftsByChatRef.current,revisions:draftRevisionsRef.current,creationIds:creationIdsRef.current,newDraftId:newDraftIdRef.current,pending:pendingDeliveriesRef.current,pendingNew:pendingNewChatDeliveriesRef.current});
  };
  useEffect(() => {
    const saved=readDraftSession();
    if(saved) {
      setWorkspaceModes(saved.workspaceModes || {});
      providerSelectionsRef.current=saved.providerSelections || {};setProviderSelections(providerSelectionsRef.current);
      factorySelectionsRef.current=saved.factorySelections || {};setFactorySelections(factorySelectionsRef.current);
      draftsByChatRef.current=saved.drafts;setDraftsByChat(saved.drafts);
      draftRevisionsRef.current=saved.revisions;creationIdsRef.current=saved.creationIds;
      pendingDeliveriesRef.current=saved.pending as Record<string,PendingDelivery>;setPendingDeliveries(pendingDeliveriesRef.current);
      pendingNewChatDeliveriesRef.current=saved.pendingNew as Record<string,PendingNewChatDelivery>;setPendingNewChatDeliveries(pendingNewChatDeliveriesRef.current);
      const ids=[...new Set([...Object.keys(saved.drafts).filter(id=>!id.startsWith("chat_") && saved.drafts[id]),...Object.keys(saved.pendingNew)])];
      setNewDraftIds(ids);
      if(!new URLSearchParams(window.location.search).has("chat") && ids.includes(saved.newDraftId)) {
        newDraftIdRef.current=saved.newDraftId;setNewDraftId(saved.newDraftId);newChatDraftActiveRef.current=true;
      }
    }
    sessionLoadedRef.current=true;
    const save=()=>saveSessionRef.current();window.addEventListener("pagehide",save);
    return ()=>{save();window.removeEventListener("pagehide",save);};
  },[]);
  useEffect(()=>saveSessionRef.current(),[draftsByChat,newDraftId,pendingDeliveries,pendingNewChatDeliveries,workspaceModes,providerSelections,factorySelections]);

  const selectedSummary = useMemo(
    () => threads.find((thread) => thread.chatId === selectedChatId) || null,
    [selectedChatId, threads],
  );

  const refreshRuntime = useCallback(async () => {
    if (!initialRouteReadyRef.current) return;
    const chatId = selectedChatIdRef.current,draftId=newDraftIdRef.current,selection=chatId?undefined:providerSelectionsRef.current[draftId],sequence=++runtimeRequest.current;
    const query=new URLSearchParams(chatId?{chatId}:selection?Object.fromEntries(Object.entries(selection).filter(([,value])=>value!==undefined)) as Record<string,string>:{});
    const response = await api<RuntimeStatus>(`/api/codex-chat/v1/runtime${query.size?'?'+query:''}`);
    if (sequence===runtimeRequest.current && selectedChatIdRef.current === chatId && (chatId || newDraftIdRef.current===draftId && JSON.stringify(providerSelectionsRef.current[draftId])===JSON.stringify(selection))) { setRuntime(response.data); setRuntimeScope(chatId?`chat:${chatId}`:`draft:${draftId}:${JSON.stringify(selection || null)}`); }
    return response.data;
  }, []);
  const providerSelectionKey=selectedChatId?'':JSON.stringify(providerSelections[newDraftId] || null);
  const runtimeCurrent=runtimeScope===(selectedChatId?`chat:${selectedChatId}`:`draft:${newDraftId}:${providerSelectionKey}`);
  useEffect(() => {
    if (!initialRouteReady) return;
    setRuntime(current=>{const selection=selectedChatId?null:providerSelectionsRef.current[newDraftIdRef.current];return selection && current && (current.connectorId || 'codex')===selection.connectorId?{...current,availability:'degraded',selected:{...current.selected,...(selection.modelId?{modelId:selection.modelId}:{}),...(selection.effortId?{effortId:selection.effortId}:{}),...(selection.serviceTierId?{serviceTierId:selection.serviceTierId}:{})}}:null;});
    void refreshRuntime().catch(() => { /* Existing runtime health polling will retry without changing this thread's provider. */ });
  }, [initialRouteReady,selectedChatId,newDraftId,providerSelectionKey, refreshRuntime]);

  const refreshThreads = useCallback(async () => {
    if (activeGroup !== activeGroupRef.current || showArchived !== archiveViewRef.current) return [];
    const requestedGroup = activeGroup;
    const requestVersion = ++listRequestVersion.current;
    const interactionId = crypto.randomUUID();
    const startedAt = Date.now();
    reportControlCenterUiActivity({ event: "thread_list_started", interactionId, source: "thread_list", durationMs: 0, group: requestedGroup, view: "current" });
    setListLoading(true);
    setListError(null);
    try {
      const page = await loadThreadPage(requestedGroup, { search: debouncedSearch, archived: showArchived });
      if (requestVersion !== listRequestVersion.current) return [];
      const groupRows = page.data.filter((thread) => thread.group === requestedGroup);
      setThreads((current) => [...current.filter((thread) => thread.group !== requestedGroup), ...groupRows]);
      setNextCursorByGroup((current) => ({ ...current, [requestedGroup]: page.nextCursor }));
      if (requestedGroup === "voice_work") setVoiceSync(page.sync);
      reportControlCenterUiActivity({ event: "thread_list_first_page_loaded", interactionId, source: "thread_list", durationMs: Date.now() - startedAt, group: requestedGroup, view: "current", count: Math.min(50, groupRows.length) });
      if (activeGroupRef.current !== requestedGroup) return groupRows;
      setSelectedChatId((current) => {
        if (requestedGroup === "my_chats" && (newChatDraftActiveRef.current || pendingNewChatDeliveryRef.current)) return null;
        const requested = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("chat") : null;
        const next = requested || [current, selectedByGroupRef.current[requestedGroup], groupRows[0]?.chatId]
          .find((candidate) => candidate && groupRows.some((thread) => thread.chatId === candidate)) || null;
        selectedByGroupRef.current[requestedGroup] = next;
        return next;
      });
      return groupRows;
    } catch (cause) {
      if (requestVersion !== listRequestVersion.current) return [];
      setListError(cause instanceof ControlCenterRequestError ? cause.message : "Task Chat list could not load.");
      reportControlCenterUiActivity({ event: "thread_list_page_failed", interactionId, source: "thread_list", durationMs: Date.now() - startedAt, group: requestedGroup, view: "current", errorCode: requestErrorCode(cause) });
      throw cause;
    } finally {
      if (requestVersion === listRequestVersion.current) {
        setListLoading(false);
        if (activeGroupRef.current === requestedGroup) setInitialRouteReady(true);
      }
    }
  }, [activeGroup, debouncedSearch, showArchived]);
  const refreshCurrentListRef = useRef(refreshThreads);
  refreshCurrentListRef.current = refreshThreads;

  const activityDetailRefreshRef = useRef<(chatId:string)=>Promise<unknown>>(async()=>{});
  useEffect(() => {
    let stopped=false,cursor=0,refreshing=false;
    let timer:ReturnType<typeof setTimeout>|undefined;
    let stream:EventSource|null=null;
    const controller=new AbortController();
    const pending=new Set<string>();let pendingCursor=0;
    const update=async(data:{cursor:number;changed:string[];admissionEnabled?:boolean;capacity?:number;counts?:{active:number;queued:number;waitingForOperator:number;unknown:number}})=>{
      if(stopped)return;
      if(typeof data.admissionEnabled==="boolean")setAdmissionPaused(!data.admissionEnabled);
      if(Number.isSafeInteger(data.capacity) && Number(data.capacity)>0 && data.counts && ['active','queued','waitingForOperator','unknown'].every(key=>Number.isSafeInteger(data.counts?.[key as keyof typeof data.counts]) && Number(data.counts?.[key as keyof typeof data.counts])>=0))setAdmissionCounts({capacity:data.capacity!,...data.counts});
      if(Array.isArray(data.changed))for(const chatId of data.changed)if(typeof chatId==='string')pending.add(chatId);
      if(Number.isSafeInteger(data.cursor))pendingCursor=data.cursor;
      if(refreshing)return;
      refreshing=true;
      try {
        do {
          const changed=[...pending],nextCursor=pendingCursor;pending.clear();
          try {
            if(changed.length) {
              await refreshCurrentListRef.current();
              const selected=selectedChatIdRef.current;
              // Let the initial open finish: a background refresh must not abort
              // the metadata request that is about to load history and its stream.
              if(selected && changed.includes(selected)
                && detailRequestRef.current?.chatId !== selected
                && historyRequestRef.current?.chatId !== selected) await activityDetailRefreshRef.current(selected);
            }
            cursor=nextCursor;
          } catch(error){for(const id of changed)pending.add(id);throw error;}
        } while(!stopped && pending.size);
      } finally {refreshing=false;}
    };
    const poll=async()=>{
      try {const response=await api<{cursor:number;changed:string[]}>(`/api/codex-chat/v1/activity?after=${cursor}`,{signal:controller.signal});await update(response.data);}
      catch {/* Selected history keeps its independent reconnect controls. */}
      finally {if(!stopped && !stream)timer=setTimeout(poll,document.hidden?15_000:3_000);}
    };
    const connect=()=>{
      clearTimeout(timer);stream?.close();stream=null;
      if(stopped)return;
      if(document.hidden || typeof EventSource==='undefined'){timer=setTimeout(poll,1_000);return;}
      const source=new EventSource(`/api/codex-chat/v1/activity/stream?after=${cursor}`);stream=source;
      source.addEventListener('activity',event=>{try{void update(JSON.parse((event as MessageEvent).data)).catch(()=>{});}catch{}});
      source.onerror=()=>{source.close();if(stream===source){stream=null;timer=setTimeout(poll,1_000);}};
    };
    connect();document.addEventListener('visibilitychange',connect);window.addEventListener('online',connect);
    return ()=>{stopped=true;clearTimeout(timer);controller.abort();stream?.close();document.removeEventListener('visibilitychange',connect);window.removeEventListener('online',connect);};
  }, []);

  const loadMoreThreads = useCallback(async () => {
    const group = activeGroupRef.current;
    const cursor = nextCursorByGroup[group];
    if (!cursor || listLoading || listPageLoading) return;
    setListPageLoading(true);
    setListError(null);
    try {
      const version = listRequestVersion.current;
      const page = await loadThreadPage(group, { cursor, search: debouncedSearch, archived: archiveViewRef.current });
      if (version !== listRequestVersion.current) return;
      setThreads((current) => {
        const ids = new Set(current.map((row) => row.chatId));
        return [...current, ...page.data.filter((row) => !ids.has(row.chatId))];
      });
      setNextCursorByGroup((current) => ({ ...current, [group]: page.nextCursor }));
      if (group === "voice_work") setVoiceSync(page.sync);
    } catch (cause) {
      setListError(cause instanceof ControlCenterRequestError ? cause.message : "More chats could not load.");
    } finally {
      setListPageLoading(false);
    }
  }, [debouncedSearch, listLoading, listPageLoading, nextCursorByGroup]);

  const completeNavigation = useCallback((
    context: TaskChatNavigationContext | null,
    event: "history_loaded" | "history_failed",
    options: { stage: "navigation" | "metadata" | "history"; durationMs: number; errorCode?: string; metrics?: Record<string, number> },
  ) => {
    if (!context || completedInteractionsRef.current.has(context.interactionId)) return;
    if (completedInteractionsRef.current.size >= 500) completedInteractionsRef.current.clear();
    completedInteractionsRef.current.add(context.interactionId);
    reportTaskChatUiActivity(context, event, options);
  }, []);

  const beginNavigation = useCallback((
    chatId: string,
    source: TaskChatUiActivitySource,
    options: { selected?: boolean; context?: TaskChatNavigationContext | null } = {},
  ) => {
    navigationEpochRef.current += 1;
    const context = options.context || createTaskChatNavigation(chatId, source);
    const previous = navigationRef.current;
    if (previous && previous.interactionId !== context.interactionId) {
      completeNavigation(previous, "history_failed", {
        stage: "navigation",
        durationMs: Math.max(0, Date.now() - previous.startedAt),
        errorCode: "navigation_superseded",
      });
    }
    navigationRef.current = context;
    if (options.selected) reportTaskChatUiActivity(context, "thread_selected", { stage: "navigation", durationMs: 0 });
    if (!options.context) reportTaskChatUiActivity(context, "navigation_started", { stage: "navigation", durationMs: 0 });
    return context;
  }, [completeNavigation]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const group: ChatGroup = params.get("group") === "voice_work" ? "voice_work" : "my_chats";
    const requested = params.get("chat");
    setActiveGroup(group);
    if (requested) {
      selectedByGroupRef.current[group] = requested;
      beginNavigation(requested, "direct_link", { context: consumeTaskChatHandoff(requested) });
      setSelectedChatId(requested);
    }
    // A bare link can select the first saved chat once its group has loaded.
    if (requested || (group === "my_chats" && newChatDraftActiveRef.current)) setInitialRouteReady(true);
  }, [beginNavigation]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    const sentinel = listSentinelRef.current;
    if (!sentinel || !nextCursorByGroup[activeGroup]) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void loadMoreThreads();
    }, { rootMargin: "160px" });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [activeGroup, loadMoreThreads, nextCursorByGroup]);

  useEffect(() => {
    if (activeGroup !== "voice_work") return;
    let stopped = false;
    let timer: number | null = null;
    const schedule = () => {
      timer = window.setTimeout(async () => {
        if (!stopped && document.visibilityState === "visible") await refreshThreads().catch(() => undefined);
        if (!stopped) schedule();
      }, VOICE_LIST_REFRESH_MS);
    };
    schedule();
    return () => {
      stopped = true;
      if (timer != null) window.clearTimeout(timer);
    };
  }, [activeGroup, refreshThreads]);

  useEffect(() => {
    if (activeGroup !== "voice_work" || voiceSync?.state !== "refreshing") return;
    const timer = window.setTimeout(() => void refreshThreads().catch(() => undefined), 1_000);
    return () => window.clearTimeout(timer);
  }, [activeGroup, refreshThreads, voiceSync?.state]);

  const loadThreadDetail = useCallback(async (chatId: string) => {
    detailRequestRef.current?.controller.abort();
    const token = Symbol(chatId);
    const controller = new AbortController();
    detailRequestRef.current = { chatId, token, controller };
    if (selectedChatIdRef.current === chatId) setDetailLoading(true);
    try {
      const response = await api<ThreadDetail>(
        `/api/codex-chat/v1/threads/${encodeURIComponent(chatId)}`,
        { signal: controller.signal },
        { timeoutMs: HISTORY_TIMEOUT_MS },
      );
      if (detailRequestRef.current?.token === token && selectedChatIdRef.current === chatId) {
        const route = conversationRouteRef.current;
        const revision = response.data.conversation?.revision || 1;
        if (route?.chatId === chatId && route.revision !== revision) {
          olderRequestRef.current?.abort();
          olderRequestRef.current = null;
          expandedHistoryRef.current = false;
          setOlderCursor(null); setOlderError(null); setOlderLoading(false);
          setRuntime(null);
          void refreshRuntime().catch(()=>{});
        }
        conversationRouteRef.current = {chatId,revision};
        setDetail(response.data);
        setError((currentError) => currentError?.source === "history" ? null : currentError);
      }
      return response.data;
    } finally {
      if (detailRequestRef.current?.token === token) {
        detailRequestRef.current = null;
        if (selectedChatIdRef.current === chatId) setDetailLoading(false);
      }
    }
  }, [refreshRuntime]);
  activityDetailRefreshRef.current = loadThreadDetail;

  const loadThreadHistory = useCallback((
    chatId: string,
    threadDetail: ThreadDetail,
    context: TaskChatNavigationContext | null = null,
  ) => {
    const existing = historyLoadPromises.current.get(chatId);
    if (existing) return existing;
    const operation = (async () => {
    historyRequestRef.current?.controller.abort();
    const token = Symbol(chatId);
    const controller = new AbortController();
    historyRequestRef.current = { chatId, token, controller };
    if (selectedChatIdRef.current === chatId) {
      setHistoryState("loading");
      setHistoryError(null);
      setHistoryIssue(null);
    }
    let metrics: Record<string, number> = {};
    const slowTimer = window.setTimeout(() => {
      if (historyRequestRef.current?.token === token && selectedChatIdRef.current === chatId) setHistoryState("slow");
    }, HISTORY_SLOW_MS);
    try {
      const historyPage = (await api<TurnPage>(
        `/api/codex-chat/v1/threads/${encodeURIComponent(chatId)}/history?limit=20`,
        { signal: controller.signal },
        { timeoutMs: HISTORY_TIMEOUT_MS, maxBodyBytes: 256 * 1024, onMetrics: value => { metrics = value; } },
      )).data;
      const rows = historyPage.data;
      if (historyRequestRef.current?.token !== token) return false;
      if (selectedChatIdRef.current === chatId) {
        loadedHistoryChatRef.current = chatId;
        setTurns(current => rows.reduce(upsertTurn, current));
        if (!expandedHistoryRef.current) setOlderCursor(historyPage.olderCursor || null);
        setHistoryHasImages(current => current || historyPage.hasImageInputs === true || historyPage.imageInputsState === "present");
        setHistoryState("ready");
        setHistoryError(historyPage.recovery ? "Showing the saved conversation. The latest session history could not be verified." : null);
        setHistoryIssue(null);
        setError((currentError) => currentError?.source === "history" ? null : currentError);
      }
      const pending = pendingDeliveriesRef.current[chatId];
      if (pending && rows.some((turn) => turn.clientMessageId === pending.clientMessageId)) {
        confirmPendingDelivery(pending);
      }
      const renderStarted = performance.now();
      requestAnimationFrame(() => {
        if (selectedChatIdRef.current === chatId) completeNavigation(context, "history_loaded", {
          stage: "history", durationMs: context ? Math.max(0, Date.now() - context.startedAt) : 0,
          metrics: { ...metrics, renderMs: performance.now() - renderStarted },
        });
      });
      return true;
    } catch (cause) {
      if (historyRequestRef.current?.token !== token) return false;
      const code = requestErrorCode(cause);
      if (selectedChatIdRef.current === chatId) {
        setHistoryState("error");
        const requestError = cause instanceof ControlCenterRequestError ? cause : null;
        const missing = code === "native_thread_missing";
        setHistoryIssue({ code, retryable: requestError?.retryable ?? true, replacementAllowed: requestError?.details?.replacementAllowed === true });
        setHistoryError(missing
          ? "The original thread was not found in the selected storage. The chat record has been preserved."
          : code === "request_timeout" || code === "history_timeout"
            ? "History took too long to load. The thread is safe; retry when the connection is ready."
            : requestError?.message || "History could not load. Retry without leaving this thread.");
      }
      completeNavigation(context, "history_failed", {
        stage: "history",
        durationMs: context ? Math.max(0, Date.now() - context.startedAt) : 0,
        errorCode: code,
      });
      return false;
    } finally {
      window.clearTimeout(slowTimer);
      if (historyRequestRef.current?.token === token) historyRequestRef.current = null;
    }
    })();
    historyLoadPromises.current.set(chatId, operation);
    void operation.finally(() => { if (historyLoadPromises.current.get(chatId) === operation) historyLoadPromises.current.delete(chatId); }).catch(() => undefined);
    return operation;
  }, [completeNavigation, confirmPendingDelivery]);

  const loadOlderHistory = async () => {
    const chatId = selectedChatIdRef.current;
    if (!chatId || !olderCursor || olderRequestRef.current) return;
    const controller = new AbortController();
    olderRequestRef.current = controller;
    setOlderLoading(true);
    setOlderError(null);
    try {
      const page = (await api<TurnPage>(`/api/codex-chat/v1/threads/${encodeURIComponent(chatId)}/history?limit=20&cursor=${encodeURIComponent(olderCursor)}`, { signal: controller.signal }, { timeoutMs: HISTORY_TIMEOUT_MS, maxBodyBytes: 256 * 1024 })).data;
      if (controller.signal.aborted || selectedChatIdRef.current !== chatId) return;
      preservePosition();
      expandedHistoryRef.current = true;
      setTurns(current => current.reduce(upsertTurn, page.data));
      setOlderCursor(page.olderCursor || null);
    } catch (cause) {
      if (!controller.signal.aborted && selectedChatIdRef.current === chatId) setOlderError(cause instanceof Error ? cause.message : "Earlier messages could not load. Retry below.");
    } finally {
      if (olderRequestRef.current === controller) { olderRequestRef.current = null; setOlderLoading(false); }
    }
  };

  useEffect(() => {
    let cancelled = false;
    let retryTimer: number | null = null;
    let attempt = 0;
    let firstAttempt = true;

    const load = async () => {
      try {
        await checkControlCenterHealth();
        if (cancelled) return;
        // Health can settle after a deep link or a tab change. Refresh the list now on screen.
        await Promise.all([refreshRuntime(), refreshCurrentListRef.current()]);
        if (!cancelled) setError((current) => current?.source === "bootstrap" ? null : current);
      } catch (cause) {
        if (cancelled) return;
        setError(failure(cause, "Task Chat could not load.", "bootstrap"));
        const schedule = [1_000, 2_000, 5_000, 10_000, 30_000];
        const base = schedule[Math.min(attempt, schedule.length - 1)];
        const delay = Math.round(base * (0.8 + Math.random() * 0.4));
        attempt += 1;
        retryTimer = window.setTimeout(() => void load(), delay);
      } finally {
        if (!cancelled && firstAttempt) {
          firstAttempt = false;
          setLoading(false);
        }
      }
    };

    void load();
    return () => {
      cancelled = true;
      if (retryTimer != null) window.clearTimeout(retryTimer);
    };
  }, [refreshRuntime]);

  useEffect(() => {
    if (!listRefreshMountedRef.current) {
      listRefreshMountedRef.current = true;
      return;
    }
    void refreshThreads().catch(() => undefined);
  }, [activeGroup, debouncedSearch, refreshThreads]);

  useEffect(() => {
    const SpeechRecognition = (window as SpeechWindow).SpeechRecognition || (window as SpeechWindow).webkitSpeechRecognition;
    setDictationSupported(Boolean(SpeechRecognition));
    return () => recognitionRef.current?.stop();
  }, []);

  useEffect(() => {
    const synchronizeDictationLanguage = () => setDictationLanguage(readStoredDictationLanguage());
    synchronizeDictationLanguage();
    window.addEventListener("storage", synchronizeDictationLanguage);
    window.addEventListener(DICTATION_LANGUAGE_CHANGED_EVENT, synchronizeDictationLanguage);
    return () => {
      window.removeEventListener("storage", synchronizeDictationLanguage);
      window.removeEventListener(DICTATION_LANGUAGE_CHANGED_EVENT, synchronizeDictationLanguage);
    };
  }, []);

  useEffect(() => {
    if (displayedChatIdRef.current === selectedChatId) return;
    displayedChatIdRef.current = selectedChatId;
    loadedHistoryChatRef.current = null;
    detailRequestRef.current?.controller.abort();
    historyRequestRef.current?.controller.abort();
    historyLoadPromises.current.clear();
    olderRequestRef.current?.abort();
    olderRequestRef.current = null;
    expandedHistoryRef.current = false;
    setOlderCursor(null);
    setOlderLoading(false);
    setOlderError(null);
    setDetail(null);
    setTurns([]);
    setDetailLoading(Boolean(selectedChatId));
    setHistoryState(selectedChatId ? "loading" : "idle");
    setHistoryHasImages(false);
    setHistoryError(null);
    setHistoryIssue(null);
    setConnection(selectedChatId ? "connecting" : "idle");
  }, [selectedChatId]);

  useEffect(() => {
    if (!selectedChatId) {
      setDetail(null);
      setTurns([]);
      setConnection("idle");
      return;
    }
    let cancelled = false;
    let source: EventSource | null = null;
    let retryTimer: number | null = null;
    let retryAttempt = 0;
    let streamUrl = "";
    const existingContext = navigationRef.current?.chatId === selectedChatId ? navigationRef.current : null;
    const requested = new URLSearchParams(window.location.search).get("chat");
    const context = existingContext || beginNavigation(selectedChatId, requested === selectedChatId ? "direct_link" : "group_restore");

    setConnection("connecting");

    let reloadPending = false, reloadAgain = false;
    let reloadTimer: number | null = null;
    const reload = async () => {
      if (cancelled) return;
      if (reloadPending) { reloadAgain = true; return; }
      if (historyRequestRef.current?.chatId === selectedChatId || detailRequestRef.current?.chatId === selectedChatId) {
        if (reloadTimer == null) reloadTimer = window.setTimeout(() => { reloadTimer = null; void reload(); }, 250);
        return;
      }
      reloadPending = true;
      try {
        const nextDetail = await loadThreadDetail(selectedChatId);
        if (!cancelled) await loadThreadHistory(selectedChatId, nextDetail);
      } catch (cause) {
        if (!cancelled) {
          setError(failure(cause, "Chat history could not be synchronized.", "history"));
        }
      } finally {
        reloadPending = false;
        if (reloadAgain && !cancelled) { reloadAgain = false; window.setTimeout(() => void reload(), 250); }
      }
    };

    const event = (message: MessageEvent<string>) => {
      let payload: ChatEvent;
      try { payload = JSON.parse(message.data) as ChatEvent; } catch { return; }
      if (message.type === "connection.ready") {
        retryAttempt = 0;
        setConnection("ready");
      }
      if (message.type === "stream.reset" || message.type === "history.changed") void reload();
      if (message.type === "goal.updated" || message.type === "connection.ready") setGoalRevision(value => value + 1);
      if (message.type === "message.delta") setTurns((rows) => appendDelta(rows, payload));
      if (message.type === "turn.started" || message.type === "turn.completed" || message.type === "turn.interrupted" || message.type === "turn.failed") {
        const turn = payload.payload.turn as TurnView | undefined;
        if (turn) setTurns((rows) => upsertTurn(rows, turn));
        if (!turn || message.type !== "turn.started") {
          void refreshThreads();
          window.setTimeout(() => void reload(), 150);
        }
      }
      if (message.type === "item.started" || message.type === "item.completed") {
        const item = payload.payload.item as ChatItemView | undefined;
        if (item && payload.turnId) setTurns((rows) => upsertItem(rows, payload.turnId || "", item));
      }
      if (message.type === "message.completed") void reload();
      if (message.type === "thread.archived" || message.type === "thread.unarchived") { void reload(); void refreshThreads(); }
      if (message.type === "thread.updated") {
        const thread = payload.payload.thread as ThreadSummary | undefined;
        if (thread) {
          setThreads((rows) => rows.some((row) => row.chatId === thread.chatId)
            ? rows.map((row) => row.chatId === thread.chatId ? thread : row)
            : [thread, ...rows]);
          setDetail((current) => current && current.thread.chatId === thread.chatId ? { ...current, thread } : current);
        }
      }
    };

    const attachStream = (streamUrl: string) => {
      source?.close();
      source = new EventSource(`${streamUrl}${streamUrl.includes("?") ? "&" : "?"}view=compact`);
      source.onopen = () => {
        if (!cancelled) setConnection("connecting");
      };
      for (const name of [
        "connection.ready", "stream.reset", "history.changed", "thread.updated", "thread.archived", "thread.unarchived", "turn.started", "turn.completed", "turn.interrupted", "turn.failed",
        "message.delta", "message.completed", "item.started", "item.completed", "goal.updated",
      ]) source.addEventListener(name, event as EventListener);
      source.onerror = () => {
        if (cancelled) return;
        source?.close();
        setConnection("reconnecting");
        scheduleReconnect();
      };
    };

    const scheduleReconnect = () => {
      if (cancelled || retryTimer != null) return;
      const schedule = [1_000, 2_000, 5_000, 10_000, 30_000];
      const base = schedule[Math.min(retryAttempt, schedule.length - 1)];
      const delay = Math.round(base * (0.8 + Math.random() * 0.4));
      retryAttempt += 1;
      retryTimer = window.setTimeout(() => {
        retryTimer = null;
        if (streamUrl) attachStream(streamUrl);
      }, delay);
    };

    const connect = async () => {
      try {
        const nextDetail = await loadThreadDetail(selectedChatId);
        if (cancelled) return;
        streamUrl = nextDetail.streamUrl;
        attachStream(streamUrl);
        void loadThreadHistory(selectedChatId, nextDetail, context);
      } catch (cause) {
        if (cancelled) return;
        setConnection("reconnecting");
        setError(failure(cause, "Chat history could not load.", "history"));
        setHistoryState("error");
        const code = requestErrorCode(cause);
        const requestError = cause instanceof ControlCenterRequestError ? cause : null;
        setHistoryIssue({ code, retryable: requestError?.retryable ?? true, replacementAllowed: requestError?.details?.replacementAllowed === true });
        setHistoryError(code === "native_thread_missing"
          ? "This chat is no longer available in the selected runtime. It may have been created before the runtime restarted."
          : code === "request_timeout" || code === "history_timeout"
            ? "The thread took too long to open. Retry when the connection is ready."
            : "The thread could not be opened. Retry without leaving Task Chat.");
        completeNavigation(context, "history_failed", {
          stage: "metadata",
          durationMs: Math.max(0, Date.now() - context.startedAt),
          errorCode: requestErrorCode(cause),
        });
      }
    };

    void connect();
    return () => {
      cancelled = true;
      if (retryTimer != null) window.clearTimeout(retryTimer);
      if (reloadTimer != null) window.clearTimeout(reloadTimer);
      source?.close();
    };
  }, [beginNavigation, completeNavigation, loadThreadDetail, loadThreadHistory, refreshThreads, selectedChatId, streamRevision]);

  const selectionChanging = displayedChatIdRef.current !== selectedChatId;
  // Keep the focused editor usable while the same chat refreshes. Sending still requires ready history.
  const composerHistoryAvailable = !selectedChatId || historyState === "ready" ||
    (loadedHistoryChatRef.current === selectedChatId && (historyState === "loading" || historyState === "slow"));
  const displayedTurns = selectionChanging ? [] : turns;
  const visibleThreads = useMemo(() => threads.filter((thread) => thread.group === activeGroup && thread.archived === showArchived), [activeGroup, threads, showArchived]);

  const displayedDetail = selectionChanging ? null : detail;
  const pendingBudget = pendingDelivery && !pendingDelivery.attachments?.length &&
    ["goal_budget", "delivery_budget"].includes(parseBudgetIntent(pendingDelivery.text).kind);
  const checkEarlierSession = pendingDelivery && "chatId" in pendingDelivery &&
    displayedDetail?.thread.chatId === pendingDelivery.chatId &&
    (displayedDetail.conversation?.revision ?? 1) !== (pendingDelivery.expectedConversationRevision ?? 1) && !pendingBudget;
  function routeMarkersBetween(after:number,through:number) {
    return displayedDetail?.conversation?.segments?.filter(row=>row.revision>1 && row.revision>after && row.revision<=through).map(row=>
      <p className="executor-marker" key={row.revision}>Switched to {PROVIDER_LABELS[row.connectorId]} · {row.transport} · {row.modelId}
        {row.waiting && row.revision===displayedDetail.conversation?.revision?' · Waiting for first message':''}</p>);
  }
  // A message waiting for a free slot keeps the chat busy, so the next one queues behind it.
  const hasActiveTurn = Boolean(displayedDetail?.activeTurnId || displayedDetail?.controls || displayedDetail?.thread.status === "active") || Boolean(displayedDetail?.queued?.some(row => row.state === "queued" || row.state === "dispatching")) || displayedTurns.some((turn) => turn.status === "queued" || turn.status === "in_progress" || turn.status === "waiting_for_approval" || turn.status === "waiting_for_input");
  const workingLabel = displayedTurns.some(turn => turn.status === "waiting_for_approval" || turn.status === "waiting_for_input") ? null
    : displayedTurns.some(turn => turn.status === "in_progress") ? "Pritha is working"
    : displayedTurns.some(turn => turn.status === "queued") ? "In queue" : null;
  const displayedThread = displayedDetail?.thread || selectedSummary;
  const effectiveProvider = runtime?.providers.find((provider) => provider.providerId === (displayedThread?.runtime.providerId || runtime.effectiveProvider));
  const factoryCreationAvailable=Boolean(runtime?.connectorId && runtime.effectiveProtocol!=='chat_completions' && (runtime.connectorId==='codex' ? effectiveProvider?.capabilities.factoryTools===true : effectiveProvider?.capabilities.commandApprovals===true));
  const factoryCreationUnavailable=Boolean(!selectedChatId && factorySelections[newDraftId]?.createNew && !factoryCreationAvailable);
  const visibleError = error && (error.chatId == null || error.chatId === selectedChatId) ? error : null;
  const backendOffline = visibleError?.kind === "backend_offline";
  const threadUnavailable = Boolean(historyIssue && !historyIssue.retryable);
  const transcriptStale = backendOffline || connection === "reconnecting";
  const historyBusy = selectionChanging || detailLoading || historyState === "loading" || historyState === "slow";

  useEffect(() => {
    let cancelled = false;

    const sync = () => {
      const chatId = selectedChatIdRef.current;
      if (chatId && (detailRequestRef.current?.chatId === chatId || historyRequestRef.current?.chatId === chatId)) return;
      void (async () => {
        await checkControlCenterHealth();
        const shellRefresh = Promise.allSettled([refreshRuntime(), refreshThreads()]);
        if (chatId) {
          const nextDetail = await loadThreadDetail(chatId);
          await loadThreadHistory(chatId, nextDetail);
        }
        await shellRefresh;
        if (!cancelled && chatId && connectionRef.current === "reconnecting") setStreamRevision((current) => current + 1);
      })().catch((cause) => {
        if (!cancelled) setError(failure(cause, "Chat history could not be synchronized.", "history"));
      });
    };
    const onFocus = () => sync();
    const onOnline = () => sync();
    const onVisibility = () => {
      if (document.visibilityState === "visible") sync();
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [loadThreadDetail, loadThreadHistory, refreshRuntime, refreshThreads]);

  const retryNow = useCallback(async () => {
    const chatId = selectedChatIdRef.current, draftId = newDraftIdRef.current;
    let epoch = navigationEpochRef.current;
    const current = () => selectedChatIdRef.current === chatId && newDraftIdRef.current === draftId && navigationEpochRef.current === epoch;
    const restartStream = Boolean(chatId && connection !== "ready");
    setRecovering(true);
    setError(null);
    if (restartStream) setConnection("connecting");
    try {
      await checkControlCenterHealth();
      if (!current()) return;
      await refreshRuntime();
      if (!current()) return;
      if (chatId) {
        const context = beginNavigation(chatId, "retry");
        epoch = navigationEpochRef.current;
        const nextDetail = await loadThreadDetail(chatId);
        if (!current()) return;
        await loadThreadHistory(chatId, nextDetail, context);
        if (current() && restartStream) setStreamRevision((current) => current + 1);
      } else {
        await refreshThreads();
      }
    } catch (cause) {
      if (!current()) return;
      setConnection(chatId ? "reconnecting" : "idle");
      setError(failure(cause, "Task Chat could not reconnect.", "history", chatId));
    } finally {
      setRecovering(false);
    }
  }, [beginNavigation, connection, loadThreadDetail, loadThreadHistory, refreshRuntime, refreshThreads]);

  const openNewDraft = useCallback((id: string) => {
    navigationEpochRef.current += 1;
    newDraftIdRef.current = id;
    setNewDraftId(id);
    setNewDraftIds(ids => ids.includes(id) ? ids : [...ids,id]);
    newChatDraftActiveRef.current = true;
    setInitialRouteReady(true);
    selectedChatIdRef.current = null;
    selectedByGroupRef.current.my_chats = null;
    setActiveGroup("my_chats");
    navigationEpochRef.current += 1;
    setSelectedChatId(null);
    setRuntime(null);
    setDetail(null);
    setTurns([]);
    setHistoryState("idle");
    setError(null);
    setDrawerOpen(false);
    window.history.replaceState(null, "", "/task-chat?group=my_chats");
  }, []);
  const startNewDraft = useCallback(() => openNewDraft(`draft_${crypto.randomUUID()}`), [openNewDraft]);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("newProvider") !== "codex") return;
    const id = "draft_" + crypto.randomUUID();
    openNewDraft(id);
    providerSelectionsRef.current = { ...providerSelectionsRef.current, [id]: { connectorId: "codex" } };
    setProviderSelections(providerSelectionsRef.current);
  }, [openNewDraft]);

  const startReplacementDraft = useCallback(() => {
    const chatId = selectedChatIdRef.current;
    const pending = chatId ? pendingDeliveriesRef.current[chatId] : null;
    const replacementText = chatId ? draftsByChatRef.current[chatId] || pending?.text || "" : "";
    if (chatId) {
      updateDraftForChat(chatId, "");
      setPendingForChat(chatId, null);
    }
    startNewDraft();
    updateDraftForChat(null, replacementText);
  }, [setPendingForChat, startNewDraft, updateDraftForChat]);

  const backToThreadList = useCallback(() => {
    selectedByGroupRef.current[activeGroupRef.current] = null;
    navigationEpochRef.current += 1;
    setSelectedChatId(null);
    setDetail(null);
    setTurns([]);
    setHistoryState("idle");
    setHistoryIssue(null);
    setError(null);
    setDrawerOpen(true);
    window.history.replaceState(null, "", `/task-chat?group=${activeGroupRef.current}`);
  }, []);

  const continueInTaskChat = useCallback(async () => {
    if (!detail?.thread.taskLinks.length) return;
    const task = detail.thread.taskLinks.at(-1);
    if (!task) return;
    setRecovering(true);
    setError(null);
    try {
      const mode = "shared_thread" as const;
      const key = `${detail.thread.chatId}:${task.taskId}:${mode}`;
      const response = await api<ThreadDetail>(`/api/codex-chat/v1/threads/${encodeURIComponent(detail.thread.chatId)}/task-links`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": key },
        body: JSON.stringify({ taskId: task.taskId, mode }),
      });
      setDetail(response.data);
      setThreads((rows) => rows.map((row) => row.chatId === response.data.thread.chatId ? response.data.thread : row));
    } catch (cause) {
      setError(failure(cause, "This Voice task cannot be continued safely yet.", "mutation"));
    } finally {
      setRecovering(false);
    }
  }, [detail]);

  function switchGroup(group: ChatGroup) {
    if (group === activeGroup) return;
    navigationEpochRef.current += 1;
    selectedByGroupRef.current[activeGroup] = selectedChatId;
    setActiveGroup(group);
    const next = group === "my_chats" && (newChatDraftActiveRef.current || pendingNewChatDeliveryRef.current)
      ? null
      : selectedByGroupRef.current[group] || threads.find((thread) => thread.group === group)?.chatId || null;
    if (next) beginNavigation(next, "group_restore");
    setSelectedChatId(next);
    setDetail(null);
    setTurns([]);
    setSearch("");
    const params = new URLSearchParams(window.location.search);
    params.set("group", group);
    if (next) params.set("chat", next); else params.delete("chat");
    window.history.replaceState(null, "", `/task-chat?${params.toString()}`);
  }

  async function deliverMessage(delivery: PendingDelivery) {
    setError(null);
    const intent = parseBudgetIntent(delivery.text);
    const budgetCommand = (intent.kind === "goal_budget" || intent.kind === "delivery_budget") && !delivery.attachments?.length;
    try {
      if (intent.kind === "goal_budget" && budgetCommand) {
        const response = await api<ThreadGoalView>(`/api/codex-chat/v1/threads/${encodeURIComponent(delivery.chatId)}/goal/intent`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "Idempotency-Key": delivery.clientMessageId },
          body: JSON.stringify({ clientMessageId: delivery.clientMessageId, text: delivery.text }),
        }, { timeoutMs: TURN_START_TIMEOUT_MS });
        setPendingForChat(delivery.chatId, null);
        updateDraftForChat(delivery.chatId, (current) => current.trim() === delivery.text ? "" : current);
        setComposerNotice({ chatId: delivery.chatId, text: `Task budget updated: ${response.data.tokensUsed?.toLocaleString()} / ${response.data.tokenBudget?.toLocaleString()} tokens.${intent.resume ? " Continuation requested." : ""}` });
        setGoalRevision(value => value + 1);
        return;
      }
      if (intent.kind === "delivery_budget" && budgetCommand) {
        const response = await api<TaskDeliveryView>(`/api/codex-chat/v1/threads/${encodeURIComponent(delivery.chatId)}/delivery/intent`, {
          method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": delivery.clientMessageId },
          body: JSON.stringify({ clientMessageId: delivery.clientMessageId, text: delivery.text, ...(delivery.runId ? { runId: delivery.runId } : {}) }),
        }, { timeoutMs: TURN_START_TIMEOUT_MS });
        setPendingForChat(delivery.chatId, null);
        updateDraftForChat(delivery.chatId, current => current.trim() === delivery.text ? "" : current);
        const result = response.data.receipts.find(receipt => receipt.requestId === delivery.clientMessageId);
        setComposerNotice({ chatId: delivery.chatId, text: `Build ${response.data.agentName}: confirmed usage ${response.data.budget.tokensUsed.toLocaleString("en-US")} / ${response.data.budget.maxTokens.toLocaleString("en-US")} tokens. ${result?.status === "failed" || result?.status === "interrupted" ? "The saved action must be reconciled before continuing." : intent.resume ? "Continuation of this build has been requested." : "Budget reconciled; continuation is a separate action."}` });
        return;
      }
      const response = await api<AcceptedTurn>(`/api/codex-chat/v1/threads/${encodeURIComponent(delivery.chatId)}/turns`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": delivery.clientMessageId },
        body: JSON.stringify({ clientMessageId: delivery.clientMessageId, expectedConversationRevision: delivery.expectedConversationRevision, input: [{ type: "text", text: delivery.text }], ...(delivery.attachments?.length || delivery.modelId ? { attachments: delivery.attachments, settings: { modelId: delivery.modelId, effortId: delivery.effortId, serviceTierId: delivery.serviceTierId } } : {}) }),
      }, { timeoutMs: TURN_START_TIMEOUT_MS });
      setPendingForChat(delivery.chatId, null);
      attachmentDraft.clear(delivery.chatId, delivery.attachments);
      updateDraftForChat(delivery.chatId, (current) => current.trim() === delivery.text ? "" : current);
      const acceptedTurn = response.data.turn;
      if (acceptedTurn && selectedChatIdRef.current === delivery.chatId) setTurns((rows) => upsertTurn(rows, acceptedTurn));
      // Every task slot was busy: the message waits in this chat's queue and starts by itself.
      if (!acceptedTurn && selectedChatIdRef.current === delivery.chatId) void loadThreadDetail(delivery.chatId);
      void refreshThreads();
    } catch (cause) {
      const switchedDuringRetry = delivery.status === "delivery_unknown" && cause instanceof ControlCenterRequestError &&
        ["conversation_revision_conflict", "conversation_message_already_routed"].includes(cause.code);
      if (switchedDuringRetry || deliveryMayBeUnknown(cause) || (budgetCommand && cause instanceof ControlCenterRequestError && ["turn_active", "delivery_running", "delivery_unconfirmed"].includes(cause.code))) {
        const unknown = { ...delivery, status: "delivery_unknown" as const };
        setPendingForChat(delivery.chatId, unknown);
        setError({
          message: switchedDuringRetry ? "The executor changed. Check delivery in the original session." :
            budgetCommand ? "The budget change is unconfirmed. Check the same request before making another change." : "The connection ended before delivery could be confirmed. Check history before retrying the same message.",
          source: "turn",
          kind: cause instanceof ControlCenterRequestError && cause.kind !== "api" ? "backend_offline" : "turn_failed",
          chatId: delivery.chatId,
        });
      } else {
        setPendingForChat(delivery.chatId, null);
        setError(failure(cause, "Message could not be sent.", "turn", delivery.chatId));
      }
    }
  }

  async function deliverNewChatMessage(delivery: PendingNewChatDelivery) {
    setError(null);
    setPendingNewChatDelivery(delivery.draftId, { ...delivery, status: "sending" });
    try {
      const threadRequest = {
        clientThreadId: delivery.clientThreadId,
        source: "chat",
        ...(delivery.connectorId?{connectorId:delivery.connectorId}:{}),
        ...(delivery.transport?{transport:delivery.transport}:{}),
        ...(delivery.subject?{subject:delivery.subject}:{}),
        ...(delivery.factoryIntent?{factoryIntent:delivery.factoryIntent}:{}),
        ...(delivery.workspace ? {workspace:delivery.workspace} : {}),
      };
      const create = <T,>(body:object) => api<T>("/api/codex-chat/v1/threads", {
        method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": delivery.clientThreadId },
        body: JSON.stringify(body),
      }, { timeoutMs: TURN_START_TIMEOUT_MS });
      const initialTurn = {
        clientMessageId: delivery.clientMessageId,
        input: [{ type: "text", text: delivery.text }],
        ...(delivery.attachments?.length || delivery.modelId ? {attachments:delivery.attachments,settings:{modelId:delivery.modelId,effortId:delivery.effortId,serviceTierId:delivery.serviceTierId}} : {}),
      };
      let nextDetail:ThreadDetail;
      let accepted:AcceptedTurn|null=null;
      let denied:ControlCenterRequestError|null=null;
      try {
        const response = await create<CreatedThreadTurn>({...threadRequest,initialTurn});
        ({detail:nextDetail,accepted}=response.data);
      } catch(cause) {
        if(!delivery.factoryIntent || !(cause instanceof ControlCenterRequestError) || !["factory_budget_input_headroom","factory_token_budget_exhausted","factory_time_budget_exhausted"].includes(cause.code))throw cause;
        // The rejected first turn already has a bound chat. Replaying only
        // its creation opens the operator controls without starting a turn.
        nextDetail=(await create<ThreadDetail>({...threadRequest,settings:initialTurn.settings})).data;
        denied=cause;
      }
      setPendingNewChatDelivery(delivery.draftId, null);
      const unchanged = draftRevisionsRef.current[delivery.draftId] === delivery.draftRevision;
      const remainingDraft = unchanged ? (denied ? delivery.text : "") : draftsByChatRef.current[delivery.draftId] || "";
      if (remainingDraft) updateDraftForChat(nextDetail.thread.chatId, remainingDraft);
      updateDraftForChat(delivery.draftId, "");
      if(!denied)attachmentDraft.clear(delivery.draftId, delivery.attachments);
      attachmentDraft.move(delivery.draftId,nextDetail.thread.chatId);
      setNewDraftIds(ids => ids.filter(id => id !== delivery.draftId));
      setThreads((rows) => [nextDetail.thread, ...rows.filter((thread) => thread.chatId !== nextDetail.thread.chatId)]);
      if (selectedChatIdRef.current === null && newDraftIdRef.current === delivery.draftId && activeGroupRef.current === "my_chats" && navigationEpochRef.current === delivery.navigationEpoch) {
        newChatDraftActiveRef.current = false;
        selectedChatIdRef.current = nextDetail.thread.chatId;
        selectedByGroupRef.current.my_chats = nextDetail.thread.chatId;
        setSelectedChatId(nextDetail.thread.chatId);
        setDetail(nextDetail);
        setTurns(accepted?.turn ? [accepted.turn] : []);
        if(denied)setError(failure(denied,"Review the shared factory limit before sending the draft.","turn",nextDetail.thread.chatId));
        setDrawerOpen(false);
        window.history.replaceState(null, "", `/task-chat?group=my_chats&chat=${encodeURIComponent(nextDetail.thread.chatId)}`);
      }
    } catch (cause) {
      if (deliveryMayBeUnknown(cause) || (cause instanceof ControlCenterRequestError && ["create_pending", "create_delivery_unknown", "fallback_confirmation_required", "turn_active"].includes(cause.code))) {
        setPendingNewChatDelivery(delivery.draftId, { ...delivery, status: "delivery_unknown" });
        if (!selectedChatIdRef.current && newDraftIdRef.current === delivery.draftId) setError({
          message: "The connection ended before the first message could be confirmed. Check and retry the same request safely.",
          source: "turn",
          kind: cause instanceof ControlCenterRequestError && cause.kind !== "api" ? "backend_offline" : "turn_failed",
          chatId: null,
        });
      } else {
        setPendingNewChatDelivery(delivery.draftId, null);
        if (!selectedChatIdRef.current && newDraftIdRef.current === delivery.draftId) setError(failure(cause, "The new chat was not created because its first message was not accepted.", "turn"));
      }
    }
  }

  async function sendMessage(workspaceBase?: string) {
    const text = draft.trim();
    if ((!text && !attachmentIds.length) || attachmentsIncomplete || imageCapabilityMissing || fileCapabilityMissing || annotationBusy || imageEditorRef.current?.owner === draftKey || attachmentDraft.isBusy(draftKey) || draftSubmissionLocksRef.current[draftKey] || sending || backendOffline || runtime?.availability !== "ready" || Boolean(selectedChatId && historyState !== "ready") || (!selectedChatId && pendingNewChatDelivery) || (selectedChatId && pendingDeliveriesRef.current[selectedChatId])) return;
    if (hasActiveTurn && selectedChatId) { await composerControlRef.current?.send("queue"); return; }
    const chatId = selectedChatId;
    const intent = parseBudgetIntent(text);
    if (intent.kind === "clarification" || ((intent.kind === "goal_budget" || intent.kind === "delivery_budget") && (!chatId || attachmentIds.length > 0))) {
      setError({ message: intent.kind === "clarification" ? intent.message : "Select the task with the intended budget and send the command without attachments.", source: "mutation", kind: "request_failed", chatId, retryable: false });
      return;
    }
    setComposerNotice(null);
    if (!chatId) {
      const draftId = newDraftIdRef.current;
      let subject:ChatSubject|null,factoryIntent:FactoryIntent|null;try{subject=composeDraftSubject(factorySelectionsRef.current[draftId]);factoryIntent=composeDraftFactoryIntent(factorySelectionsRef.current[draftId]);}catch{return;}
      const creationId=creationIdsRef.current[draftId] ||= crypto.randomUUID();
      if(!factorySelectionsRef.current[draftId] && runtime.effectiveProtocol!=='chat_completions')factoryIntent=requestedFactoryIntent(text,creationId);
      const requestedSelection=providerSelectionsRef.current[draftId],connectorId=runtime.connectorId || 'codex';
      if(requestedSelection && (requestedSelection.connectorId!==connectorId || requestedSelection.transport && requestedSelection.transport!==(runtime.selected.transport || TASK_TRANSPORTS[connectorId])))return;
      if(factoryIntent && !factoryCreationAvailable){setError({message:'Agent creation is unavailable for this provider. Select a ready provider with command approvals, or turn off Create new agent.',source:'mutation',kind:'request_failed',chatId:null,retryable:false});return;}
      const selectionFingerprint=JSON.stringify([requestedSelection,factorySelectionsRef.current[draftId],workspaceModesRef.current[draftId]]);
      if (workspacePreflights.current.has(draftId)) return;
      const snapshot = {draftId,draftRevision:draftRevisionsRef.current[draftId] || 0,navigationEpoch:navigationEpochRef.current};
      if (!factoryIntent && workspaceMode !== "read-only" && runtime?.selected.sandboxMode !== "read_only" && (workspaceMode === "isolated" || runtime?.selected.sandboxMode === "workspace_write") && !workspaceBase) {
        workspacePreflights.current.add(draftId);
        try {
          const preview=(await api<{git:boolean;dirty:boolean;baseRevision:string|null}>(`/api/codex-chat/v1/workspace?connectorId=${encodeURIComponent(connectorId)}`)).data;
          if(JSON.stringify([providerSelectionsRef.current[draftId],factorySelectionsRef.current[draftId],workspaceModesRef.current[draftId]])!==selectionFingerprint)return;
          if(preview.git && preview.dirty && preview.baseRevision) {
            setWorkspaceChoices(current=>({...current,[draftId]:preview.baseRevision!}));
            return;
          }
        } catch(cause) {
          if(newDraftIdRef.current === draftId)setError(failure(cause,"The project base could not be checked.","mutation"));
          return;
        } finally { workspacePreflights.current.delete(draftId); }
      }
      await deliverNewChatMessage({
        ...snapshot,
        connectorId,
        ...(connectorId==='cursor' || connectorId==='deepseek' || supportsDirectChat(connectorId)?{transport:runtime.selected.transport || TASK_TRANSPORTS[connectorId]}:{}),
        ...(subject?{subject}:{}),
        ...(factoryIntent?{factoryIntent,workspace:{mode:'read-only' as const}}:{workspace:{mode:workspaceMode,...(workspaceBase ? {baseRevision:workspaceBase} : {})}}),
        clientThreadId: creationId,
        clientMessageId: crypto.randomUUID(),
        text,
        attachments: attachmentIds,
        modelId: runtime?.selected.modelId || undefined,
      effortId: runtime?.selected.effortId || undefined,
      serviceTierId: runtime?.selected.serviceTierId || undefined,
        status: "sending",
      });
      return;
    }
    setDeliveryCheck(chatId, null);
    const delivery: PendingDelivery = {
      chatId,
      expectedConversationRevision: (detail?.thread.chatId === chatId ? detail.conversation?.revision : undefined) ?? 1,
      clientMessageId: crypto.randomUUID(),
      text,
      attachments: attachmentIds,
      modelId: runtime?.selected.modelId || undefined,
      effortId: runtime?.selected.effortId || undefined,
      serviceTierId: runtime?.selected.serviceTierId || undefined,
      status: "sending",
    };
    setPendingForChat(chatId, delivery);
    await deliverMessage(delivery);
  }

  async function retryUnknownDelivery() {
    const chatId = selectedChatIdRef.current;
    if (!chatId) {
      const delivery = pendingNewChatDelivery;
      if (!delivery || delivery.status !== "delivery_unknown" || sending) return;
      setRecovering(true);
      try {
        await checkControlCenterHealth();
        await refreshRuntime();
        await deliverNewChatMessage({...delivery,navigationEpoch:navigationEpochRef.current});
      } catch (cause) {
        setError(failure(cause, "First-message delivery could not be reconciled.", "turn"));
      } finally {
        setRecovering(false);
      }
      return;
    }
    const delivery = chatId ? pendingDeliveriesRef.current[chatId] : null;
    if (!delivery || delivery.status !== "delivery_unknown" || sending || deliveryChecksRef.current[chatId]?.state === "checking") return;
    setDeliveryCheck(chatId, null);
    setRecovering(true);
    try {
      await checkControlCenterHealth();
      if (["goal_budget", "delivery_budget"].includes(parseBudgetIntent(delivery.text).kind) && !delivery.attachments?.length) {
        await refreshRuntime();
        await deliverMessage(delivery);
        return;
      }
      const originalRevision = delivery.expectedConversationRevision ?? 1;
      const path = `/api/task-chat/v2/threads/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(delivery.clientMessageId)}`;
      const { receipt } = (await api<{ receipt: TaskChatMessageReceipt | null }>(path)).data;
      if (pendingDeliveriesRef.current[chatId]?.clientMessageId !== delivery.clientMessageId) return;
      if (receipt) {
        if (delivery.expectedConversationRevision !== undefined && receipt.revision !== originalRevision) {
          setError({source:"turn",kind:"turn_failed",chatId,message:"The saved receipt belongs to a different executor revision. The draft is saved for review."});
          return;
        }
        confirmPendingDelivery(delivery);
        setComposerNotice({ chatId, text: `Message delivery confirmed in the original ${PROVIDER_LABELS[receipt.connectorId]} session.` });
        return;
      }
      const nextDetail = await loadThreadDetail(delivery.chatId);
      await loadThreadHistory(delivery.chatId, nextDetail);
      const unresolved = pendingDeliveriesRef.current[delivery.chatId];
      if (!unresolved || unresolved.clientMessageId !== delivery.clientMessageId) return;
      if ((nextDetail.conversation?.revision ?? 1) !== originalRevision) {
        setError({source:"turn",kind:"turn_failed",chatId,message:"Delivery to the original executor is still unconfirmed. The draft is saved. Check again when its history is available."});
        return;
      }
      await refreshRuntime();
      await deliverMessage({ ...delivery, expectedConversationRevision: originalRevision });
    } catch (cause) {
      setError(failure(cause, "Delivery could not be reconciled.", "turn", delivery.chatId));
    } finally {
      setRecovering(false);
    }
  }

  // Read-only: one GET of the original chat's latest history page, searched for
  // the exact clientMessageId. It never sends, queues or retries anything; the
  // retry stays a separate button that replays the saved request unchanged.
  async function checkDeliveryHistory() {
    const chatId = selectedChatIdRef.current;
    const delivery = chatId ? pendingDeliveriesRef.current[chatId] : null;
    if (!chatId || !delivery || delivery.status !== "delivery_unknown" || !ordinaryTextDelivery(delivery) || recovering || deliveryChecksRef.current[chatId]?.state === "checking") return;
    const { clientMessageId } = delivery;
    setDeliveryCheck(chatId, { clientMessageId, state: "checking" });
    let rows: TurnView[];
    try {
      const page = (await api<TurnPage>(
        `/api/codex-chat/v1/threads/${encodeURIComponent(chatId)}/history?limit=20`,
        {},
        { timeoutMs: HISTORY_TIMEOUT_MS, maxBodyBytes: 256 * 1024 },
      )).data;
      if (!Array.isArray(page?.data)) throw new Error("History page is not a list.");
      rows = page.data;
    } catch {
      setDeliveryCheck(chatId, { clientMessageId, state: "failed" });
      return;
    }
    // Any record with this ID counts, including one still waiting as "queued".
    // The same text under another ID is a different message.
    if (!rows.some((turn) => turn?.clientMessageId === clientMessageId)) {
      // Another sync may have settled this delivery meanwhile; then there is nothing left to report.
      setDeliveryCheck(chatId, pendingDeliveriesRef.current[chatId]?.clientMessageId === clientMessageId ? { clientMessageId, state: "not_found" } : null);
      return;
    }
    if (selectedChatIdRef.current === chatId) setTurns((current) => rows.reduce(upsertTurn, current));
    const pending = pendingDeliveriesRef.current[chatId];
    // A newer message is already pending here: this result is about the older one.
    if (pending && pending.clientMessageId !== clientMessageId) { setDeliveryCheck(chatId, null); return; }
    if (pending) {
      setPendingForChat(chatId, null);
      // Only the untouched copy of the delivered text is cleared; an edited draft stays.
      updateDraftForChat(chatId, (current) => current.trim() === pending.text ? "" : current);
      setError((current) => current?.source === "turn" && current.chatId === chatId ? null : current);
    }
    setDeliveryCheck(chatId, { clientMessageId, state: "found" });
  }

  function toggleDictation() {
    if (recognitionRef.current && dictation === "listening") {
      recognitionRef.current.stop();
      return;
    }
    const SpeechRecognition = (window as SpeechWindow).SpeechRecognition || (window as SpeechWindow).webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setDictation("error");
      return;
    }
    const dictationDraftKey = selectedChatIdRef.current || newDraftIdRef.current;
    const recognition = new SpeechRecognition();
    const languageTag = recognitionLanguageTag(dictationLanguage);
    if (languageTag) recognition.lang = languageTag;
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.onresult = (event) => {
      const recognized: string[] = [];
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        if (event.results[index].isFinal) recognized.push(event.results[index][0].transcript);
      }
      const text = recognized.join(" ").trim();
      if (text) updateDraftForChat(dictationDraftKey, (current) => `${current}${current.trim() ? " " : ""}${text}`);
    };
    recognition.onend = () => {
      recognitionRef.current = null;
      setDictation("idle");
    };
    recognition.onerror = () => {
      recognitionRef.current = null;
      setDictation("error");
    };
    recognitionRef.current = recognition;
    setDictation("listening");
    recognition.start();
  }

  function changeDictationLanguage(value: string) {
    const option = DICTATION_LANGUAGE_OPTIONS.find((candidate) => candidate.value === value);
    if (!option) return;
    setDictationLanguage(option.value);
    writeStoredDictationLanguage(option.value);
  }

  const restoreAccess = async () => {
    if (!selectedChatId || recovering) return;
    const chatId = selectedChatId;
    setRecovering(true);
    try {
      await api<ThreadDetail>(`/api/codex-chat/v1/threads/${encodeURIComponent(chatId)}/restore-access`, { method: "POST", body: "{}" });
      if (selectedChatIdRef.current === chatId) await retryNow();
    } catch (cause) {
      if (selectedChatIdRef.current === chatId) setHistoryError(cause instanceof Error ? cause.message : "Access could not be restored.");
    } finally { setRecovering(false); }
  };

  const changeArchiveView = () => {
    listRequestVersion.current++;
    newChatDraftActiveRef.current = false;
    setShowArchived(value => !value);
    setThreads([]);
    setNextCursorByGroup({ my_chats: null, voice_work: null });
    selectedByGroupRef.current = { my_chats: null, voice_work: null };
    selectedChatIdRef.current = null;
    navigationEpochRef.current += 1;
    setSelectedChatId(null);
    window.history.replaceState(null, "", `/task-chat?group=${activeGroup}`);
  };

  const archiveChat = async (thread: ThreadSummary) => {
    if (archiveBusy) return;
    setArchiveBusy(true);
    try {
      await api<ThreadSummary>(`/api/codex-chat/v1/threads/${encodeURIComponent(thread.chatId)}/${thread.archived ? "unarchive" : "archive"}`, { method: "POST", body: "{}" });
      if (selectedChatIdRef.current === thread.chatId) {
        selectedChatIdRef.current = null;
        selectedByGroupRef.current[activeGroup] = null;
        navigationEpochRef.current += 1;
    setSelectedChatId(null);
        window.history.replaceState(null, "", `/task-chat?group=${activeGroup}`);
      }
      setThreads(rows => rows.filter(row => row.chatId !== thread.chatId));
      await refreshThreads();
    } catch (cause) { setListError(cause instanceof Error ? cause.message : "Archive could not be updated."); }
    finally { setArchiveBusy(false); }
  };

  const canChooseExecutor=displayedDetail && displayedDetail.thread.origin==='chat' && displayedDetail.thread.group==='my_chats' &&
    !displayedDetail.thread.archived && !displayedDetail.factoryControl?.available && !displayedDetail.voiceWorkflow;
  function branchAction(turn:TurnView,message:MessageView,id:string|null) {
    if(!canChooseExecutor || displayedDetail?.textOnlyHandoff || message.status!=='completed' || message.phase==='commentary' ||
      !['completed','interrupted','failed'].includes(turn.status))return null;
    return <button type="button" className="codex-text-action" onClick={()=>branchControl.current?.open({
      turnId:turn.turnId,messageId:id,role:message.role,preview:message.markdown.slice(0,180),
      ...(id===null && !turn.conversation && message===turn.userMessage && turn.history?.firstUserItemId?{headerItemId:turn.history.firstUserItemId}:{})})}>{branchLabel}</button>;
  }
  const history = (
    <div className="codex-history-content">
      <div className="codex-history-title-row">
        <h2>Task Chat</h2>
        <button type="button" className="codex-icon-button codex-drawer-close" aria-label="Close chat history" onClick={() => setDrawerOpen(false)}><X size={18} /></button>
      </div>
      <div className="codex-history-tabs" role="tablist" aria-label="Task Chat sources">
        <button type="button" role="tab" aria-selected={activeGroup === "my_chats"} className={activeGroup === "my_chats" ? "active" : ""} onClick={() => switchGroup("my_chats")}>Direct Chats</button>
        <button type="button" role="tab" aria-selected={activeGroup === "voice_work"} className={activeGroup === "voice_work" ? "active" : ""} onClick={() => switchGroup("voice_work")}>Voice Tasks</button>
      </div>
      {activeGroup === "my_chats" ? <button className="codex-new-chat" type="button" onClick={startNewDraft}>
        <Plus size={17} /> New chat
      </button> : null}
      <button type="button" className="codex-text-action" onClick={changeArchiveView}>{showArchived ? "Show active" : "Show archived"}</button>
      <label className="codex-search">
        <Search size={16} />
        <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={activeGroup === "voice_work" ? "Search Voice tasks…" : "Search chats…"} aria-label="Search Task Chat" />
      </label>
      {activeGroup === "my_chats" && newDraftIds.length > 0 ? <section className="codex-thread-group" aria-label="Draft chats">
        {newDraftIds.map(id => <button key={id} type="button" className="codex-text-action" aria-current={!selectedChatId && newDraftId === id ? "true" : undefined} onClick={() => openNewDraft(id)}>
          {pendingNewChatDeliveries[id]?.status === "sending" ? "Sending · " : pendingNewChatDeliveries[id] ? "Check delivery · " : "Draft · "}{(draftsByChat[id] || "New chat").slice(0,48)}
        </button>)}
      </section> : null}
      <section className="codex-thread-group">
        {listLoading && visibleThreads.length === 0 ? <div className="codex-list-loading"><LoaderCircle className="spin" size={20} /><span>Loading {activeGroup === "voice_work" ? "Voice tasks" : "chats"}…</span></div> : null}
        {visibleThreads.length ? visibleThreads.map((thread) => (
          <ThreadRow key={thread.chatId} thread={thread} active={thread.chatId === selectedChatId} onArchive={() => void archiveChat(thread)} busy={archiveBusy} onSelect={() => {
            if (thread.chatId !== selectedChatId) {
              if (thread.group === "my_chats") newChatDraftActiveRef.current = false;
              beginNavigation(thread.chatId, "history_row", { selected: true });
              setSelectedChatId(thread.chatId);
              selectedByGroupRef.current[activeGroup] = thread.chatId;
              const params = new URLSearchParams({ group: activeGroup, chat: thread.chatId });
              window.history.replaceState(null, "", `/task-chat?${params.toString()}`);
            }
            setDrawerOpen(false);
          }} />
        )) : !listLoading && !(activeGroup === "voice_work" && voiceSync?.state === "refreshing") ? <p className="codex-history-empty">{debouncedSearch ? "No matching items" : showArchived ? "No archived chats." : activeGroup === "voice_work" ? "Persistent Voice task threads will appear here after their work environment is resolved." : "Create a chat to start working with Pritha."}</p> : null}
        {listError ? <div className="codex-list-error"><span>{listError}</span><button type="button" onClick={() => void refreshThreads()}>Retry</button></div> : null}
        {nextCursorByGroup[activeGroup] ? <button className="codex-load-more" type="button" onClick={() => void loadMoreThreads()} disabled={listPageLoading}>{listPageLoading ? "Loading…" : "Load more"}</button> : null}
        <div ref={listSentinelRef} aria-hidden="true" />
      </section>
      {activeGroup === "voice_work" && voiceSync?.state !== "ready" ? <p className="codex-history-empty">{voiceSync?.state === "degraded" ? "Voice index update failed; showing saved tasks." : "Updating Voice tasks…"}</p> : null}
    </div>
  );

  return (
    <QuoteReplyProvider chatId={selectedChatId} enabled={Boolean(selectedChatId && historyState === "ready" && !displayedDetail?.thread.archived && (displayedDetail?.thread.origin !== "voice" || displayedDetail.continuationState === "continuation_enabled" || displayedDetail.voiceWorkflow))} onQuote={text => {
      const composer = composerRef.current;
      if (!composer || !selectedChatId || composer.dataset.draftOwner !== selectedChatId || selectedChatIdRef.current !== selectedChatId) return;
      const next = appendQuote(composer.value, text);
      updateDraftForChat(selectedChatId, next);
      requestAnimationFrame(() => {
        if (composer !== composerRef.current || selectedChatIdRef.current !== selectedChatId) return;
        composer.focus();
        composer.setSelectionRange(next.length, next.length);
      });
    }}><div className="codex-page">
      <aside className="codex-history" aria-label="Task Chat history">{history}</aside>
      {drawerOpen ? <div className="codex-history-overlay" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setDrawerOpen(false)}><aside className="codex-history-drawer" aria-label="Task Chat history drawer">{history}</aside></div> : null}

      <section className="codex-conversation" aria-label="Task Chat conversation">
        <header className="codex-conversation-header">
          <button className="codex-icon-button codex-history-open" type="button" aria-label="Open chat history" onClick={() => setDrawerOpen(true)}><Menu size={19} /></button>
          <div className="codex-conversation-heading">
            <div className="codex-title-line">
              <h1>{displayedThread ? threadDisplay(displayedThread).title : selectedChatId ? "Opening thread…" : "Task Chat"}</h1>
              <span className={`codex-runtime-pill ${backendOffline || threadUnavailable ? "unavailable" : runtime?.availability || "unavailable"}`}>{threadUnavailable ? "Thread unavailable" : backendOffline ? "Offline" : runtime?.availability === "ready" ? "Ready" : runtime?.availability || "Checking"}</span>
            </div>
            <p>
              Pritha · {PROVIDER_LABELS[displayedThread?.runtime.connectorId || runtime?.connectorId || 'codex']} · {runtime?.selected.modelId || displayedThread?.runtime.modelId || "Task runtime"}
              {/* The location repeated the provider for API runtimes ("NeuralDeep · … · Neuraldeep"). */}
              {effectiveProvider?.locationLabel && effectiveProvider.locationLabel.toLowerCase() !== String(PROVIDER_LABELS[displayedThread?.runtime.connectorId || runtime?.connectorId || 'codex'] || "").toLowerCase() ? ` · ${effectiveProvider.locationLabel}` : effectiveProvider ? "" : " · Resolving runtime"}
              {effectiveProvider?.protocol === "app_server" ? " · App Server" : effectiveProvider?.protocol === "chat_completions" ? runtime?.selected.transport===DIRECT_AGENT_TRANSPORT ? " · Lightweight agent" : " · Lightweight chat" : ""}
              {runtime?.selected.sandboxMode ? ` · ${runtime.selected.sandboxMode.replaceAll("_", " ")}` : ""}
            </p>
          </div>
          {displayedDetail && canChooseExecutor && <SwitchExecutor key={displayedDetail.thread.chatId} branchControl={branchControl}
              detail={displayedDetail} runtime={runtime} draft={draft} attachments={attachmentDraft.items.map(row=>({kind:row.view?.kind || (row.file.type.startsWith('image/')?'image':'file'),size:row.view?.size ?? row.file.size}))}
              blocked={sending || attachmentsIncomplete || annotationBusy || Boolean(pendingDelivery || displayedDetail.activeTurnId || displayedDetail.controls ||
                displayedDetail.pendingRequests.length || displayedDetail.queued?.length || displayedDetail.thread.activeFlags.length || draftSubmissionLocks[draftKey]) ||
                displayedDetail.continuationState!=='continuation_enabled'} onBranch={(id,copyDraft)=>{
                if(selectedChatIdRef.current!==displayedDetail.thread.chatId)return;
                if(copyDraft && !draftsByChatRef.current[id])updateDraftForChat(id,draftsByChatRef.current[displayedDetail.thread.chatId] || '');
                saveSessionRef.current();
                beginNavigation(id,'history_row',{selected:true});setSelectedChatId(id);selectedByGroupRef.current.my_chats=id;
                const url=new URL(window.location.href);url.searchParams.set('chat',id);url.searchParams.set('group','my_chats');
                window.history.pushState(null,'',url);void refreshThreads();
              }} onReload={async()=>{
                const id=displayedDetail.thread.chatId;
                const next=await loadThreadDetail(id);
                if(selectedChatIdRef.current===id)await Promise.all([loadThreadHistory(id,next),refreshRuntime(),refreshThreads()]);
              }}/>}
          <span className={`codex-connection ${connection}`} title={`Event stream: ${connection}`}><span /></span>
        </header>
      {displayedDetail?.conversation?.parent && <p className="codex-inline-notice">Branched from <a href={'?group=my_chats&chat='+encodeURIComponent(displayedDetail.conversation.parent.chatId)}>parent thread</a>
        {displayedDetail.conversation.parent.point?' · '+(displayedDetail.conversation.parent.point.role==='user'?'You':'Assistant')+' · '+displayedDetail.conversation.parent.point.preview:
          ' at verified event '+displayedDetail.conversation.parent.event+'.'}</p>}

      {admissionPaused&&<div className="codex-inline-notice info" role="status">New task starts are paused for an update. Drafts and existing task controls remain available.</div>}
      {admissionCounts?<div className="codex-admission-status" aria-label="Task capacity"><span>{admissionCounts.active}/{admissionCounts.capacity} task slots in use</span><span>{admissionCounts.queued} queued</span>{admissionCounts.waitingForOperator?<span>{admissionCounts.waitingForOperator} waiting for operator</span>:null}{admissionCounts.unknown?<span>{admissionCounts.unknown} awaiting execution confirmation</span>:null}</div>:null}
        {runtime && runtime.availability !== "ready" ? (
          <div className="codex-runtime-warning"><AlertTriangle size={17} /><span>{effectiveProvider?.warning || (runtime?.availability === "degraded" ? "The task runtime is installed but the full chat capability probe did not pass." : "No compatible task runtime is available.")}</span></div>
        ) : null}
        {connection === "reconnecting" && !backendOffline ? (
          <div className="codex-runtime-warning"><LoaderCircle className="spin" size={17} /><span>Event stream is reconnecting. The last synchronized history remains visible and read-only.</span></div>
        ) : null}
        {initialRouteReady && !selectedChatId?<NewChatProviderSelector value={providerSelections[newDraftId]} runtime={runtime} runtimeCurrent={runtimeCurrent && !backendOffline} disabled={Boolean(pendingNewChatDelivery)} onChange={selection=>{
          const id=newDraftIdRef.current;if(selectedChatIdRef.current || pendingNewChatDeliveriesRef.current[id])return;
          if(JSON.stringify(providerSelectionsRef.current[id])===JSON.stringify(selection))return;
          const next={...providerSelectionsRef.current,[id]:selection};providerSelectionsRef.current=next;setProviderSelections(next);delete creationIdsRef.current[id];
          setRuntime(current=>current && (current.connectorId || 'codex')===selection.connectorId?{...current,availability:'degraded'}:null);setError(null);setWorkspaceChoices(current=>{const next={...current};delete next[id];return next;});saveSessionRef.current();
        }}/>:null}
        {!selectedChatId && (runtime?.effectiveProtocol!=='chat_completions' || factorySelections[newDraftId]?.kind==='child' || factorySelections[newDraftId]?.createNew)?<FactoryChatSelector canCreate={factoryCreationAvailable} value={factorySelections[newDraftId]} disabled={Boolean(pendingNewChatDelivery)} onChange={selection=>{
          const id=newDraftIdRef.current;if(selectedChatIdRef.current || pendingNewChatDeliveriesRef.current[id])return;
          const next={...factorySelectionsRef.current,[id]:selection};factorySelectionsRef.current=next;setFactorySelections(next);delete creationIdsRef.current[id];setError(null);
          setWorkspaceChoices(current=>{const next={...current};delete next[id];return next;});saveSessionRef.current();
        }}/>:null}
        {!selectedChatId && factorySelections[newDraftId]?.createNew && factoryChatModelAdvice(providerSelections[newDraftId]?.connectorId, providerSelections[newDraftId]?.modelId)
          ?<p className="codex-runtime-warning" role="alert" data-testid="factory-model-advice">{factoryChatModelAdvice(providerSelections[newDraftId]?.connectorId, providerSelections[newDraftId]?.modelId)}</p>:null}
        {selectedChatId && displayedThread?.subject && !displayedDetail?.factoryControl?.available?<div className="codex-factory-context" aria-label="Factory task context"><strong>Child: {displayedThread.subject.slug} · {FACTORY_PHASES.find(phase=>phase.id===displayedThread.subject?.phase)?.label}</strong><span>{FACTORY_PHASES.find(phase=>phase.id===displayedThread.subject?.phase)?.goal}</span></div>:null}
        {!selectedChatId && runtime?.selected.transport!==DIRECT_CHAT_TRANSPORT && !factorySelections[newDraftId]?.createNew ? <label className="codex-runtime-warning codex-workspace-choice">Workspace
          <select aria-label="New chat workspace" value={workspaceMode} disabled={Boolean(pendingNewChatDelivery)} onChange={event=>setWorkspaceModes(current=>({...current,[newDraftId]:event.target.value as "isolated"|"configured"|"read-only"}))}>
            <option value="isolated">Isolated workspace · parallel tasks</option>
            <option value="read-only">Read only</option>
            <option value="configured">Configured access · shared resources may wait</option>
          </select>
        </label> : null}
        {!selectedChatId && workspaceChoices[newDraftId] ? <div className="codex-runtime-warning" role="status">
          <span>The source project has uncommitted changes. A separate worktree will be created from commit <code>{workspaceChoices[newDraftId].slice(0,12)}</code>; those changes will not be included.</span>
          <button type="button" className="codex-button" onClick={()=>void sendMessage(workspaceChoices[newDraftId])}>Use this commit</button>
        </div> : null}
        {visibleError ? (
          <div className="codex-error-banner">
            <AlertTriangle size={17} />
            <span>{visibleError.message}</span>
            <div className="codex-error-actions">
              {visibleError.retryable !== false && pendingDelivery?.status !== "delivery_unknown" ? <button type="button" onClick={() => void retryNow()} disabled={recovering}>{recovering ? "Retrying…" : "Retry"}</button> : null}
              <button type="button" onClick={() => setError(null)}>Dismiss</button>
            </div>
          </div>
        ) : null}

        {displayedDetail?.factoryControl?<FactoryProgress key={displayedDetail.thread.chatId} view={displayedDetail.factoryControl} onChoose={text=>setDraft(current=>current.trim()?current:text)}
          budgetControl={!displayedDetail.activeTurnId && !displayedDetail.controls && displayedDetail.thread.status!=='active' && !displayedDetail.thread.archived && (displayedDetail.thread.origin!=='voice' || displayedDetail.continuationState==='continuation_enabled')?{
            chatId:displayedDetail.thread.chatId,onSaved:budget=>setDetail(current=>current?.thread.chatId===displayedDetail.thread.chatId && current.factoryControl?.available
              ?{...current,factoryControl:{...current.factoryControl,workflowBudget:budget}}:current)}:undefined}/>:null}
        {displayedDetail ? <div className="codex-task-controls"><GoalBudgetPanel key={displayedDetail.thread.chatId} chatId={displayedDetail.thread.chatId} refreshKey={goalRevision}
          active={displayedDetail.thread.status === "active" || Boolean(displayedDetail.activeTurnId) || sending}
          editable={!displayedDetail.thread.archived && displayedDetail.continuationState === "continuation_enabled"} />
        </div> : null}
        {composerNotice?.chatId === selectedChatId ? <div className="codex-attachment-notice" role="status">{composerNotice.text}</div> : null}
        <div className={`codex-transcript ${transcriptStale ? "stale" : ""}`} ref={transcriptRef} role="log" aria-live="polite" aria-label="Task Chat messages" aria-busy={historyBusy || connection === "connecting"}>
          <div ref={transcriptContentRef} className="codex-transcript-content">
          {loading && !selectedChatId ? <div className="codex-empty-state"><LoaderCircle className="spin" size={28} /><h2>Loading Task Chat</h2></div> : null}
          {!loading && !selectedChatId ? (
            <div className="codex-empty-state">
              <Bot size={34} />
              <h2>{activeGroup === "voice_work" ? "Voice task threads" : "Work directly with Pritha"}</h2>
              <p>Start a persistent conversation with the runtime selected in Settings.</p>
              {activeGroup === "my_chats" ? <button className="codex-new-chat codex-empty-action" type="button" onClick={startNewDraft}><Plus size={17} /> New chat</button> : null}
            </div>
          ) : null}
          {selectedChatId && displayedTurns.length === 0 && historyBusy ? (
            <div className="codex-empty-state compact codex-history-loading">
              <LoaderCircle className="spin" size={28} />
              <h2>{historyState === "slow" ? "Still loading history…" : detailLoading ? "Opening thread…" : "Loading conversation history…"}</h2>
              <p>{historyState === "slow" ? "This is taking longer than expected. You can retry without leaving the selected thread." : "The selected thread is ready; messages are loading separately."}</p>
              {historyState === "slow" ? <button className="outline-button compact" type="button" onClick={() => void retryNow()} disabled={recovering}>{recovering ? "Retrying…" : "Retry now"}</button> : null}
            </div>
          ) : null}
          {selectedChatId && displayedTurns.length === 0 && historyState === "error" ? (
            <div className="codex-empty-state compact codex-history-failed">
              <AlertTriangle size={28} />
              <h2>History did not load</h2>
              <p>{historyError || "Retry without leaving the selected thread."}</p>
              <div className="codex-empty-actions">
                {historyIssue?.retryable !== false ? <button className="outline-button compact" type="button" onClick={() => void retryNow()} disabled={recovering}>{recovering ? "Retrying…" : "Retry history"}</button> : null}
                {historyIssue?.code === "history_recovery_available" ? <button className="primary-action-button compact" type="button" onClick={() => void restoreAccess()} disabled={recovering}>{recovering ? "Restoring…" : "Restore access"}</button> : null}
                {historyIssue?.replacementAllowed ? <button className="primary-action-button compact" type="button" onClick={startReplacementDraft}>Start replacement draft</button> : null}
                {historyIssue?.retryable === false && !historyIssue.replacementAllowed ? <button className="outline-button compact" type="button" onClick={backToThreadList}>Back to list</button> : null}
              </div>
            </div>
          ) : null}
          {selectedChatId && displayedTurns.length === 0 && historyState === "ready" ? (
            <div className="codex-empty-state compact"><Bot size={30} /><h2>{activeGroup === "voice_work" ? "Voice task thread" : "What should Pritha do?"}</h2><p>Messages and activity remain attached to this native task thread.</p></div>
          ) : null}
          {selectedChatId && ((displayedTurns.length > 0 && historyState === "error") || (historyState === "ready" && historyError)) ? (
            <div className="codex-inline-notice warning codex-history-refresh-error">
              <span>{historyError || "History refresh failed. The last loaded messages remain visible."}</span>
              {historyIssue?.retryable !== false ? <button type="button" onClick={() => void retryNow()} disabled={recovering}>{recovering ? "Retrying…" : "Retry history"}</button> : null}
            </div>
          ) : null}
          {selectedChatId && olderCursor ? <div className="codex-inline-notice">
            {olderError ? <span role="status"><span>{olderError}</span> <button type="button" onClick={() => { expandedHistoryRef.current = false; setOlderError(null); void retryNow(); }}>Refresh history position</button></span> : null}
            <button type="button" className="codex-text-action" onClick={() => void loadOlderHistory()} disabled={olderLoading}>{olderLoading ? "Loading earlier messages…" : "Load earlier messages"}</button>
          </div> : null}
          {displayedTurns.map((turn,index) => <Fragment key={turn.turnId}>
            {routeMarkersBetween(index ? displayedTurns[index-1].conversation?.revision || 1 : olderCursor ? (turn.conversation?.revision || 1)-1 : 1,turn.conversation?.revision || 1)}
            {(turn.history || turn.conversation) && selectedChatId ? <HistoryTurn chatId={selectedChatId} turn={turn} branchAction={branchAction} /> : (
            <section className="codex-turn" key={turn.turnId} aria-label={`Turn ${turn.status}`}>
              <article className="codex-message codex-user-message" data-scroll-anchor={`${turn.turnId}:user`}>
                <div className="codex-message-label">You</div>
                <CodexMarkdown markdown={turn.userMessage.markdown} />
                {turn.userMessage.attachments?.length ? <AttachmentLinks files={turn.userMessage.attachments} /> : null}
                {branchAction(turn,turn.userMessage,null)}
              </article>
              <div className="codex-turn-items">
                {turn.items.map(item => (item.kind === "assistant_message" && item.message.phase !== "commentary") || item.kind === "user_message" ? <div key={item.id} data-scroll-anchor={`${turn.turnId}:${item.id}`}><ActivityItem item={item} chatId={selectedChatId || ""} completed={turn.status === "completed"} />{branchAction(turn,item.message,item.id)}</div> : null)}
                <ActivityFeed status={turn.status} items={turn.items.filter(item => item.kind === "assistant_message" ? item.message.phase === "commentary" : item.kind !== "user_message")} renderItem={item => <ActivityAction item={item} />} />
                <CopyResponse turn={turn} />
                {turn.error ? <div className="codex-inline-notice error">{turn.error.message}</div> : null}
              </div>
            </section>
          )}</Fragment>)}
          {routeMarkersBetween(displayedTurns.at(-1)?.conversation?.revision || 1,displayedDetail?.conversation?.revision || 1)}
          </div>
        </div>

        <div className="codex-composer-wrap">
          <TaskChatControls composerControlRef={composerControlRef} canEditDraft={!draft && !attachmentDraft.items.length && !pendingDelivery && !draftSubmissionLocks[draftKey]} onRestore={(chatId, text, files) => {
            if (draftsByChatRef.current[chatId] || pendingDeliveriesRef.current[chatId] || draftSubmissionLocksRef.current[chatId] || attachmentDraft.hasItems(chatId) || attachmentDraft.isBusy(chatId)) return false;
            if (!attachmentDraft.restoreQueued(chatId, files)) return false;
            updateDraftForChat(chatId, text);
            if (selectedChatIdRef.current === chatId) composerRef.current?.focus();
            return true;
          }} canSend={!attachmentsIncomplete && !imageCapabilityMissing && !fileCapabilityMissing && !annotationBusy && !pendingDelivery && historyState === "ready" && !backendOffline && runtime?.availability === "ready"} onDraftLockChange={onDraftLockChange} chatId={selectedChatId} detail={displayedDetail} draft={draft} attachments={attachmentsIncomplete?[]:attachmentIds} settings={runtime?.selected} refresh={loadThreadDetail} onSent={(chatId,text,files)=>{
            updateDraftForChat(chatId,current=>current.trim()===text?"":current);
            attachmentDraft.clear(chatId,files);
            // A queued or steered message is newer than the confirmed one.
            if(deliveryChecksRef.current[chatId]?.state==="found")setDeliveryCheck(chatId,null);
          }} />
          {pendingDelivery?.status === "delivery_unknown" ? (
            <div className="codex-inline-notice warning codex-delivery-unknown">
              <span>
                {!selectedChatId && pendingNewChatDelivery
                  ? "First-message delivery is unknown. The same idempotent create request will be reconciled before anything new is sent."
                  : pendingBudget
                    ? "Budget confirmation is pending. Check the saved request to avoid adding tokens twice."
                    : checkEarlierSession ? "The executor changed. Check whether the original session accepted your message."
                    : "Delivery is unknown. History will be checked first; Task Chat will never replay this turn automatically."}
                {deliveryCheck?.state === "not_found" || deliveryCheck?.state === "failed" ? <span role="status" className="codex-delivery-check-result">
                  {deliveryCheck.state === "not_found"
                    ? " Not found in the latest history page. Delivery is still unknown; the original request is kept."
                    : " History could not be read. Delivery is still unknown; the original request is kept."}
                </span> : null}
              </span>
              <div className="codex-delivery-actions">
                {historyCheckAvailable ? <button type="button" onClick={() => void checkDeliveryHistory()} disabled={recovering || sending || deliveryCheck?.state === "checking"}>
                  {deliveryCheck?.state === "checking" ? "Checking history…" : "Check history"}
                </button> : null}
                <button type="button" onClick={() => void retryUnknownDelivery()} disabled={recovering || sending || deliveryCheck?.state === "checking"}>
                  {recovering ? "Checking…" : checkEarlierSession ? "Check original delivery" : "Check and retry same message"}
                </button>
              </div>
            </div>
          ) : null}
          {selectedChatId && !pendingDelivery && deliveryChecks[selectedChatId]?.state === "found" ? (
            <div className="codex-inline-notice info codex-delivery-found" role="status">Found in chat history. The original message was accepted; no retry is needed.</div>
          ) : null}
          {selectedChatId && !displayedDetail ? (
            <div className="codex-composer-status"><LoaderCircle className="spin" size={17} /><span>Opening thread controls…</span></div>
          ) : displayedDetail?.thread.archived ? (
            <div className="codex-continuation-gate"><p>This chat is archived. Restore it to continue.</p><button type="button" className="codex-text-action" onClick={() => void archiveChat(displayedDetail.thread)} disabled={archiveBusy}>Restore from archive</button></div>
          ) : displayedDetail?.thread.origin === "voice" && displayedDetail.continuationState !== "continuation_enabled" && !displayedDetail.voiceWorkflow ? (
            <div className="codex-continuation-gate">
              <div><strong>{displayedDetail.continuationState === "blocked_active_turn" ? "Voice task is running" : "Voice task history is read-only"}</strong><p>{displayedDetail.continuationState === "blocked_active_turn" ? "Wait for the active Voice turn to finish before continuing here." : "Enable continuation only when you want to add a typed turn to this same task thread."}</p></div>
              <button className="codex-new-chat" type="button" onClick={() => void continueInTaskChat()} disabled={recovering || historyState !== "ready" || displayedDetail.continuationState !== "read_only"}>{recovering ? "Checking…" : historyBusy ? "Loading history…" : "Continue in Task Chat"}</button>
            </div>
          ) : <div className="codex-composer" role="group" aria-label="Message composer" onDragOver={event => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }} onDrop={event => {
            if (event.dataTransfer.files.length) { event.preventDefault(); if (!pendingDelivery && !sending && !annotationBusy && !draftSubmissionLocks[draftKey]) attachmentDraft.add(Array.from(event.dataTransfer.files)); }
          }}>
            <DraftAttachments items={attachmentDraft.items} locked={Boolean(pendingDelivery) || sending || annotationBusy || Boolean(draftSubmissionLocks[draftKey])} remove={attachmentDraft.remove} retry={attachmentDraft.retry} annotate={(item, opener) => {
              if (!item.view || pendingDelivery || sending || draftSubmissionLocksRef.current[draftKey] || attachmentDraft.isBusy(draftKey)) return;
              const target = { owner: draftKey, id: item.id, href: item.view.href, name: item.view.name };
              imageEditorOpener.current = opener;
              imageEditorRef.current = target; setImageEditor(target);
            }} restore={id => void attachmentDraft.restoreOriginal(draftKey, id)} />
            {attachmentDraft.notice ? <span role="status" className="codex-attachment-notice">{attachmentDraft.notice}</span> : null}
            {!selectedChatId && runtime?.effectiveProtocol!=='chat_completions' && !factorySelections[newDraftId] && newAgentRequest(draft)?<span role="status">I will prepare a proposal for a new agent. Capabilities and acceptance criteria will be reviewed separately before building.</span>:null}
            {imageCapabilityMissing ? <span role="status" className="codex-attachment-notice">Image support for the selected model is unavailable or unverified. Choose an image-capable model before sending.</span> : null}
            {fileCapabilityMissing?<span role="status" className="codex-attachment-notice">This provider does not support these attachments yet. Your files are preserved; choose a supported provider or remove the attachments.</span>:null}
            <div className="codex-composer-input">
              <textarea
                ref={composerRef}
                data-draft-owner={draftKey}
                aria-describedby="codex-working-status"
                aria-label="Message Pritha"
                onPaste={event => {
                  const images = Array.from(event.clipboardData.files).filter(file => file.type.startsWith("image/"));
                  if (images.length) { event.preventDefault(); if (!pendingDelivery && !sending && !annotationBusy && !draftSubmissionLocks[draftKey]) attachmentDraft.add(images); }
                }}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && !event.repeat) {
                    event.preventDefault();
                    if (event.metaKey || event.ctrlKey) {
                      if (hasActiveTurn && displayedDetail?.controls?.steer && draft.trim() && !attachmentDraft.items.length && !draftSubmissionLocksRef.current[draftKey]) void composerControlRef.current?.send("steer");
                    } else void sendMessage();
                  }
                }}
                placeholder={hasActiveTurn ? (displayedDetail?.controls?.steer ? "Write a follow-up to queue (Enter) or steer this turn now (⌘/Ctrl+Enter)…" : "Write the next message to send after completion (Enter to queue)…") : pendingDelivery?.status === "delivery_unknown"
                  ? "Delivery confirmation is pending…"
                  : selectedChatId && historyState === "error"
                    ? "Retry history before sending…"
                    : !composerHistoryAvailable
                      ? "Loading history…"
                      : "Ask Pritha…"}
                rows={3}
                maxLength={64_000}
                disabled={!initialRouteReady || !composerHistoryAvailable}
              />
              <WorkingIndicator label={workingLabel} concealed={Boolean(draft)} />
            </div>
            <div className="codex-composer-actions">
              <small>
                {dictationSupported
                  ? `${hasActiveTurn ? "Enter to queue" : "Enter to send"} · Dictation stays editable · browser speech may use an online service`
                  : `${hasActiveTurn ? "Enter to queue" : "Enter to send"} · Browser dictation unavailable; use system dictation`}
              </small>
              <div className="codex-composer-controls">
                <input ref={filePickerRef} type="file" multiple hidden aria-label="Attach files" onChange={event => { if (!pendingDelivery && !sending && !annotationBusy && !draftSubmissionLocksRef.current[draftKey] && !attachmentDraft.isBusy(draftKey)) attachmentDraft.add(Array.from(event.target.files || [])); event.target.value = ""; }} />
                <button type="button" className="codex-text-action" title="Up to 10 files; 100 MiB each, 250 MiB per message. Originals are processed on request." disabled={Boolean(pendingDelivery) || sending || annotationBusy || Boolean(draftSubmissionLocks[draftKey])} onClick={() => filePickerRef.current?.click()}><Paperclip size={16} /> Attach files</button>
                <label
                  className="codex-dictation-language"
                  title="Auto uses the browser default. Choose one language when recognition guesses incorrectly."
                >
                  <Globe2 size={15} aria-hidden="true" />
                  <select
                    aria-label="Dictation language"
                    value={dictationLanguage}
                    onChange={(event) => changeDictationLanguage(event.target.value)}
                    disabled={!dictationSupported || dictation === "listening"}
                  >
                    {DICTATION_LANGUAGE_OPTIONS.map((option) => (
                      <option value={option.value} title={option.description} key={option.value}>{option.label}</option>
                    ))}
                  </select>
                </label>
                <button
                  className={`codex-dictation ${dictation === "listening" ? "active" : ""}`}
                  type="button"
                  onClick={toggleDictation}
                  disabled={!dictationSupported}
                  aria-pressed={dictation === "listening"}
                  title={dictationSupported
                    ? "Dictate into the message. Audio processing is controlled by the browser and may use an online service."
                    : "This browser does not expose speech recognition. Use system dictation instead."}
                >
                  <Mic size={16} /> {!dictationSupported ? "Unavailable" : dictation === "listening" ? "Listening" : dictation === "error" ? "Try again" : "Dictate"}
                </button>
                {hasActiveTurn && displayedDetail?.controls?.steer && <button className="codex-text-action" type="button" disabled={!draft.trim() || attachmentDraft.items.length > 0 || annotationBusy || Boolean(draftSubmissionLocks[draftKey]) || Boolean(pendingDelivery) || backendOffline || historyState !== "ready"} title={attachmentDraft.items.length ? "Attachments can only be queued for the next turn" : "Inject this instruction immediately into the running reasoning turn (⌘/Ctrl+Enter)"} onClick={() => void composerControlRef.current?.send("steer")}>⚡ Steer now</button>}
                {hasActiveTurn && displayedDetail?.controls?.interrupt && !displayedDetail.voiceWorkflow && <button className="codex-text-action" type="button" onClick={() => void composerControlRef.current?.send("interrupt")}>■ Stop</button>}
                <button className="codex-send" type="button" onClick={() => void sendMessage()} disabled={(!draft.trim() && !attachmentIds.length) || (!selectedChatId && factoryInvalid) || factoryCreationUnavailable || attachmentsIncomplete || imageCapabilityMissing || fileCapabilityMissing || annotationBusy || Boolean(draftSubmissionLocks[draftKey]) || sending || Boolean(pendingDelivery) || Boolean(selectedChatId && historyState !== "ready") || backendOffline || runtime?.availability !== "ready"}>
                  {sending ? <LoaderCircle className="spin" size={16} /> : <Send size={16} />} {hasActiveTurn ? "Queue" : "Send"}
                </button>
              </div>
            </div>
            <small className="codex-attachment-limits">Up to 10 files · 100 MiB each · 250 MiB total</small>
          </div>}
        </div>
      </section>
      {imageEditor && imageEditor.owner === draftKey ? <ImageAnnotationEditor key={`${imageEditor.owner}:${imageEditor.id}`} href={imageEditor.href} name={imageEditor.name} opener={imageEditorOpener.current} onClose={() => {
        attachmentDraft.cancelEdit(imageEditor.owner, imageEditor.id); imageEditorRef.current = null; setImageEditor(null);
      }} onApply={async blob => {
        const target = imageEditor;
        const copy = await attachmentDraft.applyEdit(target.owner, target.id, blob);
        if (imageEditorRef.current === target) {
          imageEditorRef.current = null; setImageEditor(null);
          requestAnimationFrame(() => {
            if ((selectedChatIdRef.current || newDraftIdRef.current) === target.owner) document.querySelector<HTMLButtonElement>(`[data-draft-attachment="${copy.id}"] [data-annotation-open]`)?.focus();
          });
        }
      }} /> : null}
    </div></QuoteReplyProvider>
  );
}
