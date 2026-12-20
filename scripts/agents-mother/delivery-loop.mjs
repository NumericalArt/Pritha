import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import {createHash} from 'node:crypto';
import path from "node:path";
import { acquireFileLock, atomicWriteFile } from "../lib/atomic-file.mjs";
import { today } from "../lib/date.mjs";
import { resolvePrithaAgentMemoryRoot, resolvePrithaStatePathFrom, resolvePrithaRoot } from "../lib/paths.mjs";
import {FactoryBudget, factoryBudgetForRun} from "./factory-budget.mjs";
import { redactFilesystemPaths } from "../lib/redaction.mjs";
import { parseFrontmatterData } from "../lib/frontmatter.mjs";
import { readBoundedRegularFile } from "../lib/safe-file-read.mjs";
import { slug } from "../lib/slug.mjs";
import { writeLifecycleReport } from "./lifecycle-report.mjs";
import { authoredAgentId } from "./identity.mjs";
import { contractFingerprint } from "./contract.mjs";
import { createBuildExecutor } from "./build-executors.mjs";
import { preparedTrialInputFiles } from "./prepared-trial-inputs.mjs";
import {
  DELIVERY_ACTIVE_STATUSES,
  accountDeliveryExecutorResult as accountExecutorResult,
  settleDeliveryUsageAtReservation,
  deliveryUsageSettleable,
  budgetBlocker,
  recordedDeliveryBudgetBlocker,
  deliveryUsageStatus,
  deliveryTokenPreflight,
  grantDeliveryBudget,
  claimDeliveryTarget,
  createDeliveryLedger,
  deliveryTargetClaimPath,
  readDeliveryLedger,
  recordDeliveryFailure,
  releaseDeliveryTarget,
  targetKey,
  transitionDelivery,
  typedBlocker,
  updateDeliveryLedger,
} from "./delivery-ledger.mjs";
import {
  captureProtectedTrialInputs,
  cleanupDeliveryWorktree,
  commitVerifiedCheckpoint,
  discardDeliveryIteration,
  DeliveryWorkspaceError,
  prepareDeliveryWorktree,
  installPreparedTrialInputs,
  planDeliveryWorktreeCleanup,
  readDeliveryWorktree,
  verifyProtectedTrialInputs,
} from "./delivery-worktree.mjs";
import { compileOutcomeSpec, TRIAL_PLAN_SCHEMA, verifyCompiledTrialPlan, verifyOutcomeApproval } from "./outcome-spec.mjs";
import { runTrialPlan, verifyTrialResultFreshness } from "./trial-runner.mjs";
import { hostTrialGuidance } from "./host-trial-guidance.mjs";

export class DeliveryLoopError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "DeliveryLoopError";
    this.code = code;
    this.details = details;
  }
}

async function withDeliveryExecution(runRoot, work) {
  let lock;
  try { lock = acquireFileLock(path.join(runRoot, "delivery-execution")); }
  catch { throw new DeliveryLoopError("delivery_running", "This run is already being handled. Reconnect to its existing progress; no second execution was started."); }
  try { return await work(); } finally { lock.release(); }
}

function hostVerificationAllowed(budget) {
  if (deliveryUsageStatus(budget) === "complete") return true;
  return !budget.legacy_usage_unverified && budget.unaccounted_attempts.every(attempt =>
    ["completed", "failed", "interrupted"].includes(attempt.turn_status) && attempt.thread_cleanup === "archived");
}

export function canHostVerifyDelivery(state) {
  if (["created", "preparing", "building", "verifying", "correcting", "paused", "verified", "awaiting_acceptance"].includes(state?.status)) return true;
  return state?.status === "blocked" && [
    "token_budget_exhausted", "iteration_budget_exhausted", "elapsed_budget_exhausted", "goal_usage_unavailable",
    "verification_stale", "verification_needs_implementation", "checkpoint_commit_failed", "verifier_modified", "trial_input_baseline_changed",
    "trial_input_missing", "trial_input_invalid", "trial_input_provenance_mismatch",
  ].includes(state.blockers?.[0]?.code);
}

function bounded(value, maximum = 2_000) {
  const text = String(value || "").trim();
  return text.length <= maximum ? text : `${text.slice(0, maximum - 3)}...`;
}

function sanitize(value, context) {
  if (typeof value === "string") return redactFilesystemPaths(value, context);
  if (Array.isArray(value)) return value.map((entry) => sanitize(entry, context));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, sanitize(entry, context)]));
  return value;
}

function normalizedRuntimeProbe(kind, probe, context) {
  const capabilities = probe?.capabilities || {};
  return sanitize({
    kind,
    backend: bounded(probe?.backend || "unknown", 160),
    runtime_version: bounded(probe?.runtimeVersion || "unknown", 240),
    isolation: bounded(probe?.isolation || "unknown", 80),
    available: probe?.available === true,
    command_exec: capabilities.commandExec ?? false,
    thread_start: capabilities.threadStart ?? false,
    goal: capabilities.goal ?? "unprobed",
    error: probe?.error ? bounded(probe.error, 2_000) : null,
    probed_at: new Date().toISOString(),
  }, context);
}

function recordRuntimeProbe(runRoot, kind, probe, context) {
  const entry = normalizedRuntimeProbe(kind, probe, context);
  const current = readDeliveryLedger(runRoot);
  const duplicate = (current.runtime_probes || []).some((candidate) => (
    candidate.kind === entry.kind
    && candidate.backend === entry.backend
    && candidate.runtime_version === entry.runtime_version
    && candidate.available === entry.available
    && candidate.command_exec === entry.command_exec
    && candidate.thread_start === entry.thread_start
    && candidate.goal === entry.goal
  ));
  if (duplicate) return current;
  return updateDeliveryLedger(runRoot, (state) => ({
    ...state,
    runtime_probes: [...(state.runtime_probes || []), entry].slice(-100),
  }), { eventType: "runtime_probe_recorded", payload: entry }).state;
}

function goalObjective(state, plan) {
  return bounded(
    `Pritha delivery run ${state.run_id}; Outcome Spec ${plan.spec_id}; semantic lock ${plan.semantic_lock}; objective: implement the approved outcome and pass its immutable Trials.`,
    4_000,
  );
}

function reconcileExecutorAccounting(runRoot) {
  const directory = path.join(runRoot, "executor");
  if (!existsSync(directory)) return readDeliveryLedger(runRoot);
  for (const name of readdirSync(directory).filter((entry) => /^iteration-\d+\.json$/.test(entry)).sort()) {
    const relative = path.join("executor", name).replaceAll(path.sep, "/");
    let result;
    try { result = JSON.parse(readFileSync(path.join(directory, name), "utf8")); }
    catch { result = { schema: "pritha-build-executor-result-v2", status: "receipt-unreadable", usage_status: "unknown", tokens_used: null }; }
    const key = result?.thread_id && result?.turn_id ? `${result.thread_id}:${result.turn_id}` : "";
    const state = readDeliveryLedger(runRoot);
    const previous = state.budget.accounted_turns.find((entry) => entry.key === key);
    if (previous && result.thread_cleanup !== "pending" && result.usage_status !== "unknown"
      && previous.tokens_used === result.tokens_used
      && !state.budget.unaccounted_attempts.some((entry) => entry.executor_result === relative)) continue;
    accountExecutorResult(runRoot, result, relative);
  }
  return readDeliveryLedger(runRoot);
}

// A build that Pritha leads herself (its Outcome carries her decision, so the
// compiled plan says model-led) does not stop for a separate answer when an
// ended attempt contains a request the provider never measured. It is counted
// at the amount the host reserved for it and the run goes on. User decision of
// 2026-11-15; reviewed and custom builds still ask the user. An attempt that
// has not provably ended, or whose reservation is not fully known, is never
// settled this way and blocks as before.
function settleUnmeasuredUsage(runRoot, plan) {
  if (plan.delivery_policy?.repair_policy !== "model-led") return false;
  if (!deliveryUsageSettleable(readDeliveryLedger(runRoot).budget)) return false;
  try { settleDeliveryUsageAtReservation(runRoot, { approvedBy: "pritha" }); return true; }
  catch { return false; }
}

async function recoverExecutorAttempts(runRoot, worktree, executor, input) {
  if (typeof executor.recover !== "function") return;
  const state = readDeliveryLedger(runRoot);
  for (const attempt of state.budget.unaccounted_attempts) {
    if (!/^executor\/iteration-\d+\.json$/.test(attempt.executor_result)) continue;
    const file = path.join(runRoot, attempt.executor_result);
    let saved;
    try { saved = JSON.parse(readFileSync(file, "utf8")); } catch { continue; }
    if (saved.executor !== executor.name || saved.run_id !== state.run_id) continue;
    try {
      const result = await executor.recover({
        ...input, runId: state.run_id, worktree: worktree.worktree,
        onCheckpoint: async (receipt) => {
          atomicWriteFile(file, `${JSON.stringify(receipt, null, 2)}\n`);
          accountExecutorResult(runRoot, receipt, attempt.executor_result);
        },
      }, saved);
      atomicWriteFile(file, `${JSON.stringify(result, null, 2)}\n`);
      accountExecutorResult(runRoot, result, attempt.executor_result);
    } catch { /* Keep the original unresolved receipt and fail closed. */ }
  }
}

