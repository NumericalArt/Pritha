import type { ResultReadiness } from "../agents-mother/result-readiness.mjs";

export type AgentCommunicationGrantState = "active" | "not_yet_valid" | "expired" | "revoked";
export type AgentCommunicationBlocker = { code: string; reason?: string; reference?: string };
export type AgentCommunicationTask = {
  taskRef: string; role: "caller" | "provider"; peerAgentId: string; reference: string; state: string;
  error?: string; reason?: string; createdAt: string; finishedAt: string | null;
};
type GrantRow = { grantId: string; reference: string; state: AgentCommunicationGrantState; pin: "current" | "stale"; issuedAt: string; expiresAt: string };
type Evidence = "verified" | "unverified" | "stale";
type Availability = "running" | "unavailable";
export type AgentCommunicationView = {
  /** The role the accepted Contract declares, or null when it declares none. */
  mode: "client" | "provider" | "both" | "discovery-only" | null;
  provider: null | {
    capabilityId: string | null; capabilityVersion: string | null;
    declared: boolean; verified: Evidence | null; verifiedReason?: string; available: Availability | null; excluded?: string;
    callers: Array<GrantRow & { callerAgentId: string }>; callersNotShown?: number;
    ready: boolean; blockers: AgentCommunicationBlocker[];
  };
  caller: null | {
    delegationSwitch: "enabled" | "disabled" | "never_enabled" | "unreadable"; consumes: string[];
    grantedCapabilities: Array<GrantRow & { providerAgentId: string; declared: boolean; verified: Evidence | null; available: Availability | null }>;
    grantedCapabilitiesNotShown?: number;
    ready: boolean; blockers: AgentCommunicationBlocker[];
  };
  recentTasks: AgentCommunicationTask[]; recentRefusals: AgentCommunicationTask[];
  tasksTruncated?: true; tasksUnavailable?: true;
};
type Scope = { root?: string; stateRoot?: string; agentParent?: string };
type ReadinessReader = (agent: { agentId: string }, scope: Required<Pick<Scope, "root" | "stateRoot">> & Scope) => ResultReadiness | Promise<ResultReadiness>;
export type AgentCommunicationOptions = Scope & { readiness?: ReadinessReader };
export const MAX_CARD_GRANTS: number;
export const MAX_CARD_TASKS: number;
export const TASK_SCAN_LIMIT: number;
export function agentCommunicationViews(options?: AgentCommunicationOptions): Promise<Map<string, AgentCommunicationView>>;
export function withAgentCommunication<Card extends { identity?: { agentId: string | null; status: string }; resultReadiness?: ResultReadiness }>(
  cards: Card[], options?: AgentCommunicationOptions,
): Promise<{ cards: Array<Card & { communication?: AgentCommunicationView }>; issue: null | "communication-unreadable" }>;
