export type AgentRemovalMove = { kind: "project" | "memory" | "factory" | "build" | "proposal" | "enrollment"; from: string };
/** Present only for an agent with an enrollment, a grant that is not revoked or a live peer token. Apply revokes the grants and the token for good. */
export type AgentRemovalCommunication = {
  agentId: string;
  enrollment: { capabilityId: string | null; capabilityVersion: string | null } | null;
  grants: Array<{ grantId: string; role: "caller" | "provider"; peerAgentId: string; capabilityId: string; versionMajor: number; expiresAt: string }>;
  peerToken: boolean;
};
export type AgentRemovalBlocker = { code: string; message: string };
export type AgentRemovalPlan = {
  schema: "pritha-agent-removal-plan-v1";
  agentId: string;
  name: string;
  projectPath: string | null;
  moves: AgentRemovalMove[];
  blockers: AgentRemovalBlocker[];
  archiveRoot: string;
  communication?: AgentRemovalCommunication;
  removable: boolean;
  confirmationPhrase: string;
  planHash: string;
};
export type AgentRemovalOptions = { root?: string; stateRoot?: string; memoryRoot?: string; agentParent?: string; env?: Record<string, string | undefined> };
export class AgentRemovalError extends Error { code: string; }
export function planAgentRemoval(target: string, options?: AgentRemovalOptions): AgentRemovalPlan;
export function applyAgentRemoval(target: string, input: { planHash?: string; confirmation?: string; actor?: string }, options?: AgentRemovalOptions): { ok: true; archive: string; moved: number; name: string; registryRebuilt: boolean; grantsRevoked?: number; grantsNotRevoked?: number };
export function restoreAgentRemoval(archiveDir: string, options?: AgentRemovalOptions): { ok: true; restored: number; name: string; registryRebuilt: boolean; communication?: { enrollmentRestored: boolean; grantsRestored: 0; grantsRevoked: number } };