// Host-only verification can finish a native receipt after a worker interruption.
// Restore that exact measurement to the shared budget before considering another turn.
async function reconcileAccountedBuild(runRoot, state, worktree, options) {
  const scope = factoryBudgetForRun(state, options);
  if (!scope || !worktree?.worktree || state.budget.unaccounted_attempts.length) return false;
  const budget = new FactoryBudget(scope);
  const identity = "sha256:" + createHash("sha256").update(worktree.worktree).digest("hex");
  let matched = false;
  for (const turn of state.budget.accounted_turns) {
    if (!/^executor\/iteration-\d+\.json$/.test(turn.executor_result) || turn.usage_source !== "thread-token-usage") continue;
    const file = path.join(runRoot, turn.executor_result);
    const receipt = JSON.parse(readBoundedRegularFile(file, {allowedRoots:[runRoot],maxBytes:200000}).text);
    if (receipt.executor !== "codex-app-server-build" || receipt.run_id !== state.run_id || receipt.worktree_identity !== identity ||
        !Number.isSafeInteger(receipt.iteration) || receipt.iteration < 1 || turn.executor_result !== "executor/iteration-" + String(receipt.iteration).padStart(3,"0") + ".json" ||
        receipt.turn_id !== turn.turn_id || receipt.thread_id !== turn.thread_id || receipt.usage_source !== turn.usage_source ||
        receipt.usage_status !== "measured" || receipt.thread_cleanup !== "archived" || receipt.tokens_used !== turn.tokens_used ||
        !["completed","failed","interrupted"].includes(receipt.turn_status)) continue;
    await budget.observe("codex-build:" + state.run_id + ":" + receipt.iteration, "build", {
      source:"native-counter",usageKnown:true,observedTokens:receipt.tokens_used,chargedTokens:receipt.tokens_used,activeMs:receipt.duration_ms,
    });
    matched = true;
  }
  const remaining = budget.view();
  return matched && remaining.usageKnown && remaining.remainingTokens > 0 && remaining.remainingActiveMs > 0
    && state.budget.max_tokens > state.budget.tokens_used;
}

function assertPlan(plan) {
  if (!plan || plan.schema !== TRIAL_PLAN_SCHEMA || !plan.spec_id || !plan.agent_slug || !Array.isArray(plan.trials)) {
    throw new DeliveryLoopError("trial_plan_invalid", "Delivery requires a compiled Trial plan");
  }
  return plan;
}

function approvedPlanBinding(plan, options = {}) {
  if (!plan.approval_id) {
    if (options.allowDraft) return { ok: true, draft: true, event: null };
    throw new DeliveryLoopError("outcome_approval_stale", "Delivery plan has no user approval evidence");
  }
  const approval = verifyOutcomeApproval(plan.spec_path, options);
  const event = approval.event;
  const matches = approval.ok
    && event?.approval_id === plan.approval_id
    && event?.semantic_lock === plan.semantic_lock
    && event?.document_lock === plan.document_lock
    && event?.contract_fingerprint === plan.contract_fingerprint;
  if (!matches) {
    throw new DeliveryLoopError(
      "outcome_approval_stale",
      `The approved Outcome Spec binding is no longer current${approval.reasons?.length ? `: ${approval.reasons.join(", ")}` : ""}`,
    );
  }
  if (!verifyCompiledTrialPlan(plan, options)) {
    throw new DeliveryLoopError("trial_plan_changed", "The saved Trial plan differs from the approved Outcome Spec. Existing evidence is preserved.");
  }
  return approval;
}

export function defaultDeliveryTrialBackend(plan) {
  const policy = plan.delivery_policy?.trial_backend_policy;
  return policy === "app-server-required" || (policy !== "local-trusted-only" && plan.trials?.some(trial => trial.kind === "automated" && trial.isolation === "sandbox"))
    ? "app-server" : "local";
}

function policyBoundOptions(plan, options = {}) {
  const policy = plan.delivery_policy || {};
  const trialBackend = options.trialBackend || defaultDeliveryTrialBackend(plan);
  if (policy.trial_backend_policy === "app-server-required" && trialBackend !== "app-server") {
    throw new DeliveryLoopError("trial_backend_policy_conflict", "The approved contract requires the App Server Trial backend");
  }
  if (policy.trial_backend_policy === "local-trusted-only" && trialBackend !== "local") {
    throw new DeliveryLoopError("trial_backend_policy_conflict", "The approved contract restricts Trials to the trusted local backend");
  }
  return {
    ...options,
    buildExecutor: options.buildExecutor || policy.build_executor || "codex-app-server",
    trialBackend,
    buildGitMode: policy.build_git_mode || "disposable-worktree",
    allowNoGitInPlace: policy.build_git_mode === "no-git-in-place",
    budget: {
      maxIterations: options.budget?.maxIterations ?? policy.max_iterations ?? 6,
      maxElapsedMs: options.budget?.maxElapsedMs ?? policy.max_elapsed_ms ?? 5_400_000,
      maxTokens: options.budget?.maxTokens ?? policy.max_tokens ?? 1_000_000,
      tokenBudgetSource: options.budget?.tokenBudgetSource ?? policy.token_budget_source ?? "legacy-default",
      goalEnforcement: options.budget?.goalEnforcement ?? "required",
      repeatedFailureThreshold: options.budget?.repeatedFailureThreshold ?? policy.repeated_failure_threshold ?? 3,
    },
  };
}

function blockerForError(error) {
  const code = error?.code || "delivery_error";
  const summary = bounded(error instanceof Error ? error.message : String(error), 1_000);
  const definitions = {
    dirty_workspace: {
      question: "How should Pritha proceed while the active project contains user changes?",
      options: [
        { id: "retry-after-clean", label: "Retry after clean", effect: "You commit or otherwise resolve the active changes, then Pritha creates a disposable worktree." },
        { id: "use-clean-clone", label: "Use clean clone", effect: "Abandon this target-bound run, then start a new delivery run against a clean clone." },
        { id: "stop-run", label: "Stop run", effect: "Abandon delivery without touching the active changes." },
      ],
    },
    git_required: {
      question: "Which safe delivery surface should Pritha use for this non-Git project?",
      options: [
        { id: "initialize-git", label: "Initialize Git", effect: "You authorize a separate Git initialization step before delivery resumes." },
        { id: "use-clean-clone", label: "Use Git clone", effect: "Abandon this target-bound run, initialize a new delivery run against a clean Git clone." },
        { id: "stop-run", label: "Stop run", effect: "Keep the project unchanged and abandon this run." },
      ],
    },
    target_busy: {
      question: "How should Pritha handle the other active delivery run for this target?",
      options: [
        { id: "resume-existing", label: "Resume existing", effect: "Abandon this duplicate and resume the owning run identified in the blocker evidence." },
        { id: "stop-new-run", label: "Stop new run", effect: "Abandon this duplicate run without changing the existing one." },
      ],
    },
    trial_input_missing: {
      question: "How should Pritha obtain the missing host-trusted Trial input?",
      options: [
        { id: "repair-scaffold", label: "Repair scaffold", effect: "Create or restore the verifier outside the autonomous build executor, then resume." },
        { id: "revise-outcome", label: "Revise outcome", effect: "Create and approve a new Outcome Spec with a different Trial." },
        { id: "stop-run", label: "Stop run", effect: "Abandon this run without weakening verification." },
      ],
    },
    trial_input_provenance_mismatch: {
      question: "How should Pritha restore the reviewed verifier identity?",
      options: [
        { id: "restore-verifier", label: "Restore reviewed verifier", effect: "Restore the exact hash recorded in the approved Outcome, then verify this same run without a model turn." },
        { id: "revise-outcome", label: "Review a new verifier", effect: "Review and approve a new Outcome revision with its new verifier hash; the current approval is preserved." },
        { id: "stop-run", label: "Stop run", effect: "Abandon the run without weakening its verification evidence." },
      ],
    },
    verifier_modified: {
      question: "How should Pritha respond to an executor change in protected Trial inputs?",
      options: [
        { id: "discard-iteration", label: "Discard iteration", effect: "Rollback only the disposable delivery worktree to the last recorded checkpoint and retry." },
        { id: "replace-executor", label: "Replace executor", effect: "Keep the run blocked until another implementation executor is selected." },
        { id: "stop-run", label: "Stop run", effect: "Abandon the run without merging or deployment." },
      ],
    },
    checkpoint_commit_failed: {
      question: "How should Pritha handle the failed verified-checkpoint commit?",
      options: [
        { id: "fix-hook", label: "Fix hook", effect: "Resolve the Git hook or repository configuration, then rerun verification." },
        { id: "inspect-worktree", label: "Inspect worktree", effect: "Keep the disposable worktree for manual inspection without bypassing hooks." },
        { id: "stop-run", label: "Stop run", effect: "Abandon the run and leave the active project untouched." },
      ],
    },
    manual_build_required: {
      question: "Who should implement the changes required by the failing Trials?",
      options: [
        { id: "switch-to-codex", label: "Use Codex", effect: "Resume with the Codex App Server build executor without changing the approved outcome." },
        { id: "implement-manually", label: "Implement manually", effect: "Keep the run blocked while a human edits the disposable delivery worktree, then resume verification." },
        { id: "stop-run", label: "Stop run", effect: "Abandon the run without merge, push or deployment." },
      ],
    },
    no_git_in_place_not_implemented: {
      question: "Which safe Git-backed boundary should Pritha use for autonomous implementation?",
      options: [
        { id: "revise-contract", label: "Use disposable worktree", effect: "Revise and approve the contract with Build Git mode disposable-worktree." },
        { id: "implement-manually", label: "Implement manually", effect: "Keep Pritha read-only and make the required changes outside this autonomous run." },
        { id: "stop-run", label: "Stop run", effect: "Abandon delivery without changing the project." },
      ],
    },
    outcome_approval_stale: {
      question: "Which approved outcome should Pritha use before delivery continues?",
      options: [
        { id: "restore-approved-spec", label: "Restore approved spec", effect: "Restore the exact approved Outcome Spec and contract binding, then resume this run." },
        { id: "revise-outcome", label: "Revise outcome", effect: "Create a new Outcome Spec revision, approve it, and start a new delivery run." },
        { id: "stop-run", label: "Stop run", effect: "Abandon this run without merging, pushing or deploying its worktree." },
      ],
    },
    outcome_spec_changed: {
      question: "Which approved Outcome Spec should replace the stale delivery evidence?",
      options: [
        { id: "restore-approved-spec", label: "Restore approved spec", effect: "Restore the exact approved Outcome Spec and contract binding, then re-run verification." },
        { id: "revise-outcome", label: "Revise outcome", effect: "Create and approve a new Outcome Spec revision, then start a new delivery run." },
        { id: "stop-run", label: "Stop run", effect: "Abandon this run without accepting, merging, pushing or deploying stale evidence." },
      ],
    },
    isolation_unavailable: {
      question: "Which runtime should Pritha use to satisfy the required isolation before executing commands?",
      options: [
        { id: "retry-after-upgrade", label: "Upgrade and retry", effect: "Update the selected runtime, then repeat its capability probe before any command executes." },
        { id: "revise-contract", label: "Revise contract", effect: "Revise the approved runtime/isolation policy and start a newly approved delivery run." },
        { id: "stop-run", label: "Stop run", effect: "Abandon delivery without executing the unconfirmed backend." },
      ],
    },
    build_runtime_unavailable: {
      question: "How should Pritha obtain a working build runtime before the next implementation turn?",
      options: [
        { id: "retry-after-upgrade", label: "Repair and retry", effect: "Repair the selected executor or its provider connection, then repeat the build runtime probe." },
        { id: "replace-executor", label: "Replace executor", effect: "Select another approved build executor and re-probe it before use." },
        { id: "stop-run", label: "Stop run", effect: "Abandon delivery without starting a build turn." },
      ],
    },
    goal_api_unavailable: {
      question: "How should Pritha proceed when the installed Codex runtime cannot enforce this delivery Goal?",
      options: [
        { id: "retry-after-upgrade", label: "Upgrade and retry", effect: "Update Codex, then re-probe Goal capability before starting a turn." },
        { id: "continue-without-goal", label: "Continue once", effect: "Grant one explicit user-only build turn without Goal enforcement while iteration and elapsed limits remain active." },
        { id: "abandon", label: "Abandon", effect: "Abandon the delivery run without starting an unenforced build turn." },
      ],
    },
    goal_usage_unavailable: {
      question: "How should Pritha reconcile the build attempt before another model turn?",
      options: [
        { id: "retry-accounting", label: "Reconcile usage", effect: "Read the bound native attempt and recover usage without resending turn/start." },
        { id: "verify-only", label: "Verify existing work", effect: "Run approved Trials once the bound attempt is confirmed terminal and archived; preserve unknown usage." },
        { id: "inspect-worktree", label: "Inspect worktree", effect: "Keep the run blocked and inspect the saved executor result and worktree without starting another iteration." },
        { id: "abandon", label: "Abandon", effect: "Abandon the run while preserving its worktree, branch and saved executor result." },
      ],
    },
    verification_needs_implementation: {
      question: "How should Pritha finish the remaining implementation in this same run?",
      options: [
        { id: "resume-build", label: "Continue build", effect: "Resume bounded implementation using the saved failures and remaining authorized budget." },
        { id: "inspect-worktree", label: "Review failures", effect: "Inspect the saved Trial evidence and implementation before continuing." },
      ],
    },
    improvement_not_demonstrated: {
      question: "How should this revision show the change it was asked to make?",
      options: [
        { id: "revise-examples", label: "Revise the examples", effect: "End this revision and start another one with an example that the applied version fails. The applied version stays in use." },
        { id: "repair-without-example", label: "Repair without an example", effect: "Run a build that must change the project. The report states that no failing check demonstrated the change." },
        { id: "stop-run", label: "Stop run", effect: "Abandon the revision. The applied version stays in use." },
      ],
    },
    repair_no_changes_applied: {
      question: "How should Pritha proceed after a build that changed nothing?",
      options: [
        { id: "retry-build", label: "Build again", effect: "Run another bounded build turn with the recorded request." },
        { id: "add-guidance", label: "Add guidance", effect: "Say more precisely what to change, then run another bounded build turn." },
        { id: "stop-run", label: "Stop run", effect: "Abandon the revision. The applied version stays in use." },
      ],
    },
    token_budget_exhausted: {
      question: "How should Pritha proceed after the confirmed token budget was exhausted?",
      options: [
        { id: "retry-accounting", label: "Recheck measured usage", effect: "Reconcile a terminal native receipt with the shared budget before retrying." },
        { id: "extend-budget", label: "Continue this run", effect: "Authorize an explicit additional build budget and continue with the same worktree, approvals and usage." },
        { id: "verify-only", label: "Verify existing work", effect: "Run approved Trials without another model turn." },
        { id: "review-failures", label: "Review evidence", effect: "Keep the run blocked and inspect the existing evidence." },
        { id: "stop-run", label: "Stop run", effect: "Abandon the run without merge or deployment." },
      ],
    },
  };
  const definition = definitions[code] || {
    question: "How should Pritha proceed with this delivery blocker?",
    options: [
      { id: "retry", label: "Retry", effect: "Retry the bounded step with the same approved outcome." },
      { id: "add-guidance", label: "Add guidance", effect: "Provide one missing constraint, then resume without changing the approved goal." },
      { id: "stop-run", label: "Stop run", effect: "Abandon the run without merge, push or deployment." },
    ],
  };
  return typedBlocker({
    code,
    summary,
    question: definition.question,
    options: definition.options,
    evidence_refs: [],
  });
}

