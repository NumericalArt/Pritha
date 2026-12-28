"use client";

import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clipboard,
  CheckCircle,
  ClipboardCheck,
  ExternalLink,
  KeyRound,
  Play,
  RefreshCcw,
  ShieldCheck,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import type { AgentCardModel } from "@/data/mockAgents";
import { getPrimaryAction } from "@/data/mockAgents";
import { copyTextToClipboard } from "@/lib/clipboard";
import { ACCESS_MODE_CHANGED_EVENT, type AccessMode, preferredAccessMode, readStoredAccessMode } from "@/lib/access-mode";
import type {
  ControlCenterCommandReadiness,
  ControlCenterAgentCredentialsResponse,
  ControlCenterFleetManualAuditResult,
  ControlCenterOperatorAction,
  ControlCenterOperatorActionPlan,
  ControlCenterOperatorActionResult,
  ControlCenterSecretDefinition,
  ControlCenterSecretMutationResult,
  ControlCenterSecretValidationResult,
  ControlCenterOverview,
  ControlCenterAgentSummary,
} from "@/lib/control-center/types";
import { AgentsGrid } from "./AgentsGrid";
import { AgentsRightRail } from "./RightRail";
import { PageHeader } from "../shell/PageHeader";

type AgentView = "active" | "drafts" | "all";

type PanelState = {
  plan?: ControlCenterOperatorActionPlan;
  result?: ControlCenterOperatorActionResult;
  loading: boolean;
  running: boolean;
  error?: string;
};

type RemovalPlanView = {
  removable: boolean;
  planHash: string;
  confirmationPhrase: string;
  blockers: Array<{ code: string; message: string }>;
  moves: Array<{ kind: string; label: string }>;
  communication?: { grants: Array<{ grantId: string }> };
};

type RemovalState = {
  open: boolean;
  loading: boolean;
  running: boolean;
  phrase: string;
  plan?: RemovalPlanView;
  error?: string;
  done?: { moved: number; archive: string; registryRebuilt?: boolean; grantsRevoked?: number; grantsNotRevoked?: number };
};

const REMOVAL_KIND_LABELS: Record<string, string> = { project: "project folder", memory: "documents", factory: "factory session", build: "build records", proposal: "proposal", enrollment: "capability enrollment" };

function removalSummary(moves: RemovalPlanView["moves"]) {
  const counts = new Map<string, number>();
  for (const move of moves) counts.set(move.kind, (counts.get(move.kind) || 0) + 1);
  return [...counts].map(([kind, count]) => `${count} ${REMOVAL_KIND_LABELS[kind] || kind}`).join(", ");
}

type CredentialMessage = {
  tone: "ok" | "warn" | "error";
  text: string;
};

type CredentialPanelState = {
  response?: ControlCenterAgentCredentialsResponse;
  loading: boolean;
  busySecret?: string;
  error?: string;
  inputs: Record<string, string>;
  messages: Record<string, CredentialMessage>;
};

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    cache: "no-store",
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init?.headers || {}),
    },
  });
  const json = (await response.json()) as T;
  if (!response.ok) {
    const message = json && typeof json === "object" && "error" in json ? String((json as { error?: unknown }).error) : response.statusText;
    throw new Error(message || `HTTP ${response.status}`);
  }
  if (init?.method && init.method !== "GET") window.dispatchEvent(new Event("pritha:status-refresh"));
  return json;
}

function actionLabel(action: ControlCenterOperatorAction) {
  if (action === "start") return "Start";
  if (action === "stop") return "Stop";
  if (action === "restore") return "Restore";
  return "Check";
}

function actionProgressLabel(action: ControlCenterOperatorAction) {
  if (action === "start") return "Starting...";
  if (action === "stop") return "Stopping...";
  if (action === "restore") return "Restoring...";
  return "Checking...";
}

function ActionIcon({ action }: { action: ControlCenterOperatorAction }) {
  if (action === "start") return <Play size={18} fill="currentColor" />;
  if (action === "stop") return <Square size={15} fill="currentColor" />;
  if (action === "restore") return <RefreshCcw size={18} />;
  return <ClipboardCheck size={18} />;
}

function CheckIcon({ status }: { status: "pass" | "warn" | "fail" }) {
  if (status === "pass") return <CheckCircle2 size={16} />;
  return <AlertTriangle size={16} />;
}

function resultText(result: ControlCenterOperatorActionResult) {
  if (result.execution) {
    const readiness = result.execution.readiness ? `; readiness: ${result.execution.readiness.status}` : "";
    const exit = result.execution.exitCode !== undefined && result.execution.exitCode !== null ? `; exit ${result.execution.exitCode}` : "";
    return `${actionLabel(result.action)} ${result.status}${exit}${readiness}`;
  }
  return `${result.status}: ${result.summary.passed} pass / ${result.summary.warnings} warn / ${result.summary.failed} fail`;
}

