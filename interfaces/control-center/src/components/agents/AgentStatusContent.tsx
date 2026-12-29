import { PageHeader } from "@/components/shell/PageHeader";
import { BrowserLink } from "@/components/browser/BrowserLinks";
import { deliveryBudgetText } from "@/lib/control-center/delivery-state";
import type { BrowserAgentDetail } from "@/lib/agent-browser";
import type { ControlCenterIndicators } from "@/lib/control-center/types";
import { AgentInteraction } from "./AgentInteraction";

function statusText(value: string | undefined) {
  if (!value) return "unknown";
  return value.replace(/_/g, " ");
}

export function AgentStatusContent({ agent, status }: { agent: BrowserAgentDetail; status?: ControlCenterIndicators }) {
  const directUrl = agent.url.tailscale || agent.url.local || agent.url.external;
  const canOpenDirect = agent.ui.activity === "active" && Boolean(directUrl);
  const noRuntimeRequired = agent.readiness.runtime.status === "not_applicable";
  // Stopped is the ordinary resting state of a service started from its card.
  const stopped = agent.readiness.status === "stopped";
  const result = agent.resultReadiness;
  const deliveryDetail = agent.lifecycle.delivery.runId
    ? `run ${agent.lifecycle.delivery.runId}${agent.lifecycle.delivery.phase ? ` · ${agent.lifecycle.delivery.phase}` : ""}`
    : agent.lifecycle.delivery.path || agent.lifecycle.delivery.reason || "not started";
  const caller = agent.communication?.caller;
  const provider = agent.communication?.provider;
  const readinessRows = [
    ...(caller ? [["Delegation", caller.ready ? "ready" : "unavailable",
      caller.delegationSwitch === "enabled" ? "Requested capabilities: " + caller.consumes.join(", ") : "Delegation is switched off for this instance."]] : []),
    ...(provider ? [["Offered capability", provider.ready ? "ready" : "unavailable",
      [provider.capabilityId, provider.verified, provider.available].filter(Boolean).join(" · ")]] : []),
    ...(agent.identity ? [["Identity", agent.identity.status, agent.identity.status === "conflict" ? "Contract and project identity need review" : agent.identity.status === "legacy" ? "Legacy attribution; approval is checked separately" : "Stable ID within this Pritha instance"]] : []),
    ["Folder", agent.folder.status, agent.folder.relativePath || agent.folder.name || "not available"],
    ["Outcome Spec", agent.lifecycle.outcome.status, agent.lifecycle.outcome.path || agent.lifecycle.outcome.reason || "not available"],
    ["Build history", agent.lifecycle.delivery.status, deliveryDetail],
    ...(result ? [
      ["Result verification", result.verification.status, `${result.verification.head?.slice(0, 12) || "Revision unavailable"} · ${result.verification.reason}`],
      ["User acceptance", result.acceptance.status, result.acceptance.at || "No confirmed acceptance receipt"],
      ["Trials", result.verification.counts ? `${result.verification.counts.passed}/${result.verification.counts.automated}` : "unknown", result.verification.counts ? `${result.verification.counts.operator} operator checks · canonical project` : "No current measurements"],
      ["Build candidate", result.candidate.status, `${result.candidate.head?.slice(0, 12) || "Revision unavailable"} · ${result.candidate.reason}`],
    ] : []),
    ...(agent.lifecycle.delivery.budget ? [["Build budget", agent.lifecycle.delivery.budget.usageStatus, deliveryBudgetText(agent.lifecycle.delivery.budget)]] : []),
    ["Health", stopped ? "not running" : agent.health.status, stopped ? "The process is stopped; health is checked again after Start." : agent.health.checkedUrl || agent.health.detail || "not checked"],
    ["Readiness", agent.readiness.status, agent.readiness.summary],
    ["Runtime service", agent.readiness.runtime.status, agent.readiness.runtime.detail],
    ["Access", agent.readiness.access.tailscale, agent.readiness.access.detail],
    ["Runtime", agent.control.executionMode, agent.control.reason],
    ["Operations", agent.operations.status, agent.operations.localUrl || agent.operations.issue || (noRuntimeRequired ? "The contract requires no managed service" : "manifest not available")],
  ];

  return (
    <div className="agent-status-page">
      {status ? <PageHeader
        title={agent.name}
        subtitle="Child agent status"
        variant="agents"
        status={status}
        showCountPill={false}
      /> : null}
      <section className="agent-status-hero">
        <div>
          <span className={`status-pill ${agent.ui.activity === "active" ? "alive" : "unknown"}`}>
            {noRuntimeRequired ? "On demand" : stopped ? "stopped" : statusText(agent.ui.activity)}
          </span>
          <h1>{agent.name}</h1>
          <p>{agent.mission}</p>
        </div>
        {canOpenDirect ? (
          <BrowserLink className="agent-status-primary-link" href={directUrl!}>
            Open Runtime
          </BrowserLink>
        ) : null}
      </section>
      <AgentInteraction agentId={agent.id}/>
      {agent.identity?.agentId && <a className="agent-status-primary-link" href={"/agents/connections?agent=" + encodeURIComponent(agent.identity.agentId)}>Review recommended connections</a>}
      <section className="agent-status-grid" aria-label="Agent readiness">
        {readinessRows.map(([label, value, detail]) => (
          <div className="agent-status-tile" key={label}>
            <span>{label}</span>
            <strong>{statusText(value)}</strong>
            <p>{detail}</p>
          </div>
        ))}
      </section>
      <section className="agent-status-note">
        <h2>{noRuntimeRequired ? "No persistent service required" : canOpenDirect ? "Runtime available" : stopped ? "Agent stopped" : "Runtime not open"}</h2>
        <p>
          {noRuntimeRequired
            ? "This result is used on demand. Its approved Trials and user acceptance are shown separately above; a running process or URL is not required by this contract."
            : canOpenDirect
            ? "The agent has an active local runtime. Use the runtime link for the agent surface, or return to Child Agents for Start/Stop controls."
            : stopped
            ? "The agent is not running, which is its normal state after Stop. Start it from Try this agent above or from its card in Child Agents."
            : "The agent has a Control Center record, but its runtime is not currently answering as an active service. Use Child Agents to run Start, Check, or remediation before opening the runtime URL."}
        </p>
      </section>
    </div>
  );
}