function reportsDirectory(options) {
  if (options.reportDir === false) return null;
  if (options.reportDir) return path.resolve(options.reportDir);
  if (!options.root) return null;
  return path.join(resolvePrithaAgentMemoryRoot({ root: options.root, stateRoot: options.stateRoot }), "reports");
}

function deliveryReportMarkdown(state, plan, worktree, options = {}) {
  const date = options.date || today();
  const context = { projectRoot: worktree?.worktree, stateRoot: options.stateRoot, root: options.root };
  const safeState = sanitize(state, context);
  let agentId = null;
  try {
    const contract = readBoundedRegularFile(path.resolve(options.root, plan.contract_path), {
      maxBytes: 1_000_000,
      allowedRoots: [options.root, options.stateRoot].filter(Boolean),
    }).text;
    if (contractFingerprint(contract) === plan.contract_fingerprint) agentId = authoredAgentId(parseFrontmatterData(contract) || {}).id;
  } catch {
    // A missing/stale identity is not repaired by guessing from the run label.
    // The exact contract link remains available for legacy attribution.
  }
  const blockers = (safeState.blockers || []).map((blocker) => [
    `### ${blocker.code}`,
    "",
    blocker.summary,
    "",
    `Question: ${blocker.question}`,
    "",
    ...blocker.options.map((entry) => `- **${entry.label}:** ${entry.effect}`),
  ].join("\n")).join("\n\n") || "None.";
  const trial = safeState.last_trial_result || {};
  return `---
id: ${options.artifactId || `${date}-${slug(plan.agent_slug)}-agent-delivery-report`}
type: agent-delivery-report
status: ${state.status}
created: ${date}
updated: ${date}
topics:
  - agent-delivery
  - outcome-spec
  - ${slug(plan.agent_slug)}
tools:
  - Pritha
  - Codex
sources:
  - ${JSON.stringify(plan.spec_path)}
related:
  agent_contracts:
    - ${JSON.stringify(plan.contract_path)}
  outcome_specs:
    - ${JSON.stringify(plan.spec_path)}
supersedes: []
superseded_by: []
freshness_status: current
source_published: ${date}
source_updated: ${date}
source_version: delivery ledger v2
retrieved: ${date}
verified: ${["verified", "awaiting_acceptance", "accepted"].includes(state.status) ? date : "pending"}
valid_for: ${JSON.stringify(`delivery run ${state.run_id}`)}
temporal_status: current
memory_domain: child-agents
memory_domains:
  - child-agents
  - agent-building-knowledge
${agentId ? `subject:\n  kind: child-agent\n  id: ${agentId}\n` : ""}privacy: public
retention: durable
review_status: ${state.status === "accepted" ? "accepted" : "draft"}
confidence: ${["verified", "awaiting_acceptance", "accepted"].includes(state.status) ? "high" : "medium"}
---

# Agent delivery report: ${plan.agent_slug}

## Run

- Run id: ${state.run_id}
- Status: ${state.status}
- Phase: ${state.phase}
- Iterations: ${state.iteration}/${state.budget.max_iterations}
- Build tokens observed: ${state.budget.tokens_used}/${state.budget.max_tokens} (${state.budget.token_budget_source}; Goal ${state.budget.goal_enforcement}; accounting ${deliveryUsageStatus(state.budget)})
- Budget authorizations: ${state.budget.amendments.length}; reserved tokens: ${deliveryTokenPreflight(state.budget).reserved ?? "unknown"}
- Usage scope: build executor only; parent Task Chat counters and Trial command receipts are separate
- Phase accounting: node scripts/pritha.mjs delivery usage ${state.run_id}
- Shared native counters and unknown command usage do not define a combined run total
- Branch: ${worktree?.branch || "not-created"}
- Base revision: ${worktree?.base_revision || "not-created"}
- Verified checkpoint: ${worktree?.verified_checkpoint || "pending"}
- Push, merge and deployment: not performed

## Approved outcome binding

- Outcome Spec: ${plan.spec_id}
- Semantic lock: ${plan.semantic_lock}
- Document lock: ${plan.document_lock}
- Contract fingerprint: ${plan.contract_fingerprint}
- Approval evidence: ${plan.approval_id || "draft-only"}

## Verification

- Latest status: ${trial.status || "not-run"}
- Evidence lock: ${trial.evidence_lock || "pending"}
- Evidence reference: ${trial.path || "pending"}

${changeDemonstrationReport(safeState)}## Typed blockers

${blockers}

## Next meaning

${state.status === "verified" ? "Machine-verifiable Trials passed. This does not imply user acceptance, merge, deployment or release readiness." : state.status === "awaiting_acceptance" ? "Automated checks passed; operator judgment or demonstration remains before acceptance." : state.status === "accepted" ? "The user explicitly accepted this delivery result. Merge and deployment remain separate actions." : "The run stopped at a typed blocker and may resume only from its recorded evidence and answer."}
`;
}

