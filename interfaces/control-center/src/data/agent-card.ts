import { browserRouteFromAgent } from "../lib/agent-browser";
import { iconForAgent } from "../components/agents/AgentIcon";
import type { AgentCardModel } from "./mockAgents";
import type { ControlCenterAgent } from "@/lib/control-center/types";

function deliveryLifecycleCard(agent: ControlCenterAgent): Pick<AgentCardModel, "lifecycleNote" | "lifecycleTone"> | null {
  if (agent.resultReadiness) {
    const run = agent.resultReadiness.run;
    return { lifecycleNote: run ? `Build ${run.id} · ${run.status.replaceAll("_", " ")}` : "No current delivery result", lifecycleTone: "muted" };
  }
  const value = agent.lifecycle.delivery.status;
  if (value === "accepted") return { lifecycleNote: "Delivery accepted", lifecycleTone: "ok" };
  if (value === "awaiting_acceptance") return { lifecycleNote: "Awaiting user acceptance", lifecycleTone: "update" };
  if (value === "verified") return { lifecycleNote: "Outcome machine-verified", lifecycleTone: "ok" };
  if (["created", "preparing", "building", "verifying", "correcting", "running"].includes(value)) return { lifecycleNote: `Outcome delivery · ${value.replace(/_/g, " ")}`, lifecycleTone: "update" };
  if (value === "paused" || value === "blocked") return { lifecycleNote: `Outcome delivery ${value}`, lifecycleTone: "update" };
  if (["failed", "abandoned", "cancelled"].includes(value)) return { lifecycleNote: `Delivery ${value}`, lifecycleTone: "update" };
  if (agent.lifecycle.outcome.status === "approved" && agent.lifecycle.outcome.approved) return { lifecycleNote: "Outcome approved · delivery not started", lifecycleTone: "update" };
  if (agent.lifecycle.outcome.status === "draft") return { lifecycleNote: "Outcome Spec needs approval", lifecycleTone: "update" };
  if (agent.lifecycle.outcome.status === "missing") return { lifecycleNote: "Legacy agent · Outcome Spec missing", lifecycleTone: "muted" };
  return null;
}

export function toCardAgent(agent: ControlCenterAgent): AgentCardModel {
  const delivery = deliveryLifecycleCard(agent);
  return {
    id: agent.id, name: agent.name, version: agent.version, versionStatus: agent.versionStatus, versionSource: agent.versionSource,
    browserRoute: browserRouteFromAgent(agent), description: agent.mission, state: agent.ui.state, activity: agent.ui.activity, url: agent.url.local, tailscaleUrl: agent.url.tailscale, externalUrl: agent.url.external,
    childModel: agent.childModel, neighboringProject: agent.neighboringProject, projectStage: agent.projectStage,
    agentKind: agent.agentKind, resultReadiness: agent.resultReadiness, runtimeReadiness: agent.readiness.runtime, readinessStatus: agent.readiness.status, healthStatus: agent.health.status,
    statusUrl: `/agents/${agent.id}`, interactionUrl:agent.operations.interactionUrl, updateStatus: agent.ui.updateStatus,
    issueText: agent.ui.issueText || (agent.versionStatus === "unavailable" ? "Assigned version unavailable" : undefined),
    lifecycleNote: delivery?.lifecycleNote || (agent.lifecycle.rollback.status === "ready" ? "Rollback snapshots available" : agent.lifecycle.snapshotPlan.status === "manual_only" ? "Snapshot draft available" : agent.lifecycle.snapshots.status === "unavailable" || agent.lifecycle.snapshots.count === 0 ? "No rollback snapshots" : undefined),
    lifecycleTone: delivery?.lifecycleTone || (agent.lifecycle.rollback.status === "ready" ? "ok" : "muted"),
    restorePlanStatus: agent.lifecycle.restorePlan.status === "ready" ? "ready" : agent.lifecycle.restorePlan.status === "planned" ? "planned" : "unavailable",
    rollbackStatus: agent.lifecycle.rollback.status === "ready" ? "ready" : agent.lifecycle.rollback.status === "planned" ? "planned" : "unavailable",
    credentials: { status: agent.credentials.status === "ready" || agent.credentials.status === "pending_auth" ? agent.credentials.status : "unavailable", required: agent.credentials.required, missingRequired: agent.credentials.missingRequired, total: agent.credentials.definitions.length },
    iconType: iconForAgent(agent), actionEnabled: agent.ui.actionEnabled, actionDisabledReason: agent.ui.actionDisabledReason, control: agent.control,
  };
}
