type Scope = { root: string; stateRoot: string; agentParent: string };
type Selection = { kind: 'register'; agent: string; lock: string } | { kind: 'connect'; agent: string; caller: string; lock: string };
export type OwnerRecommendation = {
  kind: 'register'; agent: string; name: string; reference: string; route: string; callers: Array<{agent: string; name: string}>; reviewLock: string;
  declaration: { summary: string; input_schema: object; output_schema: object; example: object; data_categories: string[]; protocols: string[];
    limits: { max_input_bytes: number; max_output_bytes: number; max_deadline_ms: number } };
} | {
  kind: 'connect'; agent: string; name: string; caller: string; callerName: string; reference: string; summary: string; reviewLock: string;
  terms: { data_categories: string[]; quota: { max_calls: number; window_ms: number }; deadline_ms: number;
    root_budget: { max_reserved_tokens: number; max_subtasks: number }; valid_for_ms: number };
};
export function ownerRecommendations(scope: Scope, focus?: string | null): Promise<OwnerRecommendation[]>;
export function confirmRecommendation(scope: Scope, selection: Selection): Promise<{ applied: boolean }>;