function emitDeliveryReport(state, plan, worktree, options = {}) {
  const directory = reportsDirectory(options);
  if (!directory) return null;
  mkdirSync(directory, { recursive: true });
  const written = writeLifecycleReport(
    path.join(directory, `${options.date || today()}-${slug(plan.agent_slug)}-agent-delivery-report.md`),
    ({ artifactId }) => deliveryReportMarkdown(state, plan, worktree, { ...options, artifactId }),
    { projectRoot: worktree?.worktree, stateRoot: options.stateRoot, root: options.root },
  );
  return written.path;
}

function storeTrialResult(runRoot, result, sequence) {
  const relative = path.join("trial-results", `verification-${String(sequence).padStart(3, "0")}.json`);
  const fullPath = path.join(runRoot, relative);
  atomicWriteFile(fullPath, `${JSON.stringify(result, null, 2)}\n`);
  return { path: relative.replaceAll(path.sep, "/"), status: result.verification_status, evidence_lock: result.evidence_lock };
}

function storeExecutorResult(runRoot, result, iteration) {
  const relative = path.join("executor", `iteration-${String(iteration).padStart(3, "0")}.json`);
  const fullPath = path.join(runRoot, relative);
  atomicWriteFile(fullPath, `${JSON.stringify(result, null, 2)}\n`);
  return relative.replaceAll(path.sep, "/");
}

function failureObservation(runRoot,state,result){
  // Rechecking an unchanged candidate after an interrupted request is not
  // another unsuccessful repair. Completed no-op builds still count, and any
  // changed workspace or failure signature remains a new observation.
  let completedIteration=0;
  for(let iteration=state.iteration;iteration>0;iteration--){
    const file=path.join(runRoot,'executor',`iteration-${String(iteration).padStart(3,'0')}.json`);
    if(!existsSync(file))continue;
    const receipt=JSON.parse(readBoundedRegularFile(file,{allowedRoots:[runRoot],maxBytes:2_000_000}).text);
    if(receipt.turn_status==='completed' || !receipt.turn_status && receipt.status==='completed'){completedIteration=iteration;break;}
  }
  return 'sha256:'+createHash('sha256').update(JSON.stringify([result.workspace_after,completedIteration])).digest('hex');
}

function ensureRunPlan(runRoot, plan) {
  const planPath = path.join(runRoot, "trial-plan.json");
  if (existsSync(planPath)) {
    const current = JSON.parse(readFileSync(planPath, "utf8"));
    if (JSON.stringify(current) !== JSON.stringify(plan)) {
      throw new DeliveryLoopError("trial_plan_changed", "Run Trial plan differs from its immutable snapshot");
    }
    return planPath;
  }
  atomicWriteFile(planPath, `${JSON.stringify(plan, null, 2)}\n`);
  return planPath;
}

function ensureLedger(runRoot, plan, projectPath, runId, options = {}) {
  if (existsSync(path.join(runRoot, "build-state.json"))) return readDeliveryLedger(runRoot);
  return createDeliveryLedger(runRoot, {
    runId,
    agentSlug: plan.agent_slug,
    targetKey: targetKey(projectPath),
    targetLabel: path.basename(path.resolve(projectPath)),
    sourceProject: projectPath,
    factoryBudget: options.buildExecutorOptions?.factoryBudget,
    spec: {
      id: plan.spec_id,
      semanticLock: plan.semantic_lock,
      documentLock: plan.document_lock,
      contractFingerprint: plan.contract_fingerprint,
      approvalId: plan.approval_id || "draft-only",
    },
    budget: options.budget,
  }).state;
}

function claimTarget(runRoot, state, options = {}) {
  const buildsRoot = options.buildsRoot || path.resolve(runRoot, "..", "..");
  try {
    return claimDeliveryTarget(buildsRoot, { targetKey: state.target_key, runId: state.run_id, runRoot });
  } catch (error) {
    throw new DeliveryLoopError("target_busy", error.message);
  }
}

function releaseTarget(runRoot, state, options = {}) {
  const buildsRoot = options.buildsRoot || path.resolve(runRoot, "..", "..");
  const claimPath = deliveryTargetClaimPath(buildsRoot, state.target_key);
  return releaseDeliveryTarget(claimPath, state.run_id);
}

const AUTO_CLEANUP_TERMINAL_STATUSES = new Set(["accepted", "failed", "abandoned", "cancelled"]);

function cleanupWithReceipt(runRoot, state) {
  let result;
  try { result = cleanupDeliveryWorktree(runRoot, { apply: true, yes: true }); }
  catch (error) { result = { applied: false, error: error?.code || "cleanup_error", message: redactFilesystemPaths(bounded(error?.message || error, 1_000)) }; }
  const receipt = { schema: "pritha-delivery-cleanup-v1", run_id: state.run_id, ledger_version: state.version,
    status: result.error ? "failed" : result.removed || result.metadata?.cleanup_status === "cleaned" ? "cleaned" : "preserved",
    reason: result.error || result.reason || null, applied: Boolean(result.applied) };
  const file = path.join(runRoot, "cleanup-status.json"), serialized = `${JSON.stringify(receipt, null, 2)}\n`;
  if (!existsSync(file) || readFileSync(file, "utf8") !== serialized) atomicWriteFile(file, serialized);
  return result;
}

function automaticTerminalCleanup(runRoot, state) {
  if (!AUTO_CLEANUP_TERMINAL_STATUSES.has(state.status)) return null;
  return cleanupWithReceipt(runRoot, state);
}

function blockDelivery(runRoot, plan, worktree, blocker, options = {}) {
  const current = readDeliveryLedger(runRoot);
  const transitioned = current.status === "blocked" && JSON.stringify(current.blockers) === JSON.stringify([blocker])
    ? { state: current }
    : transitionDelivery(runRoot, "blocked", { blockers: [blocker], phase: blocker.code, eventType: "delivery_blocked" });
  const reportPath = emitDeliveryReport(transitioned.state, plan, worktree, options);
  return { state: transitioned.state, worktree, reportPath, blocked: true };
}

async function verifyIteration(plan, runRoot, worktree, protectedInputs, trialBackend, sequence, options) {
  const protectedStatus = verifyProtectedTrialInputs(protectedInputs, worktree.worktree);
  if (!protectedStatus.ok) throw new DeliveryLoopError("verifier_modified", "The build executor changed protected Trial inputs", { changes: protectedStatus.changes });
  const run = await runTrialPlan(plan, {
    projectPath: worktree.worktree,
    backend: trialBackend,
    runRoot,
    stateRoot: options.stateRoot,
    root: options.root,
    closeBackend: options.closeTrialBackend,
  });
  recordRuntimeProbe(runRoot, "trial-execution", run.result.runtime_probe, {
    projectRoot: worktree.worktree,
    stateRoot: options.stateRoot,
    root: options.root,
  });
  if ((run.result.trials || []).some((trial) => trial.error?.code === "isolation_unavailable")) {
    throw new DeliveryLoopError("isolation_unavailable", "Trial backend probe did not confirm the isolation required by the approved Outcome Spec");
  }
  const freshness = verifyTrialResultFreshness(run.result, worktree.worktree, {
    outcomeSpecPath: options.outcomeSpecPath,
    root: options.root,
    stateRoot: options.stateRoot,
  });
  if (!freshness.ok) {
    throw new DeliveryLoopError(
      freshness.reason === "outcome_spec_changed" ? "outcome_spec_changed" : "verification_stale",
      `Delivery evidence is stale: ${freshness.reason}`,
    );
  }
  const reference = storeTrialResult(runRoot, run.result, sequence);
  updateDeliveryLedger(runRoot, (state) => ({
    ...state,
    status: "verifying",
    phase: "verification",
    next_action: "evaluate_trial_result",
    blockers: [],
    workspace: run.result.workspace_after,
    last_trial_result: reference,
  }), { eventType: "trials_completed", payload: { status: run.result.verification_status, evidence_lock: run.result.evidence_lock } });
  return run.result;
}

async function finalizePassingResult(plan, runRoot, worktree, protectedInputs, trialBackend, initialResult, sequence, options) {
  let result = initialResult;
  let verificationSequence = sequence;
  for (let checkpointAttempt = 0; checkpointAttempt < 3; checkpointAttempt += 1) {
    const preCheckpointFreshness = verifyTrialResultFreshness(result, worktree.worktree, {
      outcomeSpecPath: options.outcomeSpecPath,
      root: options.root,
      stateRoot: options.stateRoot,
    });
    if (!preCheckpointFreshness.ok) {
      throw new DeliveryLoopError(
        preCheckpointFreshness.reason === "outcome_spec_changed" ? "outcome_spec_changed" : "verification_stale",
        `Delivery evidence became stale before checkpoint: ${preCheckpointFreshness.reason}`,
      );
    }
    try {
      worktree = commitVerifiedCheckpoint(runRoot);
    } catch (error) {
      throw new DeliveryLoopError("checkpoint_commit_failed", error.message, { cause: error.code });
    }
    verificationSequence += 1;
    result = await verifyIteration(plan, runRoot, worktree, protectedInputs, trialBackend, verificationSequence, options);
    if (result.verification_status === "failed") return { result, worktree, sequence: verificationSequence };
    if (!result.workspace_changed_during_trials) return { result, worktree, sequence: verificationSequence };
  }
  throw new DeliveryLoopError("non_idempotent_trials", "Passing Trials kept changing the workspace after three verified checkpoints");
}

function trialResultReference(sequence) {
  return `trial-results/verification-${String(sequence).padStart(3, "0")}.json`;
}

// What the builder is told when every check already passes and a repair was
// explicitly requested: the request itself is the work, and the checks stay.
const REQUESTED_REPAIR = Object.freeze({
  id: "requested-repair",
  status: "feedback",
  message: "Every approved check already passes on the current files. Make the change described in the guidance for this run. Keep all checks passing and do not edit verification files. A build that changes nothing does not complete this run.",
});

/**
 * A revision shows its change by the checks that fail on the applied version
 * before any build turn. A check that could not run proves nothing about behavior.
 */