function executionLabel(plan?: ControlCenterOperatorActionPlan) {
  if (!plan) return "Plan only";
  if (plan.control.executionMode === "executable") return "Executable";
  if (plan.control.executionMode === "manual_only") return "Manual only";
  if (plan.control.executionMode === "codex_plan") return "Task Chat plan";
  if (plan.control.executionMode === "unavailable") return "Unavailable";
  return "Plan only";
}

function commandReadinessLabel(readiness?: ControlCenterCommandReadiness) {
  if (readiness === "structured_executable") return "structured executable";
  if (readiness === "human_instruction") return "human instruction";
  if (readiness === "legacy_declared") return "legacy declared";
  return "missing";
}

function secretStatusLabel(definition: ControlCenterSecretDefinition) {
  if (definition.status === "configured") return "Configured";
  if (definition.status === "missing") return "Missing";
  if (definition.status === "optional") return "Optional";
  return "Unavailable";
}

function secretProviderLabel(definition: ControlCenterSecretDefinition) {
  if (definition.provider === "openai") return "OpenAI";
  if (definition.provider === "telegram") return "Telegram";
  if (definition.provider === "anthropic") return "Anthropic";
  if (definition.provider === "neuraldeep") return "NeuralDeep";
  if (definition.provider === "openrouter") return "OpenRouter";
  if (definition.provider === "whatsapp") return "WhatsApp";
  if (definition.provider === "codex_external") return "External task runtime";
  return "Generic";
}

function browserExposureLabel(definition: ControlCenterSecretDefinition) {
  if (definition.browserExposure === "server_only") return "Server only";
  if (definition.browserExposure === "ephemeral_only") return "Ephemeral only";
  if (definition.browserExposure === "client_allowed") return "Client allowed";
  return "Never";
}

function credentialsSummaryLabel(response?: ControlCenterAgentCredentialsResponse) {
  if (!response) return "Loading";
  const credentials = response.credentials;
  if (credentials.status === "ready") return "Ready";
  if (credentials.missingRequired) return `${credentials.missingRequired} missing`;
  if (!credentials.definitions.length) return "No definitions";
  return String(credentials.status);
}

