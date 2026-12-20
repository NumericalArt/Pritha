"use client";

import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import type { AgentCardModel } from "@/data/mockAgents";
import type { AccessMode } from "@/lib/access-mode";
import type { ControlCenterAgentSummary, ControlCenterStatus } from "@/lib/control-center/types";
import { AgentCard } from "./AgentCard";

function summaryState(agent: ControlCenterAgentSummary) {
  if (agent.issue) return agent.issue;
  if (agent.state === "missing") return agent.draft ? "Draft" : "Missing project";
  if (agent.draft) return "Draft";
  if (agent.state === "needs-check") return "Needs check";
  if (agent.activity === "active") return "Running";
  if (agent.onDemand) return "On demand";
  return agent.activity === "inactive" ? "Inactive" : "Project found";
}

type DetailControls = Pick<React.ComponentProps<typeof AgentCard>, "access" | "accessMode" | "onAction" | "onCredentials">;

function AgentDetails({ id, observedAt, ...controls }: { id: string; observedAt: string } & DetailControls) {
  const [detail, setDetail] = useState<AgentCardModel | null>(null);
  const [error, setError] = useState<"missing" | "unavailable" | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    fetch(`/api/agents/${encodeURIComponent(id)}?view=card`, { cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (response.status === 404) {
          if (!controller.signal.aborted) setError("missing");
          return;
        }
        if (!response.ok) throw new Error("agent_detail_unavailable");
        const { agent } = await response.json() as { agent: AgentCardModel };
        if (agent.id !== id) throw new Error("agent_detail_mismatch");
        if (!controller.signal.aborted) setDetail(agent);
      })
      .catch(() => { if (!controller.signal.aborted) setError("unavailable"); });
    return () => controller.abort();
  }, [id, observedAt, retry]);

  if (error === "missing") return <p role="status">This agent is no longer in the catalog. <button type="button" onClick={() => window.dispatchEvent(new Event("pritha:status-refresh"))}>Refresh list</button></p>;
  if (error) return <div role="alert">Could not load agent details. <button type="button" onClick={() => setRetry(value => value + 1)}>Retry</button></div>;
  if (!detail) return <p role="status">Loading agent details…</p>;
  return <AgentCard agent={detail} {...controls} />;
}

export function AgentsGrid({
  agents,
  observedAt,
  access,
  accessMode,
  onAgentAction,
  onAgentCredentials,
  onCreatePlan,
}: {
  agents: ControlCenterAgentSummary[];
  observedAt: string;
  access?: ControlCenterStatus["access"];
  accessMode?: AccessMode;
  onAgentAction?: (agent: AgentCardModel) => void;
  onAgentCredentials?: (agent: AgentCardModel) => void;
  onCreatePlan?: () => void;
}) {
  const [opened, setOpened] = useState<string | null>(null);
  return (
    <div className="agent-grid agent-directory">
      {agents.map(agent => {
        const expanded = opened === agent.id;
        const detailsId = `agent-detail-${agent.id}`;
        return (
          <article className="agent-card directory-card" key={agent.id} data-agent-id={agent.id} data-state={agent.state}>
            <h2 className="directory-heading">
              <button type="button" className="directory-toggle" aria-expanded={expanded}
                aria-controls={expanded ? detailsId : undefined} aria-label={`${expanded ? "Hide" : "Show"} details for ${agent.name}`}
                onClick={() => setOpened(expanded ? null : agent.id)}>
                <span className="directory-labels">
                  <strong>{agent.name}</strong>
                  <span>{summaryState(agent)}{agent.neighboringProject ? " · Neighboring project" : ""}</span>
                  {agent.childModel && <span>{agent.childModel.provider} · {agent.childModel.id}</span>}
                </span>
                {expanded ? <ChevronUp size={18} aria-hidden /> : <ChevronDown size={18} aria-hidden />}
              </button>
            </h2>
            {expanded && <div id={detailsId} className="directory-detail">
              <AgentDetails key={agent.id} id={agent.id} observedAt={observedAt} access={access} accessMode={accessMode}
                onAction={onAgentAction} onCredentials={onAgentCredentials} />
            </div>}
          </article>
        );
      })}
      <button className="add-agent-card" type="button" data-testid="create-agent-plan-button" onClick={onCreatePlan} title="Open a safe Task Chat planning handoff">
        <span className="add-symbol">+</span>
        <span>Open in Task Chat / Create Plan</span>
        <small>Contract first</small>
      </button>
    </div>
  );
}