function recordChangeDemonstration(runRoot, result, sequence) {
  const state = readDeliveryLedger(runRoot);
  if (!state.change_policy || state.change_policy.demonstrated_by || state.iteration !== 0) return;
  const trials = (result.trials || [])
    .filter((trial) => trial.kind === "automated" && trial.status !== "passed" && !trial.error)
    .map((trial) => trial.id);
  if (!trials.length) return;
  updateDeliveryLedger(runRoot, (current) => ({
    ...current,
    change_policy: { ...current.change_policy, demonstrated_by: { verification: trialResultReference(sequence), trials } },
  }), { eventType: "change_demonstrated", payload: { trials } });
}

/**
 * Decides whether a revision whose checks pass may end. It may when a check
 * failed on the applied version first, or when an explicitly requested repair
 * changed the project. Returns null to finalize, { build: true } when a build
 * turn must come first, or { error } for a typed blocker.
 */
function revisionChangeGate(runRoot, result) {
  const state = readDeliveryLedger(runRoot);
  const policy = state.change_policy;
  if (!policy || policy.demonstrated_by) return null;
  if (!policy.code_change) {
    return { error: new DeliveryLoopError("improvement_not_demonstrated", state.iteration === 0
      ? "The applied version already passes every check of this revision, so nothing shows the requested change. No build was started and nothing was changed."
      : "No check of this revision failed on the applied version, so nothing shows the requested change. The build work so far is kept in the delivery worktree.") };
  }
  if (state.iteration <= (policy.code_change.build_required_after ?? 0)) {
    // Remember the files as they are now; the next passing result is compared with them.
    updateDeliveryLedger(runRoot, (current) => ({
      ...current,
      change_policy: { ...current.change_policy, code_change: { ...current.change_policy.code_change, start_token: result.workspace_after?.token || null } },
    }), { eventType: "repair_build_required" });
    return { build: true };
  }
  const start = policy.code_change.start_token;
  if (!start || !result.workspace_before?.token || result.workspace_before.token === start) {
    return { error: new DeliveryLoopError("repair_no_changes_applied", "The build ended without changing the project, so the requested repair was not made.") };
  }
  return null;
}

function changeDemonstrationReport(state) {
  const policy = state.change_policy;
  if (!policy) return "";
  const lines = policy.demonstrated_by
    ? [`- Demonstrated by checks that failed on the applied version before any build: ${policy.demonstrated_by.trials.join(", ")}`,
       `- Evidence reference: ${policy.demonstrated_by.verification}`]
    : policy.code_change
      ? ["- Not demonstrated by a failing check: every check already passed on the applied version.",
         `- A repair without an example was requested by: ${policy.code_change.required_by}`,
         ["verified", "awaiting_acceptance", "accepted"].includes(state.status)
           ? "- The build changed the project. The checks show that earlier behavior still holds, not that the requested change was made."
           : "- The run has not produced a changed, passing result yet."]
      : ["- Not demonstrated: no check of this revision failed on the applied version."];
  return `## Change demonstration\n\n${lines.join("\n")}\n\n`;
}

export async function runDeliveryLoop(input = {}) {
  return withDeliveryExecution(path.resolve(input.runRoot), () => runDeliveryLoopLocked(input));
}

