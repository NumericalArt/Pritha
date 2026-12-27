import type {ProviderApprovalQuestion} from '../provider-approvals.mjs';

export interface AcpOperationScope {
  chatId: string;
  segmentId: string;
  profileId: string;
  accountId: string;
  modelId: string | null;
  sessionId: string;
  turnId: string;
  phase: string;
  toolCallId: string;
}

export interface AcpProfile {
  id: string;
  revision: string;
  accountId: string;
  command: string;
  args: string[];
  /** Exact ACP option value when the host catalogue maps an opaque value to modelId. */
  acpModelValue?: string;
  readOnlyRoots?: string[];
  isolation?:'google-antigravity'|'google-linux'|'cursor-grok';
  sessionModelOptions?(result:Record<string,unknown>,config:unknown):unknown;
  prepareHome?(home:string):string[];
  classifyError?(method:string,error:{code:number;message?:unknown}):string|undefined;
  describeNativeTool?(
    call: {toolCallId: string; title: string | null; kind: string | null; rawInput: unknown},
    scope: AcpOperationScope
  ): Pick<ProviderApprovalQuestion, 'reason' | 'presentation'> & {kind: 'command_approval' | 'file_change_approval'} | null;
}

export interface AcpTurnResult {
  sessionId: string;
  turnId: string;
  stopReason: 'end_turn' | 'max_tokens' | 'max_turn_requests' | 'refusal' | 'cancelled';
  text: string;
  replayed: boolean;
}

export interface AcpClientOptions {
  root?: string;
  stateRoot?: string;
  cwd: string;
  chatId: string;
  segmentId: string;
  profile: AcpProfile;
  modelId?: string;
  expectedSessionId?: string;
  mcpServers?: Array<{type: 'http'; name: string; url: string; token?: string}>;
  modelEndpoint?: {url: string; token: string};
  nativeTunnelPort?: number;
  inspectAgent?(initialize:Record<string,unknown>):void;
  inspectOptions?(options:unknown):void;
  beforeStart?(evidence: object): Promise<void>|void;
  onEvidence?(evidence: object): void;
  setupTimeoutMs?: number;
  turnTimeoutMs?: number;
  cancelGraceMs?: number;
  approve?(question: ProviderApprovalQuestion, signal: AbortSignal): Promise<Record<string, unknown>>;
  onUpdate?(event: {type: 'assistant_text'; turnId: string; text: string}): void;
}

export function openAcpClient(options: AcpClientOptions): Promise<{
  readonly sessionId: string;
  readonly restoration: 'new' | 'load' | 'resume';
  prompt(input: {turnId: string; phase: string; text: string; signal?: AbortSignal}): Promise<AcpTurnResult>;
  cancel(): boolean;
  close(): Promise<void>;
}>;

export function readAcpTurn(options: Pick<AcpClientOptions, 'root' | 'stateRoot' | 'chatId' | 'segmentId'> & {turnId: string}):
  | {state: 'completed'; result: Omit<AcpTurnResult, 'replayed'>}
  | {state: 'awaiting_receipt'; sessionId: string; turnId: string; phase: string; processTreeExited: boolean; approvalOperationIds: string[]}
  | null;