export function AgentsOperatorExperience({ status, agents }: { status: ControlCenterOverview; agents: ControlCenterAgentSummary[] }) {
  const router = useRouter();
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const selectedAgent = agents.find(agent => agent.id === selectedAgentId);
  const [selectedAction, setSelectedAction] = useState<ControlCenterOperatorAction>("check");
  const [panel, setPanel] = useState<PanelState>({ loading: false, running: false });
  const [removal, setRemoval] = useState<RemovalState>({ open: false, loading: false, running: false, phrase: "" });
  const [agentView, setAgentView] = useState<AgentView>("all");
  const [createPlanOpen, setCreatePlanOpen] = useState(false);
  const [createPlanCopyStatus, setCreatePlanCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const [credentialsAgentId, setCredentialsAgentId] = useState<string | null>(null);
  const credentialsAgent = agents.find(agent => agent.id === credentialsAgentId);
  const [credentialsPanel, setCredentialsPanel] = useState<CredentialPanelState>({
    loading: false,
    inputs: {},
    messages: {},
  });
  const [manualAuditRunning, setManualAuditRunning] = useState(false);
  const [manualAuditResult, setManualAuditResult] = useState<ControlCenterFleetManualAuditResult | undefined>();
  const [manualAuditError, setManualAuditError] = useState<string | undefined>();
  const [accessMode, setAccessMode] = useState<AccessMode>(() => preferredAccessMode(status.access));
  const activeAgents = useMemo(() => agents.filter((agent) => !agent.draft), [agents]);
  const draftAgents = useMemo(() => agents.filter((agent) => agent.draft), [agents]);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const scope = agentView === "drafts" ? draftAgents : agentView === "all" ? agents : activeAgents;
  const search = query.trim().toLowerCase();
  const visibleAgents = scope.filter(agent => {
    const matchesText = [agent.name, agent.childModel?.provider, agent.childModel?.id].some(value => value?.toLowerCase().includes(search));
    const matchesState = filter === "all" || (filter === "neighbor" ? agent.neighboringProject :
      filter === "owned" ? !agent.neighboringProject : filter === "failed" ? agent.healthStatus === "failed" : agent.activity === filter);
    return matchesText && matchesState;
  });

  function openAction(agent: AgentCardModel) {
    setSelectedAgentId(agent.id);
    setSelectedAction(getPrimaryAction(agent));
    setPanel({ loading: true, running: false });
    setRemoval({ open: false, loading: false, running: false, phrase: "" });
  }

  function closeAction() {
    setSelectedAgentId(null);
    setPanel({ loading: false, running: false });
    setRemoval({ open: false, loading: false, running: false, phrase: "" });
  }

  async function loadRemovalPlan(agentId: string) {
    setRemoval({ open: true, loading: true, running: false, phrase: "" });
    try {
      const response = await fetch(`/api/agents/${agentId}/remove`, { cache: "no-store" });
      const json = await response.json();
      if (!response.ok) throw new Error(json?.message || json?.error || `HTTP ${response.status}`);
      setRemoval({ open: true, loading: false, running: false, phrase: "", plan: json as RemovalPlanView });
    } catch (error) {
      setRemoval({ open: true, loading: false, running: false, phrase: "", error: error instanceof Error ? error.message : "Removal plan unavailable" });
    }
  }

  async function runRemoval() {
    if (!selectedAgent || !removal.plan?.removable || removal.phrase.trim() !== removal.plan.confirmationPhrase) return;
    setRemoval((current) => ({ ...current, running: true, error: undefined }));
    try {
      const response = await fetch(`/api/agents/${selectedAgent.id}/remove`, {
        method: "POST", cache: "no-store", headers: { "content-type": "application/json" },
        body: JSON.stringify({ planHash: removal.plan.planHash, confirmation: removal.phrase.trim() }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json?.message || json?.error || `HTTP ${response.status}`);
      setRemoval((current) => ({ ...current, running: false, done: { moved: json.moved, archive: json.archive, registryRebuilt: json.registryRebuilt, grantsRevoked: json.grantsRevoked, grantsNotRevoked: json.grantsNotRevoked } }));
      window.dispatchEvent(new Event("pritha:status-refresh"));
      router.refresh();
    } catch (error) {
      setRemoval((current) => ({ ...current, running: false, error: error instanceof Error ? error.message : "Removal failed" }));
    }
  }

  function openCredentials(agent: AgentCardModel) {
    setCredentialsAgentId(agent.id);
    setCredentialsPanel({ loading: true, inputs: {}, messages: {} });
  }

  function closeCredentials() {
    setCredentialsAgentId(null);
    setCredentialsPanel({ loading: false, inputs: {}, messages: {} });
  }

  async function loadPlan(agentId: string, action: ControlCenterOperatorAction) {
    setPanel((current) => ({ ...current, loading: true, error: undefined, result: undefined }));
    try {
      const plan = await fetchJson<ControlCenterOperatorActionPlan>(`/api/agents/${agentId}/actions/${action}/plan`);
      setPanel({ plan, loading: false, running: false });
    } catch (error) {
      setPanel({ loading: false, running: false, error: error instanceof Error ? error.message : "Action plan unavailable" });
    }
  }

  async function runManualCheck() {
    if (!selectedAgent) return;
    setPanel((current) => ({ ...current, running: true, error: undefined }));
    try {
      const result = await fetchJson<ControlCenterOperatorActionResult>(`/api/agents/${selectedAgent.id}/actions/check`, {
        method: "POST",
      });
      setPanel((current) => ({ ...current, result, running: false }));
      router.refresh();
    } catch (error) {
      setPanel((current) => ({ ...current, running: false, error: error instanceof Error ? error.message : "Manual check failed" }));
    }
  }

  async function runRuntimeAction() {
    if (!selectedAgent || (selectedAction !== "start" && selectedAction !== "stop")) return;
    const plan = panel.plan;
    if (!plan?.actionEnabled || plan.agent.id !== selectedAgent.id || plan.action !== selectedAction) return;
    const needsConfirmation = plan.requiresConfirmation === true;
    const requiredPhrase = panel.plan?.confirmation?.requiredPhrase || "";
    if (needsConfirmation && !requiredPhrase) return;
    setPanel((current) => ({ ...current, running: true, error: undefined }));
    try {
      const result = await fetchJson<ControlCenterOperatorActionResult>(`/api/agents/${selectedAgent.id}/actions/${selectedAction}`, {
        method: "POST",
        body: JSON.stringify({ confirmation: needsConfirmation ? requiredPhrase : "" }),
      });
      setPanel((current) => ({ ...current, result, running: false }));
      router.refresh();
      await loadPlan(selectedAgent.id, selectedAction);
      setPanel((current) => ({ ...current, result }));
    } catch (error) {
      setPanel((current) => ({ ...current, running: false, error: error instanceof Error ? error.message : `${actionLabel(selectedAction)} failed` }));
    }
  }

  async function runFleetManualAudit() {
    setManualAuditRunning(true);
    setManualAuditError(undefined);
    try {
      const result = await fetchJson<ControlCenterFleetManualAuditResult>("/api/agents/actions/manual-audit", {
        method: "POST",
      });
      setManualAuditResult(result);
      router.refresh();
    } catch (error) {
      setManualAuditError(error instanceof Error ? error.message : "Manual audit failed");
    } finally {
      setManualAuditRunning(false);
    }
  }

  async function loadCredentials(agentId: string) {
    setCredentialsPanel((current) => ({ ...current, loading: true, error: undefined }));
    try {
      const response = await fetchJson<ControlCenterAgentCredentialsResponse>(`/api/agents/${agentId}/credentials`);
      setCredentialsPanel((current) => ({ ...current, response, loading: false, error: undefined }));
    } catch (error) {
      setCredentialsPanel((current) => ({
        ...current,
        loading: false,
        error: error instanceof Error ? error.message : "Credentials unavailable",
      }));
    }
  }

  function updateCredentialInput(name: string, value: string) {
    setCredentialsPanel((current) => ({
      ...current,
      inputs: {
        ...current.inputs,
        [name]: value,
      },
    }));
  }

  function credentialMessage(name: string, message: CredentialMessage) {
    setCredentialsPanel((current) => ({
      ...current,
      messages: {
        ...current.messages,
        [name]: message,
      },
    }));
  }

  async function saveCredential(name: string) {
    if (!credentialsAgentId) return;
    const value = credentialsPanel.inputs[name] || "";
    if (!value.trim()) {
      credentialMessage(name, { tone: "error", text: "Paste a value before saving." });
      return;
    }
    setCredentialsPanel((current) => ({ ...current, busySecret: name, error: undefined }));
    const definition=credentialsPanel.response?.credentials.definitions.find(item=>item.name===name),selection=definition?.providerConfiguration;
    const expectedProviderConfiguration=selection?.status==='selected'?{modelId:selection.modelId,baseUrl:selection.baseUrl,storageTarget:definition?.storageTarget}:undefined;
    try {
      const result = await fetchJson<ControlCenterSecretMutationResult>(`/api/agents/${credentialsAgentId}/credentials/${encodeURIComponent(name)}`, {
        method: "PUT",
        body: JSON.stringify({ value,expectedProviderConfiguration }),
      });
      setCredentialsPanel((current) => ({
        ...current,
        busySecret: undefined,
        inputs: { ...current.inputs, [name]: "" },
      }));
      credentialMessage(name, { tone: "ok", text: `${result.secret.name} saved as ${result.secret.maskedValue || "configured"}.` });
      await loadCredentials(credentialsAgentId);
      router.refresh();
    } catch (error) {
      setCredentialsPanel((current) => ({ ...current, busySecret: undefined }));
      credentialMessage(name, { tone: "error", text: error instanceof Error ? error.message : "Save failed." });
    }
  }

  async function removeCredential(name: string) {
    if (!credentialsAgentId) return;
    setCredentialsPanel((current) => ({ ...current, busySecret: name, error: undefined }));
    try {
      await fetchJson<ControlCenterSecretMutationResult>(`/api/agents/${credentialsAgentId}/credentials/${encodeURIComponent(name)}`, {
        method: "DELETE",
      });
      setCredentialsPanel((current) => ({
        ...current,
        busySecret: undefined,
        inputs: { ...current.inputs, [name]: "" },
      }));
      credentialMessage(name, { tone: "warn", text: `${name} removed from the private store.` });
      await loadCredentials(credentialsAgentId);
      router.refresh();
    } catch (error) {
      setCredentialsPanel((current) => ({ ...current, busySecret: undefined }));
      credentialMessage(name, { tone: "error", text: error instanceof Error ? error.message : "Remove failed." });
    }
  }

  async function validateCredential(name: string) {
    if (!credentialsAgentId) return;
    setCredentialsPanel((current) => ({ ...current, busySecret: name, error: undefined }));
    try {
      const result = await fetchJson<ControlCenterSecretValidationResult>(`/api/agents/${credentialsAgentId}/credentials/${encodeURIComponent(name)}/validate`, {
        method: "POST",
      });
      const failed = result.checks.filter((check) => check.status === "fail").length;
      const warnings = result.checks.filter((check) => check.status === "warn").length;
      setCredentialsPanel((current) => ({ ...current, busySecret: undefined }));
      credentialMessage(name, {
        tone: failed ? "error" : warnings ? "warn" : "ok",
        text: `${result.secret.status}: ${result.checks.length - failed - warnings} pass / ${warnings} warn / ${failed} fail`,
      });
    } catch (error) {
      setCredentialsPanel((current) => ({ ...current, busySecret: undefined }));
      credentialMessage(name, { tone: "error", text: error instanceof Error ? error.message : "Validation failed." });
    }
  }

  async function copyCreatePlanPrompt() {
    const prompt = [
      "Create a safe child-agent plan for Pritha.",
      "Start with an agent-contract. Do not scaffold, write secrets, install services, start processes, or enable cron/launchd without explicit approval.",
      "Define mission, runtime class, interfaces, deployment target, isolation, operations, required secrets, tests, and handoff criteria.",
    ].join("\n");
    const ok = await copyTextToClipboard(prompt);
    setCreatePlanCopyStatus(ok ? "copied" : "failed");
    window.setTimeout(() => setCreatePlanCopyStatus("idle"), 1600);
  }

  useEffect(() => {
    if (!selectedAgentId) return;
    void loadPlan(selectedAgentId, selectedAction);
  }, [selectedAgentId, selectedAction]);

  useEffect(() => {
    if (!credentialsAgentId) return;
    void loadCredentials(credentialsAgentId);
  }, [credentialsAgentId]);

  useEffect(() => {
    const syncAccessMode = () => setAccessMode(preferredAccessMode(status.access, readStoredAccessMode()));
    syncAccessMode();
    window.addEventListener("storage", syncAccessMode);
    window.addEventListener(ACCESS_MODE_CHANGED_EVENT, syncAccessMode);
    return () => {
      window.removeEventListener("storage", syncAccessMode);
      window.removeEventListener(ACCESS_MODE_CHANGED_EVENT, syncAccessMode);
    };
  }, [status.access]);

  const selectedActionLabel = panel.plan?.control.label || actionLabel(selectedAction);
  const runtimeAction = selectedAction === "start" || selectedAction === "stop";
  const requiredPhrase = runtimeAction ? panel.plan?.confirmation?.requiredPhrase || "" : "";
  const runtimeActionEnabled = Boolean(runtimeAction && panel.plan?.actionEnabled && !panel.running && (!panel.plan.requiresConfirmation || requiredPhrase));

  return (
    <>
      <div className="agents-catalog">
        <PageHeader
          title="Child Agents"
          subtitle="Pritha remembers. You control."
          count={status.counts.childAgents}
          variant="agents"
          status={status}
          showCountPill={false}
        />
        <div className="agents-page">
          <div className="agents-layout">
            <section className="agents-main">
              <div className="agents-toolbar" aria-label="Agent filters" data-testid="agent-filter-toolbar">
                <div>
                  <strong>{visibleAgents.length} shown</strong>
                  <span>{draftAgents.length ? `${draftAgents.length} draft${draftAgents.length === 1 ? "" : "s"}` : "No drafts"}</span>
                </div>
                <div className="agent-view-toggle" role="group" aria-label="Agent view">
                  <button
                    className={agentView === "active" ? "active" : ""}
                    type="button"
                    data-filter="active"
                    aria-pressed={agentView === "active"}
                    onClick={(event) => {
                      event.preventDefault();
                      setAgentView("active");
                    }}
                  >
                    Active
                  </button>
                  <button
                    className={agentView === "drafts" ? "active" : ""}
                    type="button"
                    data-filter="drafts"
                    aria-pressed={agentView === "drafts"}
                    onClick={(event) => {
                      event.preventDefault();
                      setAgentView("drafts");
                    }}
                    disabled={!draftAgents.length}
                  >
                    Drafts
                  </button>
                  <button
                    className={agentView === "all" ? "active" : ""}
                    type="button"
                    data-filter="all"
                    aria-pressed={agentView === "all"}
                    onClick={(event) => {
                      event.preventDefault();
                      setAgentView("all");
                    }}
                  >
                    All
                  </button>
                </div>
              </div>
              <div className="catalog-filters">
                <a href="/agents/connections">Agent connections</a>
                <a href="/agents/family-memory">Family memory</a>
                <label>Search agents <input type="search" value={query} placeholder="Name, provider or model" onChange={event => setQuery(event.target.value)} /></label>
                <label>Show <select value={filter} onChange={event => setFilter(event.target.value)}>
                  <option value="all">All states and projects</option><option value="active">Running</option><option value="inactive">Inactive</option>
                  <option value="failed">Failed health check</option><option value="owned">Catalog agents</option><option value="neighbor">Neighboring projects</option>
                </select></label>
              </div>
              <AgentsGrid
                agents={visibleAgents}
                observedAt={status.generatedAt}
                access={status.access}
                accessMode={accessMode}
                onAgentAction={openAction}
                onAgentCredentials={openCredentials}
                onCreatePlan={() => setCreatePlanOpen(true)}
              />
            </section>
            <AgentsRightRail
              status={status}
              onManualAudit={() => void runFleetManualAudit()}
              manualAuditRunning={manualAuditRunning}
              manualAuditResult={manualAuditResult}
              manualAuditError={manualAuditError}
            />
          </div>
        </div>
      </div>
      {selectedAgent ? (
        <div className="operator-action-overlay" role="presentation" onMouseDown={(event) => (event.target === event.currentTarget ? closeAction() : undefined)}>
          <aside className="operator-action-panel" aria-label={`${selectedActionLabel} for ${selectedAgent.name}`}>
            <div className="operator-action-header">
              <div className={`operator-action-icon ${selectedAction}`}>
                <ActionIcon action={selectedAction} />
              </div>
              <div>
                <span>Operator Action</span>
                <h2>{selectedActionLabel} {selectedAgent.name}</h2>
              </div>
              <button className="icon-button" type="button" aria-label="Close action panel" onClick={closeAction}>
                <X size={18} />
              </button>
            </div>

            <div className="operator-action-status-grid">
              <div>
                <span>Status</span>
                <strong>{panel.plan?.status || (panel.loading ? "Loading" : "Unavailable")}</strong>
              </div>
              <div>
                <span>Execution</span>
                <strong>{executionLabel(panel.plan)}</strong>
              </div>
              <div>
                <span>Target</span>
                <strong>{panel.plan?.target.kind || "none"}</strong>
              </div>
              <div>
                <span>Runtime</span>
                <strong>{panel.plan?.control.runtimeKind || "unknown"}</strong>
              </div>
              <div>
                <span>Start command</span>
                <strong>{commandReadinessLabel(panel.plan?.control.commandReadiness.start)}</strong>
              </div>
              <div>
                <span>Stop command</span>
                <strong>{commandReadinessLabel(panel.plan?.control.commandReadiness.stop)}</strong>
              </div>
            </div>

            {panel.error ? <div className="operator-action-message error">{panel.error}</div> : null}
            {panel.result ? <div className="operator-action-message ok">{resultText(panel.result)}</div> : null}

            <section className="operator-action-section">
              <h3>Preflight</h3>
              <div className="operator-check-list">
                {panel.plan?.checks.map((check) => (
                  <div className={`operator-check-row ${check.status}`} key={check.id}>
                    <CheckIcon status={check.status} />
                    <span>{check.label}</span>
                    <small>{check.detail}</small>
                  </div>
                ))}
                {panel.loading ? <div className="operator-empty">Loading action plan...</div> : null}
              </div>
            </section>

            <section className="operator-action-section">
              <h3>Plan</h3>
              <div className="operator-plan-list">
                {panel.plan?.steps.map((step) => (
                  <div key={step}>{step}</div>
                ))}
              </div>
            </section>

            {panel.plan?.blockers.length ? (
              <section className="operator-action-section">
                <h3>Blockers</h3>
                <div className="operator-plan-list warn">
                  {panel.plan.blockers.map((blocker) => (
                    <div key={blocker}>{blocker}</div>
                  ))}
                </div>
              </section>
            ) : null}

            <section className="operator-action-section">
              <h3>Safety</h3>
              <div className="operator-safety-note">
                <ShieldCheck size={17} />
                <span>{panel.plan?.warnings[0] || "No runtime mutation is available without an explicit backend."}</span>
              </div>
              {panel.plan?.risks[0] ? (
                <div className="operator-safety-note muted">
                  <Activity size={17} />
                  <span>{panel.plan.risks[0]}</span>
                </div>
              ) : null}
            </section>

            <section className="operator-action-section agent-removal" data-testid="agent-removal">
              <h3>Remove agent</h3>
              {removal.done ? (
                <div className="operator-action-message ok">
                  Removed. {removal.done.moved} items moved to {removal.done.archive}; they can be restored from there.
                  {removal.done.registryRebuilt === false ? " The registry could not be rebuilt now; it updates on the next rebuild." : ""}
                  {removal.done.grantsRevoked ? ` Grants revoked: ${removal.done.grantsRevoked}; a restore does not bring them back.` : ""}
                  {removal.done.grantsNotRevoked ? ` Grants that could not be revoked: ${removal.done.grantsNotRevoked}; they are revoked before any restore.` : ""}
                </div>
              ) : !removal.open ? (
                <button className="outline-button compact danger" type="button" onClick={() => void loadRemovalPlan(selectedAgent.id)}>
                  <Trash2 size={16} />
                  Remove agent…
                </button>
              ) : removal.loading ? (
                <div className="operator-empty">Checking what belongs to this agent…</div>
              ) : removal.error && !removal.plan ? (
                <div className="operator-action-message error">{removal.error}</div>
              ) : removal.plan && !removal.plan.removable ? (
                <div className="operator-plan-list warn">
                  {removal.plan.blockers.map((blocker) => <div key={blocker.code}>{blocker.message}</div>)}
                </div>
              ) : removal.plan ? (
                <div className="agent-removal-confirm">
                  <p>
                    Moves {removalSummary(removal.plan.moves)} into Pritha&apos;s archive. Nothing is deleted, and the agent can be restored from the archive.
                    {removal.plan.communication?.grants.length ? ` Grants between this agent and other agents are revoked for good (${removal.plan.communication.grants.length}): a restore does not bring them back.` : ""}
                  </p>
                  <label>
                    <span>Type <code>{removal.plan.confirmationPhrase}</code> to confirm</span>
                    <input
                      type="text"
                      value={removal.phrase}
                      autoComplete="off"
                      spellCheck={false}
                      onChange={(event) => setRemoval((current) => ({ ...current, phrase: event.target.value }))}
                    />
                  </label>
                  {removal.error ? <div className="operator-action-message error">{removal.error}</div> : null}
                  <button
                    className="primary-action-button compact danger"
                    type="button"
                    disabled={removal.running || removal.phrase.trim() !== removal.plan.confirmationPhrase}
                    onClick={() => void runRemoval()}
                  >
                    <Trash2 size={16} />
                    {removal.running ? "Removing…" : "Remove"}
                  </button>
                </div>
              ) : null}
            </section>

            <div className="operator-action-footer">
              <button className="outline-button compact" type="button" onClick={closeAction}>
                Close
              </button>
              {runtimeAction ? (
                <div className="operator-footer-actions">
                  <button className="outline-button compact" type="button" disabled={panel.running} onClick={() => void runManualCheck()}>
                    <ClipboardCheck size={16} />
                    Check
                  </button>
                  <button className="primary-action-button compact" type="button" disabled={!runtimeActionEnabled} onClick={() => void runRuntimeAction()}>
                    <ActionIcon action={selectedAction} />
                    {panel.running ? actionProgressLabel(selectedAction) : actionLabel(selectedAction)}
                  </button>
                </div>
              ) : (
                <button className="primary-action-button compact" type="button" disabled={panel.running} onClick={() => void runManualCheck()}>
                  <ClipboardCheck size={16} />
                  {panel.running ? "Checking..." : "Run Manual Check"}
                </button>
              )}
            </div>
          </aside>
        </div>
      ) : null}

      {credentialsAgent ? (
        <div className="operator-action-overlay" role="presentation" onMouseDown={(event) => (event.target === event.currentTarget ? closeCredentials() : undefined)}>
          <aside className="operator-action-panel credentials-panel" data-testid="credentials-panel" data-agent-id={credentialsAgent.id} aria-label={`Credentials for ${credentialsAgent.name}`}>
            <div className="operator-action-header">
              <div className="operator-action-icon check">
                <KeyRound size={18} />
              </div>
              <div>
                <span>Per-Agent Credentials</span>
                <h2>{credentialsAgent.name}</h2>
              </div>
              <button className="icon-button" type="button" aria-label="Close credentials panel" onClick={closeCredentials}>
                <X size={18} />
              </button>
            </div>

            <div className="operator-action-status-grid credentials-summary-grid">
              <div>
                <span>Status</span>
                <strong>{credentialsSummaryLabel(credentialsPanel.response)}</strong>
              </div>
              <div>
                <span>Required</span>
                <strong>
                  {credentialsPanel.response
                    ? `${credentialsPanel.response.credentials.configuredRequired}/${credentialsPanel.response.credentials.required}`
                    : "Loading"}
                </strong>
              </div>
              <div>
                <span>Storage</span>
                <strong>{credentialsPanel.response?.credentials.storage.target || ".env.local"}</strong>
              </div>
            </div>

            {credentialsPanel.error ? <div className="operator-action-message error">{credentialsPanel.error}</div> : null}

            <section className="operator-action-section">
              <h3>Secret Definitions</h3>
              <div className="credential-list">
                {credentialsPanel.loading ? <div className="operator-empty">Loading credential metadata...</div> : null}
                {credentialsPanel.response?.credentials.definitions.map((definition) => {
                  const busy = credentialsPanel.busySecret === definition.name;
                  const message = credentialsPanel.messages[definition.name];
                  return (
                    <div className={`credential-row ${definition.status}`} key={definition.name}>
                      <div className="credential-row-header">
                        <div>
                          <strong>{definition.label}</strong>
                          <span>{definition.name}</span>
                        </div>
                        <small>{secretStatusLabel(definition)}</small>
                      </div>
                      <div className="credential-meta-grid">
                        <span>{secretProviderLabel(definition)}</span>
                        <span>{definition.required ? "Required" : "Optional"}</span>
                        <span>{browserExposureLabel(definition)}</span>
                        <span>{definition.maskedValue || "Not configured"}</span>
                      </div>
                      {definition.note ? <p>{definition.note}</p> : null}
                      <label className="credential-input-label">
                        <span>{definition.configured ? "Replace value" : "Secret value"}</span>
                        <input
                          type="password"
                          value={credentialsPanel.inputs[definition.name] || ""}
                          onChange={(event) => updateCredentialInput(definition.name, event.target.value)}
                          placeholder={definition.configured ? "Paste a new value to replace" : "Paste secret value"}
                          autoComplete="off"
                          spellCheck={false}
                          disabled={!definition.canWrite || busy}
                        />
                      </label>
                      {message ? <div className={`credential-message ${message.tone}`}>{message.text}</div> : null}
                      <div className="credential-actions">
                        <button className="primary-action-button compact" type="button" disabled={!definition.canWrite || busy} onClick={() => void saveCredential(definition.name)}>
                          <KeyRound size={15} />
                          {busy ? "Working..." : "Save"}
                        </button>
                        <button className="outline-button compact" type="button" disabled={busy || !definition.configured} onClick={() => void validateCredential(definition.name)}>
                          Validate
                        </button>
                        <button className="outline-button compact danger" type="button" disabled={busy || !definition.canRemove} onClick={() => void removeCredential(definition.name)}>
                          <Trash2 size={15} />
                          Remove
                        </button>
                      </div>
                    </div>
                  );
                })}
                {credentialsPanel.response && !credentialsPanel.response.credentials.definitions.length ? (
                  <div className="operator-empty">No credential definitions found for this agent.</div>
                ) : null}
              </div>
            </section>

            <section className="operator-action-section">
              <h3>Safety</h3>
              <div className="operator-safety-note">
                <ShieldCheck size={17} />
                <span>Values are written only to the child agent private `.env.local` file with mode 0600. API responses return readiness and masked suffix only.</span>
              </div>
              <div className="operator-safety-note muted">
                <Activity size={17} />
                <span>Task runtime authentication stays external. Do not paste subscription credentials here.</span>
              </div>
            </section>

            <div className="operator-action-footer">
              <button className="outline-button compact" type="button" onClick={closeCredentials}>
                Close
              </button>
              <button className="primary-action-button compact" type="button" onClick={() => credentialsAgentId && void loadCredentials(credentialsAgentId)}>
                <RefreshCcw size={16} />
                Refresh
              </button>
            </div>
          </aside>
        </div>
      ) : null}

      {createPlanOpen ? (
        <div className="operator-action-overlay" role="presentation" onMouseDown={(event) => (event.target === event.currentTarget ? setCreatePlanOpen(false) : undefined)}>
          <aside className="operator-action-panel create-plan-panel" aria-label="Open in Task Chat / Create Plan">
            <div className="operator-action-header">
              <div className="operator-action-icon check">
                <ExternalLink size={18} />
              </div>
              <div>
                <span>Planning Handoff</span>
                <h2>Open in Task Chat / Create Plan</h2>
              </div>
              <button className="icon-button" type="button" aria-label="Close create plan panel" onClick={() => setCreatePlanOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <section className="operator-action-section">
              <h3>Plan Contract</h3>
              <div className="operator-plan-list">
                <div>Create an agent-contract first.</div>
                <div>Define runtime, interfaces, deployment, isolation, secrets and tests.</div>
                <div>No scaffold, service install or secret write happens from this card.</div>
              </div>
            </section>

            <section className="operator-action-section">
              <h3>Safety</h3>
              <div className="operator-safety-note">
                <ShieldCheck size={17} />
                <span>Task Chat prepares a plan or manifest proposal. Runtime actions require later confirmation.</span>
              </div>
            </section>

            <div className="operator-action-footer">
              <button className="outline-button compact" type="button" onClick={() => setCreatePlanOpen(false)}>
                Close
              </button>
              <button className="primary-action-button compact" type="button" onClick={() => void copyCreatePlanPrompt()}>
                {createPlanCopyStatus === "copied" ? <CheckCircle size={16} /> : <Clipboard size={16} />}
                {createPlanCopyStatus === "copied" ? "Copied" : createPlanCopyStatus === "failed" ? "Copy Failed" : "Copy Prompt"}
              </button>
            </div>
          </aside>
        </div>
      ) : null}
    </>
  );
}