async function runDeliveryLoopLocked(input = {}) {
  const plan = assertPlan(input.plan);
  const runRoot = path.resolve(input.runRoot);
  const projectPath = path.resolve(input.projectPath);
  const runId = input.runId || path.basename(runRoot);
  mkdirSync(runRoot, { recursive: true });
  ensureRunPlan(runRoot, plan);
  let state = ensureLedger(runRoot, plan, projectPath, runId, input);
  // Guidance supplied with a new run (a revision says what it revises) is kept
  // in the ledger, where every build attempt and a later resume read it.
  if (typeof input.guidance === "string" && input.guidance.trim() && !state.operator_guidance && state.status === "created") {
    updateDeliveryLedger(runRoot, (current) => ({ ...current, operator_guidance: bounded(input.guidance) }), { eventType: "delivery_guidance_updated", payload: { source: "deliver" } });
  }
  // A revision of a built result must show its change; see revisionChangeGate.
  // The policy lives in the ledger, so a resume applies it without being told.
  if ((input.requireDemonstratedChange || input.requireCodeChange) && !state.change_policy && state.status === "created") {
    updateDeliveryLedger(runRoot, (current) => ({
      ...current,
      change_policy: {
        mode: "revision",
        demonstrated_by: null,
        code_change: input.requireCodeChange ? { required_by: "request", build_required_after: 0 } : null,
      },
    }), { eventType: "change_policy_set", payload: { require_code_change: Boolean(input.requireCodeChange) } });
  }
  state = reconcileExecutorAccounting(runRoot);
  let worktree = readDeliveryWorktree(runRoot);
  if (["verified", "awaiting_acceptance", "accepted", "failed", "abandoned", "cancelled"].includes(state.status)) {
    return { state, worktree, reportPath: null, blocked: false, cleanup: automaticTerminalCleanup(runRoot, state) };
  }
  if (state.status === "blocked") return { state, worktree, reportPath: null, blocked: true };
  if (input.buildGitMode && input.buildGitMode !== "disposable-worktree") {
    const error = new DeliveryLoopError("no_git_in_place_not_implemented", "Autonomous no-Git in-place mutation is disabled in v1");
    return blockDelivery(runRoot, plan, worktree, blockerForError(error), input);
  }

  try {
    claimTarget(runRoot, state, input);
  } catch (error) {
    return blockDelivery(runRoot, plan, worktree, blockerForError(error), input);
  }

  try {
    worktree = prepareDeliveryWorktree(projectPath, runRoot, runId, input);
    // A revision of a built agent brings its reviewed verifier with it. It is
    // installed here, in the build worktree; the project keeps its applied version.
    if (input.preparedTrialInputRoot) worktree = { ...worktree, ...installPreparedTrialInputs(runRoot, preparedTrialInputFiles(plan, input.preparedTrialInputRoot)) };
    state = readDeliveryLedger(runRoot);
    if (state.status === "created" || state.status === "correcting" || state.status === "paused") {
      state = transitionDelivery(runRoot, "preparing", {
        nextAction: "lock_trial_inputs",
        workspace: { branch: worktree.branch, base_revision: worktree.base_revision },
      }).state;
    }
  } catch (error) {
    const normalized = error instanceof DeliveryWorkspaceError ? error : new DeliveryLoopError("worktree_preparation_failed", error.message);
    return blockDelivery(runRoot, plan, worktree, blockerForError(normalized), input);
  }

  let protectedInputs;
  try {
    protectedInputs = captureProtectedTrialInputs(plan, worktree.worktree, runRoot).snapshot;
  } catch (error) {
    return blockDelivery(runRoot, plan, worktree, blockerForError(error), input);
  }

  const factoryBudget=input.buildExecutorOptions?.factoryBudget ?? (input.hostOnly?undefined:factoryBudgetForRun(state,input));
  const buildExecutor = typeof input.buildExecutor === "object" && input.buildExecutor
    ? input.buildExecutor
    : createBuildExecutor(input.buildExecutor || "codex-app-server", { ...input.buildExecutorOptions,factoryBudget,root:input.root,stateRoot:input.stateRoot });
  const trialBackend = input.trialBackend || "local";
  let buildProbeCompleted = false;
  let failures = [];
  const trialDirectory = path.join(runRoot, "trial-results");
  let verificationSequence = existsSync(trialDirectory)
    ? Math.max(0, ...readdirSync(trialDirectory).map(name => Number(/^verification-(\d+)\.json$/.exec(name)?.[1] || 0)).filter(Number.isSafeInteger))
    : 0;
  try {
    await recoverExecutorAttempts(runRoot, worktree, buildExecutor, input);
    settleUnmeasuredUsage(runRoot, plan);
    state = readDeliveryLedger(runRoot);
    if (deliveryUsageStatus(state.budget) !== "complete" && !(input.hostOnly && hostVerificationAllowed(state.budget))) {
      return blockDelivery(runRoot, plan, worktree, budgetBlocker(state), input);
    }
    if (state.status !== "verifying") {
      state = transitionDelivery(runRoot, "verifying", { nextAction: "run_initial_trials", phase: "initial_verification" }).state;
    }

    while (true) {
      let result;
      try {
        verificationSequence += 1;
        result = await verifyIteration(plan, runRoot, worktree, protectedInputs, trialBackend, verificationSequence, input);
      } catch (error) {
        return blockDelivery(runRoot, plan, worktree, blockerForError(error), input);
      }

      // A passing result of a revision ends the run only once its change is shown.
      let repairTurn = false;
      if (result.verification_status === "failed") recordChangeDemonstration(runRoot, result, verificationSequence);
      const gate = result.verification_status !== "failed" ? revisionChangeGate(runRoot, result) : null;
      if (gate?.error) return blockDelivery(runRoot, plan, worktree, blockerForError(gate.error), input);
      if (gate?.build) {
        repairTurn = true;
        failures = [REQUESTED_REPAIR];
      } else if (result.verification_status !== "failed") {
        let final;
        try {
          final = await finalizePassingResult(plan, runRoot, worktree, protectedInputs, trialBackend, result, verificationSequence, input);
        } catch (error) {
          return blockDelivery(runRoot, plan, worktree, blockerForError(error), input);
        }
        result = final.result;
        worktree = final.worktree;
        verificationSequence = final.sequence;
        if (result.verification_status === "failed") {
          failures = result.trials.filter((trial) => trial.kind === "automated" && trial.status !== "passed");
        } else {
          const terminalStatus = result.verification_status === "awaiting_acceptance" ? "awaiting_acceptance" : "verified";
          const terminal = transitionDelivery(runRoot, terminalStatus, {
            lastTrialResult: { path: `trial-results/verification-${String(verificationSequence).padStart(3, "0")}.json`, status: result.verification_status, evidence_lock: result.evidence_lock },
            workspace: result.workspace_after,
            eventType: `delivery_${terminalStatus}`,
          });
          releaseTarget(runRoot, terminal.state, input);
          const reportPath = emitDeliveryReport(terminal.state, plan, worktree, input);
          return { state: terminal.state, worktree, trialResult: result, reportPath, blocked: false };
        }
      } else {
        failures = result.trials.filter((trial) => trial.kind === "automated" && trial.status !== "passed");
      }

      // A model budget limits the next model turn. Already-approved, bounded
      // Trials can finish the existing result before requesting more budget.
      state = readDeliveryLedger(runRoot);
      const beforeBuild = budgetBlocker(state) || recordedDeliveryBudgetBlocker(runRoot,state)
        || (input.hostOnly ? input.hostVerificationBudgetBlocker : null);
      if (beforeBuild) return blockDelivery(runRoot, plan, worktree, beforeBuild, input);
      if (input.hostOnly) return blockDelivery(runRoot, plan, worktree, blockerForError(new DeliveryLoopError("verification_needs_implementation", repairTurn
        ? "The requested repair has not been built yet; the result and evidence are preserved."
        : "The approved checks found remaining work; the result and evidence are preserved.")), input);
      // A requested repair is not a failed check: it enters no failure history.
      if (!repairTurn) {
        const failureUpdate = recordDeliveryFailure(runRoot, failures, { modelLedRepair:plan.delivery_policy?.repair_policy==="model-led",eventType: "verification_failed",observationKey:failureObservation(runRoot,state,result) });
        state = failureUpdate.state;
        if (state.status === "blocked") {
          const reportPath = emitDeliveryReport(state, plan, worktree, input);
          return { state, worktree, trialResult: result, reportPath, blocked: true };
        }
      }
      const budget = budgetBlocker(state);
      if (budget) return blockDelivery(runRoot, plan, worktree, budget, input);

      let executorResult;
      try {
        if (!buildProbeCompleted) {
          const probe = typeof buildExecutor.probe === "function"
            ? await buildExecutor.probe({ cwd: worktree.worktree, worktree: worktree.worktree,root:input.root,stateRoot:input.stateRoot, timeoutMs: input.probeTimeoutMs })
            : {
                backend: buildExecutor.name || "custom-build-executor",
                available: true,
                isolation: "unknown",
                runtimeVersion: "unknown",
                capabilities: { commandExec: "unknown", threadStart: "unknown", goal: "unprobed" },
              };
          recordRuntimeProbe(runRoot, "build-executor", probe, {
            projectRoot: worktree.worktree,
            stateRoot: input.stateRoot,
            root: input.root,
          });
          buildProbeCompleted = true;
          if (probe.available !== true) {
            throw new DeliveryLoopError("build_runtime_unavailable", probe.error || "Build executor capability probe failed");
          }
          const currentBudget = readDeliveryLedger(runRoot).budget;
          if (
            buildExecutor.name === "codex-app-server-build"
            && currentBudget.goal_enforcement === "required"
            && probe.capabilities?.goal !== true
          ) {
            throw new DeliveryLoopError("goal_api_unavailable", probe.error || "Codex Goal capability is unavailable");
          }
        }
        // A failed runtime probe starts no implementation and consumes no
        // iteration. Preserve all existing usage and elapsed-time limits.
        state = updateDeliveryLedger(runRoot, (current) => ({
          ...current,
          status: "building",
          phase: "implementation",
          iteration: current.iteration + 1,
          next_action: "execute_build_iteration",
          executor_preceding_trial_result: current.last_trial_result,
          // A build may change the revision. Retain the old receipt in history,
          // but require a new verification instead of reusing its former lock.
          last_trial_result: null,
          blockers: [],
        }), { eventType: "build_iteration_started" }).state;
        const executionState = readDeliveryLedger(runRoot);
        const preflight = deliveryTokenPreflight(executionState.budget);
        const remainingTokens = preflight.available;
        if (remainingTokens === null || remainingTokens <= 0) {
          return blockDelivery(runRoot, plan, worktree, blockerForError(new DeliveryLoopError("token_budget_exhausted", "The confirmed build token budget is exhausted")), input);
        }
        const goalRequired = executionState.budget.goal_enforcement !== "waived-once";
        const remainingElapsedMs=executionState.budget.max_elapsed_ms-(Date.now()-Date.parse(executionState.created_at));
        if(!Number.isFinite(remainingElapsedMs) || remainingElapsedMs<10000)throw new DeliveryLoopError('elapsed_budget_exhausted','No complete build window remains in the approved elapsed-time budget.');
        executorResult = await buildExecutor.execute({
          runId: state.run_id,
          iteration: state.iteration,
          remainingIterations: Math.max(0, state.budget.max_iterations - state.iteration),
          worktree: worktree.worktree,
          plan,
          failures: sanitize([...(state.consecutive_failure_count>=state.budget.repeated_failure_threshold && plan.delivery_policy?.repair_policy==="model-led"?[{id:"repair-strategy",status:"feedback",message:"The same checks still fail. Review the observed diagnostics, identify the faulty assumption and change the implementation approach. Do not weaken tests or ask the user to debug. The remaining time, tokens and iteration budget still apply."}]:[]),...hostTrialGuidance(plan,failures),...failures], { projectRoot: worktree.worktree, stateRoot: input.stateRoot, root: input.root }),
          protectedPaths: protectedInputs.entries,
          timeoutMs: Math.min(input.executorTimeoutMs || 900000,remainingElapsedMs),
          stateRoot: input.stateRoot,
          root: input.root,
          tokenBudget: remainingTokens,
          goalRequired,
          goalObjective: goalObjective(executionState, plan),
          guidance: executionState.operator_guidance || "",
          onCheckpoint: async (receipt) => {
            const reference = storeExecutorResult(runRoot, receipt, state.iteration);
            accountExecutorResult(runRoot, receipt, reference);
          },
        });
        const executorPath = storeExecutorResult(runRoot, executorResult, state.iteration);
        accountExecutorResult(runRoot, executorResult, executorPath);
      } catch (error) {
        if (error?.details?.executorResult) {
          const executorPath = storeExecutorResult(runRoot, error.details.executorResult, state.iteration);
          accountExecutorResult(runRoot, error.details.executorResult, executorPath);
        }
        const settled = settleUnmeasuredUsage(runRoot, plan);
        const unresolved = readDeliveryLedger(runRoot);
        const postFailureBudget = budgetBlocker(unresolved);
        if (postFailureBudget?.code === "goal_usage_unavailable") return blockDelivery(runRoot, plan, worktree, postFailureBudget, input);
        // Once its usage is counted, the ended attempt is an ordinary failed
        // attempt: its work is verified and repaired within the same limits.
        if (!(settled && error?.code === "goal_usage_unavailable") && [
          "manual_build_required",
          "no_git_in_place_not_implemented",
          "build_runtime_unavailable",
          "goal_api_unavailable",
          "goal_usage_unavailable",
          "token_budget_exhausted",
          "goal_state_mismatch",
          "executor_cleanup_pending",
          "executor_checkpoint_failed",
        ].includes(error?.code)) {
          return blockDelivery(runRoot, plan, worktree, blockerForError(error), input);
        }
        const synthetic = [{ id: "build-executor", assertions: [], error: { code: error.code || "executor_failed" } }];
        const failure = recordDeliveryFailure(runRoot, synthetic, { modelLedRepair:plan.delivery_policy?.repair_policy==="model-led",eventType: "build_executor_failed" });
        if (failure.state.status === "blocked") {
          const reportPath = emitDeliveryReport(failure.state, plan, worktree, input);
          return { state: failure.state, worktree, reportPath, blocked: true };
        }
        continue;
      }

      settleUnmeasuredUsage(runRoot, plan);
      const accountedState = readDeliveryLedger(runRoot);
      const postTurnBudget = budgetBlocker(accountedState);
      if (postTurnBudget?.code === "goal_usage_unavailable") return blockDelivery(runRoot, plan, worktree, postTurnBudget, input);
      const protectedStatus = verifyProtectedTrialInputs(protectedInputs, worktree.worktree);
      if (!protectedStatus.ok) {
        return blockDelivery(
          runRoot,
          plan,
          worktree,
          blockerForError(new DeliveryLoopError("verifier_modified", "The executor modified protected Trial inputs", { changes: protectedStatus.changes })),
          input,
        );
      }
      state = transitionDelivery(runRoot, "verifying", { nextAction: "run_trials", phase: "verification" }).state;
    }
  } finally {
    buildExecutor.close?.();
  }
}

export async function deliverOutcome(specPath, projectPath, options = {}) {
  const root = options.root ? path.resolve(options.root) : resolvePrithaRoot();
  const compiled = compileOutcomeSpec(specPath, {
    root,
    stateRoot: options.stateRoot,
    runId: options.runId,
    allowDraft: Boolean(options.allowDraft),
  });
  const bound = policyBoundOptions(compiled.plan, options);
  return runDeliveryLoop({
    ...bound,
    root,
    runId: compiled.runId,
    runRoot: compiled.runRoot,
    plan: compiled.plan,
    projectPath,
    outcomeSpecPath: compiled.path || path.resolve(root, specPath),
  });
}

export function findDeliveryRun(runId, options = {}) {
  const root = options.root ? path.resolve(options.root) : resolvePrithaRoot();
  const buildsRoot = resolvePrithaStatePathFrom({ root, stateRoot: options.stateRoot }, "builds");
  const requested = String(runId || "").trim();
  if (!/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(requested) || !existsSync(buildsRoot)) return null;
  const matches = [];
  for (const agent of readdirSync(buildsRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory() && entry.name !== ".targets").slice(0, 1_000)) {
    const candidate = path.join(buildsRoot, agent.name, requested);
    if (existsSync(path.join(candidate, "build-state.json"))) matches.push(candidate);
  }
  if (matches.length > 1) throw new DeliveryLoopError("run_id_ambiguous", `Delivery run id is ambiguous across ${matches.length} agents: ${runId}`);
  return matches[0] || null;
}

export function deliveryStatus(runId, options = {}) {
  const runRoot = findDeliveryRun(runId, options);
  if (!runRoot) throw new DeliveryLoopError("run_not_found", `Delivery run not found: ${runId}`);
  let cleanup = null;
  try { cleanup = JSON.parse(readBoundedRegularFile(path.join(runRoot, "cleanup-status.json"), { maxBytes: 16_384, allowedRoots: [runRoot] }).text); } catch { /* Legacy runs have no receipt. */ }
  return { runRoot, state: readDeliveryLedger(runRoot), worktree: readDeliveryWorktree(runRoot), cleanup };
}

