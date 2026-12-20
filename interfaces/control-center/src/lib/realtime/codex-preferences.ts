import { normalizeCodexReasoningEffortToken, type CodexReasoningEffort as CatalogCodexReasoningEffort } from "../settings/codex-model-catalog";

export type CodexReasoningEffort = CatalogCodexReasoningEffort;
export type CodexServiceTier = "standard" | "fast";
export type CodexPlanningMode = "off" | "inline_required" | "planner";
export type CodexExecutionMode = "inline_only" | "orchestrator_enabled" | "orchestrator_preferred";
export type CodexVoiceProgressVerbosity = "brief" | "normal" | "detailed";
export type CodexAppThreadRoutingMode = "per_task" | "control" | "subject_scoped" | "subject_scoped_rotate";

export function normalizeCodexReasoningEffort(value: unknown, fallback: CodexReasoningEffort = "medium"): CodexReasoningEffort {
  return normalizeCodexReasoningEffortToken(value, fallback);
}

export function normalizeCodexServiceTier(value: unknown, fallback: CodexServiceTier = "standard"): CodexServiceTier {
  return value === "fast" ? "fast" : fallback;
}

export function normalizeCodexPlanningMode(value: unknown, fallback: CodexPlanningMode = "planner"): CodexPlanningMode {
  return value === "off" || value === "inline_required" || value === "planner" ? value : fallback;
}

export function normalizeCodexExecutionMode(value: unknown, fallback: CodexExecutionMode = "inline_only"): CodexExecutionMode {
  return value === "inline_only" || value === "orchestrator_enabled" || value === "orchestrator_preferred" ? value : fallback;
}

export function normalizeCodexVoiceProgressVerbosity(value: unknown, fallback: CodexVoiceProgressVerbosity = "normal"): CodexVoiceProgressVerbosity {
  return value === "brief" || value === "normal" || value === "detailed" ? value : fallback;
}

export function normalizeCodexAppThreadRoutingMode(value: unknown, fallback: CodexAppThreadRoutingMode = "subject_scoped"): CodexAppThreadRoutingMode {
  return value === "per_task" || value === "control" || value === "subject_scoped" || value === "subject_scoped_rotate" ? value : fallback;
}
