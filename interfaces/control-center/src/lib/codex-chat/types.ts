import type {ProviderConnectorId} from '../settings/provider-profile';
export type {TransitionInput,TransitionPreview,TransitionRoute,ContextSelection,SessionReceipt,TaskNeeds,TaskNeed,TaskFit,RecoveryChoice,BranchAnchor,BranchPoint,MessageBranch} from '../../../../../scripts/lib/task-conversations.mjs';
export type RouteMarker={revision:number;connectorId:ProviderConnectorId;modelId:string;transport:string;waiting:boolean};
import type {ChatSubject} from '../../../../../scripts/lib/chat-subject.mjs';
export type RuntimeProviderId = "desktop_bundled" | "standalone_cli";
export type ExternalRuntimeProviderId = "neuraldeep_runtime" | "claude_runtime" | "openrouter_runtime" | "local_runtime" | "deepseek_runtime" | "google_runtime" | "cursor_runtime";
export type RuntimeProtocol = "app_server" | "exec_resume" | "queue" | "acp" | "chat_completions";
export type Availability = "ready" | "degraded" | "unavailable";

export type RuntimeCapabilityMap = {
  goalControl?: boolean;
  imageInput?: boolean;
  fileMetadata?: boolean;
  fullChat: boolean;
  nativeHistory: boolean;
  listThreads: boolean;
  readThread: boolean;
  forkThread: boolean;
  archiveThread: boolean;
  unarchiveThread: boolean;
  renameThread: boolean;
  pinThread: boolean;
  steerTurn: boolean;
  interruptTurn: boolean;
  commandApprovals: boolean;
  factoryTools?: boolean;
  turnWithoutEnvironment?: boolean;
  fileChangeApprovals: boolean;
  permissionApprovals: boolean;
  requestUserInput: boolean;
  historyPagination: boolean;
  audioInput: boolean;
};

export type RuntimeModelOption = {
  inputModalities?: string[] | null;
  contextTokens?:number;
  outputTokens?:number;
  id: string;
  label: string;
  effortIds: string[];
  serviceTierIds: string[];
  defaultEffortId: string | null;
};

export type RuntimeProviderView = {
  providerId: RuntimeProviderId;
  label: string;
  availability: Availability;
  version: string | null;
  protocol: RuntimeProtocol | null;
  locationLabel: "Desktop bundled" | "Standalone CLI";
  stateIdentityHash: string | null;
  capabilities: RuntimeCapabilityMap;
  warning: string | null;
};

export type RuntimeStatus = {
  desktopCodexAccount?: import("./desktop-account").DesktopCodexAccount;
  connectorId?: ProviderConnectorId;
  preferredProvider: "auto" | RuntimeProviderId | ExternalRuntimeProviderId;
  effectiveProvider: RuntimeProviderId | ExternalRuntimeProviderId | null;
  effectiveProtocol: RuntimeProtocol | null;
  availability: Availability;
  fallbackEnabled: boolean;
  providers: Array<RuntimeProviderView | (Omit<RuntimeProviderView,"providerId" | "locationLabel"> & {providerId: ExternalRuntimeProviderId; locationLabel: string})>;
  models: RuntimeModelOption[];
  selected: {
    transport?:string;
    modelId: string | null;
    effortId: string | null;
    serviceTierId: string | null;
    sandboxMode: "read_only" | "workspace_write" | "danger_full_access";
    approvalMode: "untrusted" | "on_request" | "never";
  };
  probedAt: string;
};

export type ThreadGroup = "my_chats" | "voice_work" | "other_sessions";
export type ThreadOrigin = "chat" | "voice" | "external" | "exec_fallback";
export type HistoryKind = "native" | "mirrored" | "task_only";
export type ThreadStatus = "not_loaded" | "idle" | "active" | "system_error" | "archived";
export type ThreadContinuationState =
  | "read_only"
  | "continuation_enabled"
  | "blocked_active_turn"
  | "blocked_runtime_mismatch"
  | "blocked_history_unavailable";

export type RuntimeBindingView = {
  connectorId?: ProviderConnectorId;
  modelId?: string;
  providerId: RuntimeProviderId | ExternalRuntimeProviderId | null;
  version: string | null;
  protocol: RuntimeProtocol;
  stateIdentityHash: string | null;
  compatibility: "bound" | "compatible" | "probe_required" | "mismatch";
};