export function resolveDeliveryBlocker(runRoot, answer, options = {}) {
  const state = readDeliveryLedger(runRoot);
  if (state.status !== "blocked" || state.blockers.length === 0) throw new DeliveryLoopError("run_not_blocked", "Delivery run has no active blocker");
  const selected = String(answer || "").trim();
  const budgetPause = ["token_budget_exhausted", "iteration_budget_exhausted", "elapsed_budget_exhausted", "goal_usage_unavailable"].includes(state.blockers[0].code);
  const option = state.blockers[0].options.find((entry) => entry.id === selected)
    || (budgetPause && ["verify-only", "extend-budget"].includes(selected));
  if (!option) throw new DeliveryLoopError("blocker_answer_invalid", "Answer must match one of the blocker option ids");
  if (["extend-budget", "extend-once"].includes(selected)) {
    return grantDeliveryBudget(runRoot, {
      approvedBy: options.answeredBy, requestId: options.budgetRequestId,
      addTokens: options.addTokens, addIterations: options.addIterations,
      addElapsedMs: options.addElapsedMs, expectedVersion: options.expectedVersion,
    });
  }
  if (["stop-run", "stop-new-run", "resume-existing", "use-clean-clone", "revise-contract", "abandon"].includes(selected)) {
    return transitionDelivery(runRoot, "abandoned", { eventType: "delivery_abandoned_by_user" }).state;
  }
  if (["revise-outcome", "revise-examples"].includes(selected)) return transitionDelivery(runRoot, "abandoned", { eventType: "outcome_revision_requested" }).state;
  if (selected === "repair-without-example") {
    // The build that follows must change the project; the checks alone cannot show this repair.
    return updateDeliveryLedger(runRoot, (current) => ({
      ...current,
      status: "correcting",
      phase: "operator_resolution",
      next_action: "resume_delivery",
      blockers: [],
      change_policy: {
        ...current.change_policy,
        code_change: { required_by: options.answeredBy === "user" ? "user" : "operator", granted_at: new Date().toISOString(), build_required_after: current.iteration },
      },
    }), { eventType: "repair_without_example_authorized", payload: { blocker_code: state.blockers[0].code, answer: selected } }).state;
  }
  const guidance = bounded(options.guidance || state.operator_guidance || "Operator selected the recorded retry path.", 2_000);
  if (selected === "count-reserved") {
    // Usage that was never measured is settled only by the user's own
    // decision, at the amount the host reserved; the run then resumes below.
    if (options.answeredBy !== "user") throw new DeliveryLoopError("usage_decision_actor_invalid", "Counting the reserved amount requires an explicit user decision");
    try { settleDeliveryUsageAtReservation(runRoot, { approvedBy: "user" }); }
    catch { throw new DeliveryLoopError("usage_settlement_unavailable", "The saved attempt can no longer be counted at its reservation; reconcile it again"); }
  }
  if (["review-failures", "inspect-worktree", "implement-manually"].includes(selected)) {
    return updateDeliveryLedger(runRoot, (current) => ({
      ...current,
      operator_guidance: guidance,
    }), { eventType: "blocker_review_requested", payload: { blocker_code: state.blockers[0].code, answer: selected } }).state;
  }
  if (selected === "continue-without-goal") {
    if (options.answeredBy !== "user") {
      throw new DeliveryLoopError("goal_waiver_actor_invalid", "Goal waiver requires explicit --answered-by user");
    }
    return updateDeliveryLedger(runRoot, (current) => {
      if (current.budget.goal_waiver) {
        throw new DeliveryLoopError("goal_waiver_already_used", "This delivery run already recorded its one-time Goal waiver");
      }
      return {
        ...current,
        status: "correcting",
        phase: "operator_resolution",
        next_action: "resume_delivery_without_goal_once",
        blockers: [],
        budget: {
          ...current.budget,
          goal_enforcement: "waived-once",
          goal_waiver: {
            granted_by: "user",
            granted_at: new Date().toISOString(),
            used_at: null,
          },
        },
      };
    }, { eventType: "goal_waiver_granted_by_user", payload: { answer: selected } }).state;
  }
  if (selected === "discard-iteration") discardDeliveryIteration(runRoot);
  return updateDeliveryLedger(runRoot, (current) => {
    const budget = { ...current.budget };
    return {
      ...current,
      status: "correcting",
      phase: "operator_resolution",
      next_action: "resume_delivery",
      blockers: [],
      budget,
      operator_guidance: guidance,
      ...(selected === "add-guidance" && state.blockers[0].code === "repeated_trial_failure"
        ? { consecutive_failure_signature: null, consecutive_failure_count: 0 } : {}),
      // After a build that changed nothing, continuing means another build turn.
      ...(state.blockers[0].code === "repair_no_changes_applied" && current.change_policy?.code_change
        ? { change_policy: { ...current.change_policy, code_change: { ...current.change_policy.code_change, build_required_after: current.iteration } } } : {}),
    };
  }, { eventType: "blocker_resolved", payload: { blocker_code: state.blockers[0].code, answer: selected } }).state;
}

export async function resumeDelivery(runId, options = {}) {
  const status = deliveryStatus(runId, options);
  return withDeliveryExecution(status.runRoot, () => resumeDeliveryLocked(runId, options));
}

// The callback runs under the same cross-process lease as CLI delivery. Its
// verify capability cannot dispatch a build turn or change the Goal budget.
export async function withDeliveryHostControl(runId, options, work) {
  const status = deliveryStatus(runId, options);
  return withDeliveryExecution(status.runRoot, () => work({
    verify: () => resumeDeliveryLocked(runId, { root: options.root, stateRoot: options.stateRoot, hostOnly: true }),
  }));
}

export async function refreshDeliveryScaffold(runId, options = {}) {
  const {runRoot}=deliveryStatus(runId,options);
  return withDeliveryExecution(runRoot,async()=>{
    const state=readDeliveryLedger(runRoot);
    if(!canHostVerifyDelivery(state) || !hostVerificationAllowed(state.budget))throw new DeliveryLoopError('scaffold_template_refresh_denied','An idle, accounted build is required.');
    const plan=JSON.parse(readBoundedRegularFile(path.join(runRoot,'trial-plan.json'),{allowedRoots:[runRoot],maxBytes:2*1024*1024}).text);
    approvedPlanBinding(plan,options);
    const {refreshHeadlessScaffoldTemplate}=await import('./delivery-template-refresh.mjs');
    return refreshHeadlessScaffoldTemplate(runRoot);
  });
}

// Budget control has a distinct capability: only its explicitly authorized
// continuation may call the build loop. Host verification never receives it.
export async function withDeliveryBudgetControl(runId, options, work) {
  const status = deliveryStatus(runId, options);
  return withDeliveryExecution(status.runRoot, () => work({
    resume: () => resumeDeliveryLocked(runId, { root: options.root, stateRoot: options.stateRoot }),
  }));
}

export async function amendDeliveryBudget(runId, options = {}) {
  const { runRoot } = deliveryStatus(runId, options);
  return withDeliveryExecution(runRoot, () => {
    const plan = JSON.parse(readFileSync(path.join(runRoot, "trial-plan.json"), "utf8"));
    approvedPlanBinding(plan, options);
    const state = grantDeliveryBudget(runRoot, {
      approvedBy: options.answeredBy, requestId: options.budgetRequestId,
      addTokens: options.addTokens, setTokens: options.setTokens, addIterations: options.addIterations,
      addElapsedMs: options.addElapsedMs, expectedVersion: options.expectedVersion,
    });
    return { state, worktree: readDeliveryWorktree(runRoot) };
  });
}

async function resumeDeliveryLocked(runId, options) {
  const status = deliveryStatus(runId, options);
  const planPath = path.join(status.runRoot, "trial-plan.json");
  const plan = JSON.parse(readFileSync(planPath, "utf8"));
  const hostOnly = options.hostOnly === true || options.answer === "verify-only";
  let state = status.state;
  const hostVerificationBudgetBlocker=hostOnly && state.status==='blocked' && state.blockers.length===1
    && ['token_budget_exhausted','iteration_budget_exhausted','elapsed_budget_exhausted'].includes(state.blockers[0].code)?state.blockers[0]:null;
  const bound = policyBoundOptions(plan, { ...options, hostOnly, hostVerificationBudgetBlocker });
  if (hostOnly && !canHostVerifyDelivery(state)) {
    if (state.status === "blocked") return { state, worktree: status.worktree, blocked: true, reportPath: null };
    throw new DeliveryLoopError("delivery_not_verifiable", "This terminal run is preserved. A new result requires a new delivery run.");
  }
  if (options.addTokens || options.setTokens !== undefined || options.addIterations || options.addElapsedMs) {
    approvedPlanBinding(plan, options);
    state = grantDeliveryBudget(status.runRoot, {
      approvedBy: options.answeredBy, requestId: options.budgetRequestId,
      addTokens: options.addTokens, setTokens: options.setTokens, addIterations: options.addIterations,
      addElapsedMs: options.addElapsedMs, expectedVersion: options.expectedVersion,
    });
  }
  if (!hostOnly && options.answer === "retry-accounting" && state.status === "blocked" && state.blockers[0]?.code === "token_budget_exhausted") {
    approvedPlanBinding(plan, options);
    if (!await reconcileAccountedBuild(status.runRoot,state,status.worktree,options)) {
      return {state,worktree:status.worktree,blocked:true,reportPath:null};
    }
    state = updateDeliveryLedger(status.runRoot, current => ({...current, status:"correcting", phase:"usage_reconciled", next_action:"resume_delivery", blockers:[]}),
      {eventType:"delivery_shared_usage_reconciled",payload:{source:"thread-token-usage"}}).state;
  }
  if (state.status === "blocked" && !hostOnly) {
    const answer = options.answer;
    if (!answer) return { state, worktree: status.worktree, blocked: true, reportPath: null };
    state = resolveDeliveryBlocker(status.runRoot, answer, options);
    if (state.status === "blocked") return { state, worktree: status.worktree, blocked: true, reportPath: null };
    if (state.status === "abandoned") {
      releaseTarget(status.runRoot, state, options);
      const cleanup = automaticTerminalCleanup(status.runRoot, state);
      return { state, worktree: status.worktree, cleanup, blocked: false, reportPath: null };
    }
  }
  const worktree = readDeliveryWorktree(status.runRoot);
  const projectPath = options.projectPath || worktree?.source_project || state.source_project;
  if (!projectPath) throw new DeliveryLoopError("worktree_missing", "Delivery run has no resumable source project");
  if (targetKey(projectPath) !== state.target_key) {
    throw new DeliveryLoopError("delivery_target_mismatch", "Resume project does not match the delivery run target");
  }
  try {
    approvedPlanBinding(plan, options);
    if (hostOnly && state.last_trial_result) {
      // A fresh verification may replace a stale result, never its verifier.
      // Require the existing baseline before capture can create a new one.
      readBoundedRegularFile(path.join(status.runRoot, "protected-trial-inputs.json"), { maxBytes: 2_000_000, allowedRoots: [status.runRoot] });
      if (!worktree?.worktree) throw new DeliveryLoopError("worktree_missing", "The original candidate is unavailable for fresh verification.");
      captureProtectedTrialInputs(plan, worktree.worktree, status.runRoot);
    }
  } catch (error) {
    if (["verified", "awaiting_acceptance"].includes(state.status)) throw error;
    return blockDelivery(status.runRoot, plan, worktree, blockerForError(error), options);
  }
  if (hostOnly && ["blocked", "verified", "awaiting_acceptance"].includes(state.status)) {
    state = transitionDelivery(status.runRoot, "correcting", {
      eventType: "host_verification_requested", phase: "fresh_verification", nextAction: "verify_current_candidate",
      payload: { previous_status: state.status, previous_trial_result: state.last_trial_result, previous_budget_blocker:hostVerificationBudgetBlocker, model_turn: "not_requested" },
    }).state;
  }
  if (!hostOnly && state.last_trial_result?.path && worktree?.worktree) {
    const freshness = verifyTrialResultFreshness(
      path.join(status.runRoot, state.last_trial_result.path),
      worktree.worktree,
      {
        outcomeSpecPath: options.outcomeSpecPath || (plan.approval_id ? plan.spec_path : null),
        root: options.root,
        stateRoot: options.stateRoot,
      },
    );
    if (!freshness.ok) {
      return blockDelivery(
        status.runRoot,
        plan,
        worktree,
        blockerForError(new DeliveryLoopError(
          freshness.reason === "outcome_spec_changed" ? "outcome_spec_changed" : "verification_stale",
          `Delivery evidence is stale after resume: ${freshness.reason}`,
        )),
        options,
      );
    }
  }
  // A budget amendment may already have cleared the blocker (including when
  // budget and resume are separate CLI commands). Keep new guidance even when
  // resolveDeliveryBlocker was not called; the executor reads the durable ledger.
  if (!hostOnly && options.guidance !== undefined && DELIVERY_ACTIVE_STATUSES.has(state.status)
      && state.status !== "blocked" && bounded(options.guidance) !== state.operator_guidance) {
    state = updateDeliveryLedger(status.runRoot, current => ({ ...current, operator_guidance: bounded(options.guidance) }), {
      eventType: "delivery_guidance_updated", payload: { source: "resume" },
    }).state;
  }
  return runDeliveryLoopLocked({
    ...bound,
    runId,
    runRoot: status.runRoot,
    plan,
    projectPath,
    outcomeSpecPath: options.outcomeSpecPath || (plan.approval_id ? plan.spec_path : null),
  });
}

export function acceptDelivery(runId, options = {}) {
  if (options.acceptedBy !== "user") throw new DeliveryLoopError("acceptance_actor_invalid", "Delivery acceptance requires explicit --accepted-by user");
  const status = deliveryStatus(runId, options);
  if (!new Set(["verified", "awaiting_acceptance"]).has(status.state.status)) {
    throw new DeliveryLoopError("delivery_not_acceptance_ready", `Delivery status ${status.state.status} cannot be accepted`);
  }
  if (!status.worktree) throw new DeliveryLoopError("worktree_missing", "Delivery worktree metadata is missing");
  const plan = JSON.parse(readFileSync(path.join(status.runRoot, "trial-plan.json"), "utf8"));
  approvedPlanBinding(plan, { ...options, allowDraft: false });
  const resultPath = path.join(status.runRoot, status.state.last_trial_result.path);
  const freshness = verifyTrialResultFreshness(resultPath, status.worktree.worktree, {
    outcomeSpecPath: options.outcomeSpecPath || plan.spec_path,
    root: options.root,
    stateRoot: options.stateRoot,
  });
  if (!freshness.ok) throw new DeliveryLoopError("verification_stale", `Delivery evidence is stale: ${freshness.reason}`);
  const accepted = transitionDelivery(status.runRoot, "accepted", {
    acceptedAt: options.acceptedAt,
    eventType: "delivery_accepted_by_user",
  });
  releaseTarget(status.runRoot, accepted.state, options);
  const cleanup = automaticTerminalCleanup(status.runRoot, accepted.state);
  const reportPath = emitDeliveryReport(accepted.state, plan, status.worktree, options);
  return { state: accepted.state, worktree: readDeliveryWorktree(status.runRoot), cleanup, reportPath };
}

function occupiedTargetClaim(buildsRoot, state) {
  const claimPath = deliveryTargetClaimPath(buildsRoot, state.target_key);
  if (!existsSync(claimPath)) return false;
  try {
    const claim = JSON.parse(readFileSync(claimPath, "utf8"));
    return !claim.released_at;
  } catch {
    return true;
  }
}

export function cleanupDeliveryRun(runId, options = {}) {
  const status = deliveryStatus(runId, options);
  const buildsRoot = options.buildsRoot || path.resolve(status.runRoot, "..", "..");
  if (!AUTO_CLEANUP_TERMINAL_STATUSES.has(status.state.status)) {
    return {
      run_id: runId,
      status: status.state.status,
      eligible: false,
      applied: false,
      reason: new Set(["verified", "awaiting_acceptance"]).has(status.state.status)
        ? "acceptance_pending"
        : "run_active",
    };
  }
  if (occupiedTargetClaim(buildsRoot, status.state)) {
    return { run_id: runId, status: status.state.status, eligible: false, applied: false, reason: "target_claim_active" };
  }
  if (!options.apply) return { ...planDeliveryWorktreeCleanup(status.runRoot), status: status.state.status, applied: false };
  if (!options.yes) throw new DeliveryLoopError("cleanup_confirmation_required", "Cleanup apply requires --yes");
  return { ...cleanupWithReceipt(status.runRoot, status.state), status: status.state.status };
}

function deliveryRunRoots(buildsRoot) {
  if (!existsSync(buildsRoot)) return [];
  return readdirSync(buildsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== ".targets")
    .slice(0, 1_000)
    .flatMap((agent) => {
      const agentRoot = path.join(buildsRoot, agent.name);
      return readdirSync(agentRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .slice(0, 5_000)
        .map((entry) => path.join(agentRoot, entry.name))
        .filter((runRoot) => existsSync(path.join(runRoot, "build-state.json")));
    });
}

export function cleanupStaleDeliveryRuns(options = {}) {
  const root = options.root ? path.resolve(options.root) : resolvePrithaRoot();
  const buildsRoot = options.buildsRoot || resolvePrithaStatePathFrom({ root, stateRoot: options.stateRoot }, "builds");
  const olderThanDays = Number(options.olderThanDays);
  if (!Number.isSafeInteger(olderThanDays) || olderThanDays < 1) {
    throw new DeliveryLoopError("cleanup_age_invalid", "Bulk cleanup requires --older-than-days with a positive integer");
  }
  if (options.apply && !options.yes) throw new DeliveryLoopError("cleanup_confirmation_required", "Bulk cleanup apply requires --yes");
  const cutoff = Number(options.now || Date.now()) - olderThanDays * 86_400_000;
  const candidates = [];
  const skipped = [];
  for (const runRoot of deliveryRunRoots(buildsRoot)) {
    let state;
    try {
      state = readDeliveryLedger(runRoot);
    } catch (error) {
      skipped.push({ run_id: path.basename(runRoot), reason: "ledger_invalid" });
      continue;
    }
    if (!AUTO_CLEANUP_TERMINAL_STATUSES.has(state.status)) {
      skipped.push({ run_id: state.run_id, reason: new Set(["verified", "awaiting_acceptance"]).has(state.status) ? "acceptance_pending" : "run_active" });
      continue;
    }
    const updatedAt = Date.parse(state.updated_at || state.created_at);
    if (!Number.isFinite(updatedAt) || updatedAt > cutoff) {
      skipped.push({ run_id: state.run_id, reason: "not_stale" });
      continue;
    }
    if (occupiedTargetClaim(buildsRoot, state)) {
      skipped.push({ run_id: state.run_id, reason: "target_claim_active" });
      continue;
    }
    try {
      const plan = planDeliveryWorktreeCleanup(runRoot);
      if (!plan.eligible) {
        if (options.apply) cleanupWithReceipt(runRoot, state);
        skipped.push({ run_id: state.run_id, reason: plan.reason });
        continue;
      }
      const result = options.apply
        ? cleanupWithReceipt(runRoot, state)
        : { ...plan, applied: false };
      candidates.push({ ...result, status: state.status });
    } catch (error) {
      if (options.apply) cleanupWithReceipt(runRoot, state);
      skipped.push({ run_id: state.run_id, reason: error?.code || "cleanup_error" });
    }
  }
  return {
    schema: "pritha-delivery-bulk-cleanup-v1",
    mode: options.apply ? "apply" : "plan",
    older_than_days: olderThanDays,
    candidates,
    skipped,
  };
}