export type TaskLinkView = {
  taskId: string;
  shortId: string | null;
  label: string;
  origin: "voice" | "chat";
  mode: "shared_thread" | "result_reference" | "degraded_no_thread";
  subjectScope: {
    kind: "agent" | "pritha" | "task" | "control";
    id: string;
    label: string;
    generation: number;
  } | null;
  status: string;
  linkedAt: string;
};

export type ThreadSummary = {
  subject?:ChatSubject;
  chatId: string;
  title: string;
  preview: string;
  group: ThreadGroup;
  origin: ThreadOrigin;
  status: ThreadStatus;
  activeFlags: Array<"waiting_on_approval" | "waiting_on_input" | "streaming">;
  pinned: boolean;
  archived: boolean;
  historyKind: HistoryKind;
  createdAt: string;
  updatedAt: string;
  runtime: RuntimeBindingView;
  taskLinks: TaskLinkView[];
  continuationState: ThreadContinuationState;
};

export type TurnStatus =
  | "queued"
  | "in_progress"
  | "waiting_for_approval"
  | "waiting_for_input"
  | "completed"
  | "interrupted"
  | "failed";

export type AttachmentView = { id: string; name: string; size: number; kind: "image" | "file"; mediaType: string; href: string };

export type AttachmentMessage = { requestHash: string; attachments: AttachmentView[]; manifest: string };

export type MessageView = {
  phase?: "commentary" | "final_answer";
  contentRef?: string;
  attachments?: AttachmentView[];
  id: string;
  role: "user" | "assistant";
  markdown: string;
  status: "streaming" | "completed" | "failed";
  createdAt: string;
};

export type BaseItemView = {
  contentRef?: string;
  id: string;
  status: "pending" | "in_progress" | "completed" | "failed" | "declined";
  startedAt: string | null;
  completedAt: string | null;
};

export type ChatItemView =
  | (BaseItemView & { kind: "user_message"; message: MessageView })
  | (BaseItemView & { kind: "assistant_message"; message: MessageView })
  | (BaseItemView & { kind: "reasoning_summary"; markdown: string })
  | (BaseItemView & {
      kind: "command";
      commandPreview: string;
      cwdLabel: string | null;
      outputPreview: string | null;
      exitCode: number | null;
    })
  | (BaseItemView & {
      kind: "file_change";
      changes: Array<{ path: string; operation: "add" | "modify" | "delete" | "rename" | "unknown" }>;
      diffPreview: string | null;
    })
  | (BaseItemView & { kind: "tool"; toolName: string; toolOrigin?:"workspace"|"external"|"unverified"; displayName: string; summary: string | null })
  | (BaseItemView & { kind: "web_search"; query: string; statusText: string | null })
  | (BaseItemView & { kind: "plan"; steps: Array<{ label: string; status: "pending" | "in_progress" | "completed" }> })
  | (BaseItemView & { kind: "task_link"; task: TaskLinkView })
  | (BaseItemView & { kind: "notice"; tone: "info" | "warning" | "error"; text: string })
  | (BaseItemView & { kind: "unsupported"; label: string });

export type TaskChatMessageReceipt = {
  turnId: string;
  revision: number;
  connectorId: ProviderConnectorId;
  status: TurnView["status"];
};

export type TurnView = {
  conversation?: {order:number;revision:number;connectorId:string;earlierMessages:string|null};
  history?: { itemsRef: string; itemsState: "not_loaded" | "partial" | "complete"; sourceMode: "native" | "compatibility";moreDialogue?:boolean;firstUserItemId?:string|null };
  turnId: string;
  clientMessageId?: string | null;
  status: TurnStatus;
  userMessage: MessageView;
  items: ChatItemView[];
  pendingRequestIds: string[];
  startedAt: string;
  completedAt: string | null;
  error: { code: string; message: string } | null;
};

export type PendingRequestView = {
  requestId: string;
  chatId: string;
  turnId: string;
  itemId: string | null;
  kind: "command_approval" | "file_change_approval" | "permission_approval" | "user_input" | "mcp_elicitation";
  title: string;
  reason: string | null;
  expiresAt: string | null;
  resolved: boolean;
  presentation: Record<string, unknown>;
};

export type FactoryMilestone={kind:string;label:string;summary:string};
export type ThreadDetail = {
  textOnlyHandoff?: boolean;
  conversation?: {revision:number; segmentCount:number; connectorId:string;segments?:RouteMarker[];parent?:{chatId:string;event:number;point?:import('../../../../../scripts/lib/task-conversations.mjs').BranchPoint}|null;pendingRecovery?:{id:string;version:string}|null};
  factoryControl?:{available:false;errorCode:string}|{available:true;slug:string;phase:string;running:boolean;documentsApproved:boolean;workflowBudget?:import("../../../../../scripts/agents-mother/factory-budget.mjs").FactoryBudgetView;milestone:FactoryMilestone;builder:{provider:string;modelId:string;effort:string};delivery:null|import('../../../../../scripts/agents-mother/task-delivery.mjs').DeliveryExplanation;firstUse?:null|{unverifiedRequirements?:string[];directory:string;commit:string;interactionHref?:string;modelVerification?:'protected-local-responder';liveModelVerified?:false;disposition?:'verified-worktree'|'applied-local-project';commands:{cli?:string;server:string;http:string};observed:{cli?:unknown;http:unknown}}};
  voiceWorkflow?: {taskId:string;state:string;revision:number;question:string|null;questionId:string|null} | null;
  queued?: Array<{id:string;revision:number;state:string;text:string;clientMessageId:string;createdAt:string;reason:string|null;attachments?:AttachmentView[];attachmentsUnavailable?:boolean}>;
  controls?: {turnId:string;steer:boolean;interrupt:boolean} | null;
  thread: ThreadSummary;
  activeTurnId: string | null;
  pendingRequests: PendingRequestView[];
  streamUrl: string;
  continuationState: ThreadContinuationState;
  history?: { state: "available" | "recovery_available" | "blocked"; code: string | null; recoverable: boolean };
};

export type GoalBudgetRequest = {
  requestId: string;
  expectedRevision: string;
  mode: "add" | "set";
  tokens: number;
  resume: boolean;
};

export type ThreadGoalView = {
  availability: "available" | "none" | "unsupported" | "unavailable";
  objective: string | null;
  status: string | null;
  tokensUsed: number | null;
  tokenBudget: number | null;
  revision: string | null;
  pendingRequest: GoalBudgetRequest | null;
};

export type CreateTaskLinkRequest = {
  taskId: string;
  mode: "shared_thread" | "result_reference";
};

export type ThreadPage = {
  data: ThreadSummary[];
  nextCursor: string | null;
  sync?: {
    state: "ready" | "refreshing" | "degraded";
    lastCompletedAt: string | null;
  };
};

export type TurnPage = {
  recovery?: {state:"saved"; code:string};
  sourceMode?: "native" | "compatibility";
  imageInputsState?: "present" | "unknown";
  hasImageInputs?: boolean;
  data: TurnView[];
  olderCursor: string | null;
  newerCursor: string | null;
  hasOlder: boolean;
  hasNewer: boolean;
  snapshotAt: string;
};

export type HistoryItemsPage = { data: ChatItemView[]; nextCursor: string | null };
export type HistoryContentPage = { text: string; nextCursor: string | null; complete: boolean };

export type AcceptedTurn = {
  /** Null while the message waits for a free task slot; it then appears in the chat's queue. */
  turn: TurnView | null;
  queued?: "waiting_for_capacity";
  streamUrl: string;
};

export type CreatedThreadTurn = {
  detail: ThreadDetail;
  accepted: AcceptedTurn;
};

export type ApiSuccess<T> = {
  apiVersion: "1";
  requestId: string;
  data: T;
  replayed?: boolean;
};

export type ApiErrorEnvelope = {
  apiVersion: "1";
  error: {
    code: string;
    message: string;
    retryable: boolean;
    requestId: string;
    details?: Record<string, string | number | boolean | null>;
  };
};

export type ChatEvent<T = Record<string, unknown>> = {
  apiVersion: "1";
  eventId: string;
  occurredAt: string;
  chatId: string;
  turnId: string | null;
  itemId: string | null;
  requestId: string | null;
  payload: T;
};

export type ChatEventRecord = {
  event: string;
  data: ChatEvent;
};
