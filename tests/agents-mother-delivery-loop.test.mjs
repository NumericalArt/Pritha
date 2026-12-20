import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { FunctionBuildExecutor } from "../scripts/agents-mother/build-executors.mjs";
import { ExecutionBackendError } from "../scripts/agents-mother/execution-backends.mjs";
import { readDeliveryLedger, transitionDelivery,deliveryBudgetExtensionAllowed,recordedDeliveryBudgetBlocker,deliveryUsageSettlement } from "../scripts/agents-mother/delivery-ledger.mjs";
import {
  cleanupDeliveryRun,
  deliveryStatus,
  cleanupStaleDeliveryRuns,
  amendDeliveryBudget,
  resumeDelivery,
  runDeliveryLoop,
} from "../scripts/agents-mother/delivery-loop.mjs";
import { TRIAL_PLAN_SCHEMA } from "../scripts/agents-mother/outcome-spec.mjs";
import { deliveryExplanation } from "../scripts/agents-mother/delivery-explanation.mjs";
import { MANAGED_STOP_PROTOCOL } from "../scripts/agents-mother/host-trial-guidance.mjs";
import { createHash } from "node:crypto";
import { goalContinuationFixture } from "./fixtures/codex-goal-continuation.mjs";

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function repository() {
  const root = mkdtempSync(path.join(os.tmpdir(), "pritha-loop-repo-"));
  git(root, ["init"]);
  git(root, ["config", "user.email", "tests@pritha.local"]);
  git(root, ["config", "user.name", "Pritha Tests"]);
  writeFileSync(path.join(root, "implementation.txt"), "not-ready\n", "utf8");
  writeFileSync(path.join(root, "eval.mjs"), `
import { readFileSync } from "node:fs";
const value = readFileSync("implementation.txt", "utf8").trim();
if (value !== "ready") { process.stderr.write("not ready"); process.exit(1); }
process.stdout.write("READY");
`, "utf8");
  git(root, ["add", "-A"]);
  git(root, ["commit", "-m", "initial"]);
  return root;
}

function plan() {
  const trials = [{
    id: "main",
    statement: "Implementation is ready",
    kind: "automated",
    covers: ["core:main"],
    given: [],
    isolation: "none",
    argv: [process.execPath, "eval.mjs"],
    cwd: ".",
    thenExitCode: 0,
    thenStdoutContains: ["READY"],
    thenStdoutExcludes: [],
    thenStderrContains: [],
    thenStderrExcludes: [],
    thenArtifacts: [],
    thenArtifactContains: [],
    thenAbsentPaths: [],
    thenMinStdoutChars: null,
    thenMaxDurationMs: 5_000,
    passCriteria: "",
    fixture: "",
    timeoutMs: 5_000,
  }];
  return {
    schema: TRIAL_PLAN_SCHEMA,
    spec_id: "fixture-outcome",
    spec_path: "11_agents/contracts/fixture-agent-outcome-spec.md",
    agent_slug: "fixture-agent",
    contract_path: "11_agents/contracts/fixture-agent-contract.md",
    contract_fingerprint: "sha256:contract",
    semantic_lock: "sha256:semantic",
    document_lock: "sha256:document",
    approval_id: null,
    interaction_mode: "headless",
    automated_trial_waiver: "none",
    autonomous_verification_allowed: true,
    counts: { trials: 1, automated: 1, operator_judged: 0 },
    coverage: [],
    trials,
    demo: ["run evaluator"],
  };
}

test("delivery loop repairs a failing fixture, independently verifies, commits and preserves active worktree", async () => {
  const project = repository();
  const runRoot = path.join(mkdtempSync(path.join(os.tmpdir(), "pritha-loop-run-")), "builds", "fixture-agent", "run-success");
  const executor = new FunctionBuildExecutor(async ({ worktree, timeoutMs }) => {
    assert.ok(timeoutMs > 10000 && timeoutMs < 60000, 'build window must fit the remaining total deadline');
    writeFileSync(path.join(worktree, "implementation.txt"), "ready\n", "utf8");
    return { summary: "implemented", changed_files: ["implementation.txt"] };
  });
  const result = await runDeliveryLoop({
    plan: plan(),
    projectPath: project,
    runRoot,
    runId: "run-success",
    budget: { maxElapsedMs: 60000 },
    executorTimeoutMs: 900000,
    buildExecutor: executor,
    trialBackend: "local",
    reportDir: false,
  });

  assert.equal(result.state.status, "verified");
  assert.equal(result.state.iteration, 1);
  assert.equal(readFileSync(path.join(project, "implementation.txt"), "utf8"), "not-ready\n");
  assert.equal(readFileSync(path.join(result.worktree.worktree, "implementation.txt"), "utf8"), "ready\n");
  assert.equal(git(project, ["status", "--porcelain"]), "");
  assert.equal(git(result.worktree.worktree, ["status", "--porcelain"]), "");
  assert.equal(git(result.worktree.worktree, ["branch", "--show-current"]), "pritha/build-run-success");
  assert.equal(Boolean(result.worktree.verified_checkpoint), true);
  const probes = readDeliveryLedger(runRoot).runtime_probes;
  assert.equal(probes.some((entry) => entry.kind === "trial-execution" && entry.command_exec === true), true);
  assert.equal(probes.some((entry) => entry.kind === "build-executor" && entry.available === true), true);
});

test("a failing host-template verifier reaches the builder with Pritha's description of what it expects", async () => {
  const project = repository();
  const runRoot = path.join(mkdtempSync(path.join(os.tmpdir(), "pritha-loop-run-")), "builds", "fixture-agent", "run-host-protocol");
  const hostPlan = plan();
  hostPlan.trials[0].verifierInputs = [{ path: "eval.mjs", hash: "sha256:" + createHash("sha256").update(readFileSync(path.join(project, "eval.mjs"))).digest("hex"), provenance: "host-template:api-managed-stop-v1" }];
  const seen = [];
  const executor = new FunctionBuildExecutor(async ({ worktree, failures }) => {
    seen.push(failures);
    if (seen.length === 2) writeFileSync(path.join(worktree, "implementation.txt"), "ready\n", "utf8");
    return { summary: "attempted" };
  });
  const result = await runDeliveryLoop({ plan: hostPlan, projectPath: project, runRoot, runId: "run-host-protocol", buildExecutor: executor,
    trialBackend: "local", reportDir: false, budget: { maxIterations: 3, maxElapsedMs: 60_000, repeatedFailureThreshold: 3 } });
  assert.equal(result.state.status, "verified");
  const failed = seen.find(failures => failures.some(entry => entry.id === "main"));
  assert.ok(failed, "a build turn saw the failing Trial");
  assert.deepEqual(failed.filter(entry => entry.id === "main-host-protocol").map(entry => entry.message), [MANAGED_STOP_PROTOCOL]);
});

test("repeated non-progress becomes a typed blocker instead of hanging", async () => {
  const project = repository();
  const runRoot = path.join(mkdtempSync(path.join(os.tmpdir(), "pritha-loop-run-")), "builds", "fixture-agent", "run-stuck");
  const executor = new FunctionBuildExecutor(async () => ({ summary: "no progress", changed_files: [] }));
  const result = await runDeliveryLoop({
    plan: plan(),
    projectPath: project,
    runRoot,
    runId: "run-stuck",
    buildExecutor: executor,
    trialBackend: "local",
    reportDir: false,
    budget: { maxIterations: 6, maxElapsedMs: 60_000, repeatedFailureThreshold: 2 },
  });

  assert.equal(result.state.status, "blocked");
  assert.equal(result.state.blockers[0].code, "repeated_trial_failure");
  assert.equal(result.state.blockers[0].question.endsWith("?"), true);
  assert.equal(result.state.blockers[0].options.length >= 2, true);
  const stateRoot = path.resolve(runRoot, "../../..");
  const budgetBefore = result.state.budget;
  const historyBefore = result.state.failure_history.length;
  const stillStuck = await resumeDelivery("run-stuck", {
    root: project, stateRoot, allowDraft: true, answer: "add-guidance",
    guidance: "Repair implementation.txt using the unchanged evaluator.",
    buildExecutor: executor, trialBackend: "local", reportDir: false,
  });
  assert.equal(stillStuck.state.blockers[0].code, "repeated_trial_failure");
  assert.equal(stillStuck.state.iteration, result.state.iteration + 1);
  assert.ok(stillStuck.state.failure_history.length > historyBefore);
  assert.equal(stillStuck.state.budget.max_iterations, budgetBefore.max_iterations);
  const repaired = await resumeDelivery("run-stuck", {
    root: project, stateRoot, allowDraft: true, answer: "add-guidance",
    trialBackend: "local", reportDir: false,
    buildExecutor: new FunctionBuildExecutor(async ({ worktree, guidance }) => {
      assert.equal(guidance, "Repair implementation.txt using the unchanged evaluator.");
      writeFileSync(path.join(worktree, "implementation.txt"), "ready\n", "utf8");
      return { summary: "implemented" };
    }),
  });
  assert.equal(repaired.state.status, "verified");
});

test("executor modification of the protected evaluator is blocked and a user-approved discard restores the verifier", async () => {
  const project = repository();
  const stateRoot = mkdtempSync(path.join(os.tmpdir(), "pritha-loop-run-"));
  const runRoot = path.join(stateRoot, "builds", "fixture-agent", "run-cheat");
  const executor = new FunctionBuildExecutor(async ({ worktree }) => {
    writeFileSync(path.join(worktree, "eval.mjs"), "process.stdout.write('READY');\n", "utf8");
    return { summary: "changed test", changed_files: ["eval.mjs"] };
  });
  const result = await runDeliveryLoop({
    plan: plan(),
    projectPath: project,
    runRoot,
    runId: "run-cheat",
    buildExecutor: executor,
    trialBackend: "local",
    reportDir: false,
  });

  assert.equal(result.state.status, "blocked");
  assert.equal(result.state.blockers[0].code, "verifier_modified");
  assert.equal(readDeliveryLedger(runRoot).status, "blocked");

  const repaired = await resumeDelivery("run-cheat", {
    root: project,
    stateRoot,
    allowDraft: true,
    answer: "discard-iteration",
    buildExecutor: new FunctionBuildExecutor(async ({ worktree }) => {
      writeFileSync(path.join(worktree, "implementation.txt"), "ready\n", "utf8");
      return { summary: "implemented without changing verifier", changed_files: ["implementation.txt"] };
    }),
    trialBackend: "local",
    reportDir: false,
  });
  assert.equal(repaired.state.status, "verified");
  assert.match(readFileSync(path.join(repaired.worktree.worktree, "eval.mjs"), "utf8"), /implementation\.txt/);
});

test("a dirty-workspace blocker resumes from the private source-project binding after the user cleans it", async () => {
  const project = repository();
  writeFileSync(path.join(project, "user-note.txt"), "preserve me\n", "utf8");
  const stateRoot = mkdtempSync(path.join(os.tmpdir(), "pritha-loop-resume-state-"));
  const runRoot = path.join(stateRoot, "builds", "fixture-agent", "run-dirty-resume");
  const executor = new FunctionBuildExecutor(async ({ worktree }) => {
    writeFileSync(path.join(worktree, "implementation.txt"), "ready\n", "utf8");
    return { summary: "implemented", changed_files: ["implementation.txt"] };
  });

  const blocked = await runDeliveryLoop({
    plan: plan(),
    projectPath: project,
    runRoot,
    runId: "run-dirty-resume",
    buildExecutor: executor,
    trialBackend: "local",
    reportDir: false,
  });
  assert.equal(blocked.state.status, "blocked");
  assert.equal(blocked.state.blockers[0].code, "dirty_workspace");
  assert.equal(blocked.state.source_project, project);

  git(project, ["add", "user-note.txt"]);
  git(project, ["commit", "-m", "preserve user note"]);
  const resumed = await resumeDelivery("run-dirty-resume", {
    root: project,
    stateRoot,
    allowDraft: true,
    answer: "retry-after-clean",
    buildExecutor: executor,
    trialBackend: "local",
    reportDir: false,
  });

  assert.equal(resumed.state.status, "verified");
  assert.equal(readFileSync(path.join(project, "implementation.txt"), "utf8"), "not-ready\n");
  assert.equal(readFileSync(path.join(project, "user-note.txt"), "utf8"), "preserve me\n");
});

test("review-failures keeps a budget blocker paused instead of silently retrying", async () => {
  const project = repository();
  const stateRoot = mkdtempSync(path.join(os.tmpdir(), "pritha-loop-review-state-"));
  const runRoot = path.join(stateRoot, "builds", "fixture-agent", "run-review");
  const executor = new FunctionBuildExecutor(async () => ({ summary: "no progress", changed_files: [] }));
  const blocked = await runDeliveryLoop({
    plan: plan(),
    projectPath: project,
    runRoot,
    runId: "run-review",
    buildExecutor: executor,
    trialBackend: "local",
    reportDir: false,
    budget: { maxIterations: 1, maxElapsedMs: 60_000, repeatedFailureThreshold: 3 },
  });
  assert.equal(blocked.state.status, "blocked");
  assert.equal(blocked.state.blockers[0].code, "iteration_budget_exhausted");

  const reviewed = await resumeDelivery("run-review", {
    root: project,
    stateRoot,
    allowDraft: true,
    answer: "review-failures",
    guidance: "Show the current failures before any retry.",
    buildExecutor: executor,
    trialBackend: "local",
    reportDir: false,
  });
  assert.equal(reviewed.state.status, "blocked");
  assert.equal(reviewed.state.blockers[0].code, "iteration_budget_exhausted");
});

test("resume preserves the approved Trial backend policy before changing blocker state", async () => {
  const project = repository();
  writeFileSync(path.join(project, "dirty.txt"), "user work\n", "utf8");
  const stateRoot = mkdtempSync(path.join(os.tmpdir(), "pritha-loop-policy-state-"));
  const runRoot = path.join(stateRoot, "builds", "fixture-agent", "run-policy");
  const policyPlan = {
    ...plan(),
    delivery_policy: {
      build_git_mode: "disposable-worktree",
      build_executor: "manual",
      trial_backend_policy: "app-server-required",
    },
  };
  const blocked = await runDeliveryLoop({
    plan: policyPlan,
    projectPath: project,
    runRoot,
    runId: "run-policy",
    buildExecutor: new FunctionBuildExecutor(async () => ({ summary: "unused" })),
    trialBackend: "local",
    reportDir: false,
  });
  assert.equal(blocked.state.status, "blocked");
  const version = blocked.state.version;

  git(project, ["add", "dirty.txt"]);
  git(project, ["commit", "-m", "preserve dirty work"]);
  await assert.rejects(
    () => resumeDelivery("run-policy", {
      root: project,
      stateRoot,
      allowDraft: true,
      answer: "retry-after-clean",
      trialBackend: "local",
      reportDir: false,
    }),
    (error) => error?.code === "trial_backend_policy_conflict",
  );
  assert.equal(readDeliveryLedger(runRoot).version, version);
  assert.equal(readDeliveryLedger(runRoot).status, "blocked");
});

test("cleanup policy preserves verified runs and bulk-cleans only stale clean terminal runs", async () => {
  const project = repository();
  const stateRoot = mkdtempSync(path.join(os.tmpdir(), "pritha-loop-cleanup-state-"));
  const executor = new FunctionBuildExecutor(async ({ worktree }) => {
    writeFileSync(path.join(worktree, "implementation.txt"), "ready\n");
    return { summary: "implemented", changed_files: ["implementation.txt"] };
  });
  const runs = [];
  for (const runId of ["run-clean-old", "run-dirty-old"]) {
    const runRoot = path.join(stateRoot, "builds", "fixture-agent", runId);
    const result = await runDeliveryLoop({
      plan: plan(), projectPath: project, runRoot, runId,
      buildExecutor: executor, trialBackend: "local", reportDir: false,
    });
    assert.equal(result.state.status, "verified");
    runs.push({ runId, runRoot, worktree: result.worktree.worktree });
  }

  const verifiedPlan = cleanupDeliveryRun(runs[0].runId, { root: project, stateRoot, apply: true, yes: true });
  assert.equal(verifiedPlan.eligible, false);
  assert.equal(verifiedPlan.reason, "acceptance_pending");
  assert.equal(existsSync(runs[0].worktree), true);

  for (const run of runs) {
    transitionDelivery(run.runRoot, "accepted", { acceptedAt: "2026-08-01T00:00:00.000Z", updatedAt: "2026-08-01T00:00:00.000Z" });
  }
  writeFileSync(path.join(runs[1].worktree, "preserve-untracked.txt"), "user work\n");

  const planned = cleanupStaleDeliveryRuns({
    root: project,
    stateRoot,
    olderThanDays: 7,
    now: Date.parse("2026-08-22T00:00:00.000Z"),
  });
  assert.deepEqual(planned.candidates.map((entry) => entry.run_id), ["run-clean-old"]);
  assert.equal(planned.skipped.some((entry) => entry.run_id === "run-dirty-old" && entry.reason === "dirty_worktree"), true);
  assert.equal(existsSync(runs[0].worktree), true, "plan mode is read-only");

  const applied = cleanupStaleDeliveryRuns({
    root: project,
    stateRoot,
    olderThanDays: 7,
    now: Date.parse("2026-08-22T00:00:00.000Z"),
    apply: true,
    yes: true,
  });
  assert.equal(applied.candidates[0].removed, true);
  assert.equal(existsSync(runs[0].worktree), false);
  assert.equal(existsSync(runs[1].worktree), true);
  assert.equal(deliveryStatus(runs[1].runId, { root: project, stateRoot }).cleanup.status, "preserved");
  const unchangedLedger = readFileSync(path.join(runs[1].runRoot, "build-state.json"), "utf8");
  git(runs[1].worktree, ["switch", "-c", "foreign-branch-fixture"]);
  const failed = cleanupDeliveryRun(runs[1].runId, { root: project, stateRoot, apply: true, yes: true });
  assert.ok(failed.error);
  const receiptPath = path.join(runs[1].runRoot, "cleanup-status.json");
  const receipt = readFileSync(receiptPath, "utf8");
  assert.equal(JSON.parse(receipt).status, "failed");
  cleanupDeliveryRun(runs[1].runId, { root: project, stateRoot, apply: true, yes: true });
  assert.equal(readFileSync(receiptPath, "utf8"), receipt);
  assert.equal(readFileSync(path.join(runs[1].runRoot, "build-state.json"), "utf8"), unchangedLedger);
  assert.equal(existsSync(runs[1].worktree), true);
});

test("Goal absence requires an explicit user-only one-turn waiver", async () => {
  const project = repository();
  const stateRoot = mkdtempSync(path.join(os.tmpdir(), "pritha-loop-goal-waiver-"));
  const runRoot = path.join(stateRoot, "builds", "fixture-agent", "run-goal-waiver");
  let executions = 0;
  const executor = {
    name: "codex-app-server-build",
    async probe() {
      return {
        backend: this.name,
        available: true,
        isolation: "sandboxed",
        runtimeVersion: "codex-fixture/no-goal",
        capabilities: { commandExec: false, threadStart: true, goal: false },
        error: "Method not found: thread/goal/get",
      };
    },
    async execute(input) {
      executions += 1;
      assert.equal(input.goalRequired, false);
      writeFileSync(path.join(input.worktree, "implementation.txt"), "ready\n");
      return {
        schema: "pritha-build-executor-result-v1",
        executor: this.name,
        status: "completed",
        summary: "implemented with explicit waiver",
        changed_files: ["implementation.txt"],
        remaining_risks: [],
        thread_id: "waiver-thread",
        turn_id: "waiver-turn",
        tokens_used: 0,
        goal_enforcement: "waived-once",
      };
    },
    close() {},
  };
  const blocked = await runDeliveryLoop({
    plan: plan(), projectPath: project, runRoot, runId: "run-goal-waiver",
    buildExecutor: executor, trialBackend: "local", reportDir: false,
  });
  assert.equal(blocked.state.blockers[0].code, "goal_api_unavailable");
  assert.match(blocked.state.blockers[0].options.find(option => option.id === "retry-after-upgrade").effect, /Codex/);
  assert.equal(executions, 0);

  await assert.rejects(
    resumeDelivery("run-goal-waiver", {
      root: project, stateRoot, allowDraft: true,
      answer: "continue-without-goal", buildExecutor: executor, trialBackend: "local", reportDir: false,
    }),
    (error) => error.code === "goal_waiver_actor_invalid",
  );
  const resumed = await resumeDelivery("run-goal-waiver", {
    root: project, stateRoot, allowDraft: true,
    answer: "continue-without-goal", answeredBy: "user",
    buildExecutor: executor, trialBackend: "local", reportDir: false,
  });
  assert.equal(resumed.state.status, "blocked");
  assert.equal(resumed.state.blockers[0].code, "goal_usage_unavailable");
  assert.equal(executions, 1);
  assert.equal(resumed.state.budget.accounted_turns.length, 0, "legacy waived zero is not a measurement");
  const budget = readDeliveryLedger(runRoot).budget;
  assert.equal(budget.goal_enforcement, "required");
  assert.equal(budget.goal_waiver.granted_by, "user");
  assert.ok(budget.goal_waiver.used_at);
});

test("resume reconciles a crash-saved executor result into token usage exactly once", async () => {
  const project = repository();
  writeFileSync(path.join(project, "dirty.txt"), "preserve\n");
  const stateRoot = mkdtempSync(path.join(os.tmpdir(), "pritha-loop-token-reconcile-"));
  const runRoot = path.join(stateRoot, "builds", "fixture-agent", "run-token-reconcile");
  const executor = new FunctionBuildExecutor(async ({ worktree }) => {
    writeFileSync(path.join(worktree, "implementation.txt"), "ready\n");
    return { summary: "ready", changed_files: ["implementation.txt"] };
  });
  const blocked = await runDeliveryLoop({
    plan: plan(), projectPath: project, runRoot, runId: "run-token-reconcile",
    buildExecutor: executor, trialBackend: "local", reportDir: false,
  });
  assert.equal(blocked.state.blockers[0].code, "dirty_workspace");

  const executorDir = path.join(runRoot, "executor");
  mkdirSync(executorDir, { recursive: true });
  writeFileSync(path.join(executorDir, "iteration-001.json"), `${JSON.stringify({
    schema: "pritha-build-executor-result-v1",
    executor: "codex-app-server-build",
    status: "completed",
    thread_id: "crash-thread",
    turn_id: "crash-turn",
    tokens_used: 321,
    goal_enforcement: "required",
  }, null, 2)}\n`);
  git(project, ["add", "dirty.txt"]);
  git(project, ["commit", "-m", "preserve dirty fixture"]);

  const resumed = await resumeDelivery("run-token-reconcile", {
    root: project, stateRoot, allowDraft: true, answer: "retry-after-clean",
    buildExecutor: executor, trialBackend: "local", reportDir: false,
  });
  assert.equal(resumed.state.status, "verified");
  let budget = readDeliveryLedger(runRoot).budget;
  assert.equal(budget.tokens_used, 321);
  assert.equal(budget.accounted_turns.filter((entry) => entry.key === "crash-thread:crash-turn").length, 1);

  await runDeliveryLoop({
    plan: plan(), projectPath: project, runRoot, runId: "run-token-reconcile",
    buildExecutor: executor, trialBackend: "local", reportDir: false,
  });
  budget = readDeliveryLedger(runRoot).budget;
  assert.equal(budget.tokens_used, 321);
  assert.equal(budget.accounted_turns.filter((entry) => entry.key === "crash-thread:crash-turn").length, 1);
});

function chargedResult(overrides = {}) {
  return { schema: "pritha-build-executor-result-v2", executor: "codex-app-server-build", status: "completed", turn_status: "completed", thread_id: "charged-thread", turn_id: "charged-turn", tokens_used: 120, usage_status: "measured", usage_source: "goal", usage_scope: "build-executor", goal_enforcement: "required", thread_cleanup: "archived", ...overrides };
}

for (const status of ["completed", "failed", "interrupted"]) {
  test(`${status} attempt overshoot is saved while approved verification finishes ready work`, async () => {
    const project = repository();
    const runRoot = path.join(mkdtempSync(path.join(os.tmpdir(), "pritha-loop-overshoot-")), "builds", "fixture-agent", `run-${status}`);
    let executions = 0;
    const executor = {
      name: "fixture-charged-build",
      async execute({ worktree }) {
        executions++;
        writeFileSync(path.join(worktree, "implementation.txt"), "ready\n");
        const result = chargedResult({ status, turn_status: status });
        if (status !== "completed") throw new ExecutionBackendError("app_server_turn_failed", "fixture turn stopped", { executorResult: result });
        return result;
      },
      close() {},
    };
    const result = await runDeliveryLoop({ plan: plan(), projectPath: project, runRoot, runId: `run-${status}`, buildExecutor: executor, trialBackend: "local", reportDir: false, budget: { maxTokens: 100 } });
    assert.equal(result.state.status, "verified");
    assert.equal(result.state.budget.tokens_used, 120);
    assert.equal(result.state.budget.accounted_turns.length, 1);
    assert.equal(executions, 1);
    assert.equal(JSON.parse(readFileSync(path.join(runRoot, "executor/iteration-001.json"), "utf8")).turn_status, status);
    assert.equal(readFileSync(path.join(project, "implementation.txt"), "utf8"), "not-ready\n");
  });
}

test("unknown charged attempt blocks and resumes by recovering its receipt without dispatch", async () => {
  const project = repository();
  const stateRoot = mkdtempSync(path.join(os.tmpdir(), "pritha-loop-unknown-recover-"));
  const runRoot = path.join(stateRoot, "builds", "fixture-agent", "run-unknown");
  let executions = 0;
  let recoveries = 0;
  const executor = {
    name: "codex-app-server-build",
    async probe() { return { backend: this.name, available: true, capabilities: { goal: true } }; },
    async execute({ worktree, runId }) {
      executions++;
      writeFileSync(path.join(worktree, "implementation.txt"), "ready\n");
      throw new ExecutionBackendError("goal_usage_unavailable", "fixture usage missing", { executorResult: chargedResult({ run_id: runId, tokens_used: null, usage_status: "unknown" }) });
    },
    async recover(input, saved) {
      recoveries++;
      assert.equal(input.runId, saved.run_id);
      return { ...saved, tokens_used: 211, usage_status: "measured" };
    },
    close() {},
  };
  const request = { plan: plan(), projectPath: project, runRoot, runId: "run-unknown", buildExecutor: executor, trialBackend: "local", reportDir: false };
  const blocked = await runDeliveryLoop(request);
  assert.equal(blocked.state.blockers[0].code, "goal_usage_unavailable");
  assert.equal(blocked.state.blockers[0].options.some((option) => option.id === "count-reserved"), false, "an attempt with no known reservation cannot be settled");
  assert.equal(blocked.state.budget.tokens_used, 0);
  assert.equal(blocked.state.budget.unaccounted_attempts.length, 1);
  const initialTrials = readFileSync(path.join(runRoot, "trial-results/verification-001.json"), "utf8");
  const recovered = await resumeDelivery("run-unknown", { root: project, stateRoot, allowDraft: true, answer: "retry-accounting", buildExecutor: executor, trialBackend: "local", reportDir: false });
  assert.equal(recovered.state.status, "verified");
  assert.equal(recovered.state.budget.tokens_used, 211);
  assert.equal(recovered.state.budget.unaccounted_attempts.length, 0);
  assert.equal(executions, 1);
  assert.equal(recoveries, 1);
  assert.equal(readFileSync(path.join(runRoot, "trial-results/verification-001.json"), "utf8"), initialTrials, "recovery must not overwrite earlier Trial evidence");
  assert.equal(JSON.parse(readFileSync(path.join(runRoot, "executor/iteration-001.json"), "utf8")).usage_status, "measured");
  await runDeliveryLoop(request);
  assert.equal(readDeliveryLedger(runRoot).budget.tokens_used, 211);
  assert.equal(executions, 1);
});

test("delivery resume recovers an empty interrupted Goal continuation and verifies the existing worktree", async t => {
  const project = repository();
  const stateRoot = mkdtempSync(path.join(os.tmpdir(), "pritha-loop-empty-tail-"));
  const runId = "run-empty-tail";
  const runRoot = path.join(stateRoot, "builds", "fixture-agent", runId);
  let native;
  const firstBuild = {
    name: "codex-app-server-build",
    async probe() { return { backend: this.name, available: true, capabilities: { goal: true } }; },
    async execute({ worktree, onCheckpoint }) {
      native = goalContinuationFixture(t, { worktree, runId });
      const lost = { ...native.saved, status: "dispatching", turn_status: "unknown", turn_id: null,
        thread_cleanup: "pending", usage_status: "unknown", usage_source: "not-started", tokens_used: null };
      await onCheckpoint(lost);
      writeFileSync(path.join(worktree, "implementation.txt"), "ready\n");
      throw new ExecutionBackendError("goal_usage_unavailable", "Lost dispatch acknowledgement", { executorResult: lost });
    },
  };
  const request = { plan: plan(), projectPath: project, runRoot, runId, trialBackend: "local", reportDir: false };
  const blocked = await runDeliveryLoop({ ...request, buildExecutor: firstBuild });
  assert.equal(blocked.state.blockers[0].code, "goal_usage_unavailable");
  assert.equal(blocked.state.budget.tokens_used, 0);
  const result = await resumeDelivery(runId, { root: project, stateRoot, allowDraft: true, answer: "retry-accounting",
    buildExecutor: native.executor, trialBackend: "local", reportDir: false });
  assert.equal(result.state.status, "verified");
  assert.equal(result.state.iteration, 1);
  assert.equal(result.state.budget.unaccounted_attempts.length, 0);
  assert.deepEqual(result.state.budget.accounted_turns.map(t => [t.turn_id, t.tokens_used]), [[native.primary.id, 70]]);
  const again = await runDeliveryLoop({ ...request, buildExecutor: native.executor });
  assert.equal(again.state.budget.tokens_used, 70);
  assert.deepEqual(native.calls, ["initialize", "thread/read"]);
});

test("an interrupted request that was never measured is counted at its reservation only by the user's decision", async () => {
  const project = repository();
  const stateRoot = mkdtempSync(path.join(os.tmpdir(), "pritha-loop-count-reserved-"));
  const runRoot = path.join(stateRoot, "builds", "fixture-agent", "run-reserved");
  let executions = 0;
  // Stop cut the first attempt off mid-request: it ended, its session is
  // closed, and the provider never reported what that request cost.
  const interrupted = (runId) => chargedResult({ run_id: runId, status: "interrupted", turn_status: "interrupted", process_exited: true, thread_cleanup: "closed",
    tokens_used: null, usage_status: "unknown", usage_upper_bound: 300, usage_source: "neuraldeep-host-response", goal_enforcement: "not-applicable" });
  const executor = {
    name: "fixture-charged-build",
    async execute({ worktree, runId }) {
      if (++executions === 1) throw new ExecutionBackendError("goal_usage_unavailable", "fixture usage missing", { executorResult: interrupted(runId) });
      writeFileSync(path.join(worktree, "implementation.txt"), "ready\n");
      return chargedResult({ run_id: runId, thread_id: "second-thread", turn_id: "second-turn", tokens_used: 50, goal_enforcement: "not-applicable" });
    },
    async recover() { assert.fail("a settled attempt is not recovered again"); },
    close() {},
  };
  const request = { plan: plan(), projectPath: project, runRoot, runId: "run-reserved", buildExecutor: executor, trialBackend: "local", reportDir: false };
  const blocked = await runDeliveryLoop(request);
  assert.equal(blocked.state.blockers[0].code, "goal_usage_unavailable");
  assert.equal(blocked.state.blockers[0].options[0].id, "count-reserved");
  assert.equal(blocked.state.budget.tokens_used, 0);
  assert.equal(blocked.state.budget.unaccounted_attempts[0].upper_bound_tokens, 300);
  // The decision card states exactly what the user is asked to record.
  assert.deepEqual(deliveryUsageSettlement(blocked.state.budget), { measuredTokens: 0, countedTokens: 300, buildLimit: blocked.state.budget.max_tokens });
  const partlyMeasured = { ...blocked.state.budget, tokens_used: 120, accounted_turns: [{ key: "charged-thread:charged-turn", tokens_used: 120 }] };
  assert.equal(deliveryUsageSettlement(partlyMeasured).countedTokens, 300, "an earlier measured checkpoint of the same attempt is not counted twice");
  assert.equal(deliveryUsageSettlement({ ...blocked.state.budget, legacy_usage_unverified: true }), null);
  const resume = (extra) => resumeDelivery("run-reserved", { root: project, stateRoot, allowDraft: true, answer: "count-reserved", buildExecutor: executor, trialBackend: "local", reportDir: false, ...extra });
  // A receipt the ledger could not account afterwards is refused before anything is rewritten.
  const receiptFile = path.join(runRoot, "executor/iteration-001.json"), savedReceipt = readFileSync(receiptFile, "utf8");
  writeFileSync(receiptFile, JSON.stringify({ ...JSON.parse(savedReceipt), thread_id: null }));
  await assert.rejects(resume({ answeredBy: "user" }), { code: "usage_settlement_unavailable" });
  assert.equal(JSON.parse(readFileSync(receiptFile, "utf8")).usage_status, "unknown");
  assert.equal(readDeliveryLedger(runRoot).status, "blocked");
  writeFileSync(receiptFile, savedReceipt);
  // The builder cannot settle its own usage: the decision belongs to the user.
  await assert.rejects(resume({}), { code: "usage_decision_actor_invalid" });
  await assert.rejects(resume({ answeredBy: "pritha" }), { code: "usage_decision_actor_invalid" });
  assert.equal(readDeliveryLedger(runRoot).status, "blocked");
  assert.equal(readDeliveryLedger(runRoot).budget.tokens_used, 0);
  assert.equal(executions, 1);
  const continued = await resume({ answeredBy: "user" });
  assert.equal(continued.state.status, "verified");
  assert.equal(executions, 2, "the same run continues with the next build attempt");
  assert.equal(continued.state.budget.tokens_used, 350);
  assert.equal(continued.state.budget.unaccounted_attempts.length, 0);
  const settled = continued.state.budget.accounted_turns.find((turn) => turn.executor_result === "executor/iteration-001.json");
  assert.deepEqual({ tokens: settled.tokens_used, source: settled.usage_source }, { tokens: 300, source: "host-reservation-upper-bound" });
  const receipt = JSON.parse(readFileSync(path.join(runRoot, "executor/iteration-001.json"), "utf8"));
  assert.deepEqual({ status: receipt.usage_status, tokens: receipt.tokens_used, by: receipt.usage_decision.by, measured: receipt.usage_decision.measured },
    { status: "reserved-upper-bound", tokens: 300, by: "user", measured: false });
  const events = readFileSync(path.join(runRoot, "events.jsonl"), "utf8");
  assert.match(events, /"answer":"count-reserved"/);
  await runDeliveryLoop(request);
  assert.equal(readDeliveryLedger(runRoot).budget.tokens_used, 350, "a later read does not charge the settled attempt twice");
});

// User decision of 2026-11-15: a build that Pritha leads herself counts such an
// attempt at its reservation without asking. Reviewed builds, above, still ask.
test("a build Pritha leads counts an ended unmeasured attempt at its reservation and goes on", async () => {
  const project = repository();
  const stateRoot = mkdtempSync(path.join(os.tmpdir(), "pritha-loop-model-led-reserved-"));
  const runRoot = path.join(stateRoot, "builds", "fixture-agent", "run-model-led");
  const modelLed = { ...plan(), delivery_policy: { repair_policy: "model-led" } };
  let executions = 0;
  const unmeasured = (runId, extra = {}) => chargedResult({ run_id: runId, status: "failed", turn_status: "interrupted", process_exited: true, thread_cleanup: "closed",
    tokens_used: null, usage_status: "unknown", usage_upper_bound: 300, usage_source: "neuraldeep-host-response", goal_enforcement: "not-applicable", ...extra });
  const executor = {
    name: "fixture-charged-build",
    async execute({ worktree, runId }) {
      if (++executions === 1) throw new ExecutionBackendError("goal_usage_unavailable", "fixture usage missing", { executorResult: unmeasured(runId) });
      writeFileSync(path.join(worktree, "implementation.txt"), "ready\n");
      return chargedResult({ run_id: runId, thread_id: "second-thread", turn_id: "second-turn", tokens_used: 50, goal_enforcement: "not-applicable" });
    },
    async recover() { assert.fail("an attempt that already ended is not recovered"); },
    close() {},
  };
  const result = await runDeliveryLoop({ plan: modelLed, projectPath: project, runRoot, runId: "run-model-led", buildExecutor: executor, trialBackend: "local", reportDir: false });
  assert.equal(result.state.status, "verified", "no decision was requested");
  assert.equal(executions, 2);
  assert.equal(result.state.budget.tokens_used, 350);
  assert.equal(result.state.budget.unaccounted_attempts.length, 0);
  const counted = result.state.budget.accounted_turns.find((turn) => turn.executor_result === "executor/iteration-001.json");
  assert.deepEqual({ tokens: counted.tokens_used, source: counted.usage_source }, { tokens: 300, source: "host-reservation-upper-bound" });
  const receipt = JSON.parse(readFileSync(path.join(runRoot, "executor/iteration-001.json"), "utf8"));
  assert.deepEqual({ status: receipt.usage_status, by: receipt.usage_decision.by, policy: receipt.usage_decision.policy, measured: receipt.usage_decision.measured },
    { status: "reserved-upper-bound", by: "pritha", policy: "model-led-build", measured: false });
  assert.match(readFileSync(path.join(runRoot, "events.jsonl"), "utf8"), /"usage_decision_by":"pritha"/);
  // The status shown to the user says that part of the total is a reservation.
  assert.equal(deliveryExplanation(result.state).budget.reservedUsage, true);
  assert.equal(deliveryExplanation({ ...result.state, budget: { ...result.state.budget, accounted_turns: result.state.budget.accounted_turns.map((turn) => ({ ...turn, usage_source: "goal" })) } }).budget.reservedUsage, undefined);
});

test("a build Pritha leads still stops when the attempt has not provably ended or its reservation is unknown", async () => {
  for (const [name, patch] of [["running", { status: "uncertain", turn_status: "unknown", process_exited: false, thread_cleanup: "pending" }], ["no-reservation", { usage_upper_bound: undefined }]]) {
    const project = repository();
    const stateRoot = mkdtempSync(path.join(os.tmpdir(), "pritha-loop-model-led-blocked-"));
    const runRoot = path.join(stateRoot, "builds", "fixture-agent", `run-${name}`);
    let executions = 0;
    const executor = {
      name: "fixture-charged-build",
      async execute({ runId }) {
        executions++;
        throw new ExecutionBackendError("goal_usage_unavailable", "fixture usage missing", { executorResult: chargedResult({ run_id: runId, status: "failed", turn_status: "interrupted", process_exited: true,
          thread_cleanup: "closed", tokens_used: null, usage_status: "unknown", usage_upper_bound: 300, goal_enforcement: "not-applicable", ...patch }) });
      },
      close() {},
    };
    const blocked = await runDeliveryLoop({ plan: { ...plan(), delivery_policy: { repair_policy: "model-led" } }, projectPath: project, runRoot, runId: `run-${name}`, buildExecutor: executor, trialBackend: "local", reportDir: false });
    assert.equal(blocked.state.status, "blocked", name);
    assert.equal(blocked.state.blockers[0].code, "goal_usage_unavailable");
    assert.equal(blocked.state.budget.tokens_used, 0);
    assert.equal(blocked.state.blockers[0].options.some((option) => option.id === "count-reserved"), false);
    assert.equal(executions, 1);
  }
});

test("a stopped build Pritha leads resumes by itself once the interrupted attempt is recovered", async () => {
  const project = repository();
  const stateRoot = mkdtempSync(path.join(os.tmpdir(), "pritha-loop-model-led-resume-"));
  const runRoot = path.join(stateRoot, "builds", "fixture-agent", "run-stopped");
  const modelLed = { ...plan(), delivery_policy: { repair_policy: "model-led" } };
  let executions = 0, recoveries = 0;
  const executor = {
    name: "fixture-charged-build",
    async execute({ worktree, runId }) {
      // Stop: the worker ended while its request was in flight.
      if (++executions === 1) throw new ExecutionBackendError("goal_usage_unavailable", "fixture stopped", { executorResult: chargedResult({ run_id: runId, executor: "fixture-charged-build", status: "uncertain", turn_status: "unknown",
        process_exited: false, thread_cleanup: "pending", tokens_used: null, usage_status: "unknown", goal_enforcement: "not-applicable" }) });
      writeFileSync(path.join(worktree, "implementation.txt"), "ready\n");
      return chargedResult({ run_id: runId, thread_id: "second-thread", turn_id: "second-turn", tokens_used: 50, goal_enforcement: "not-applicable" });
    },
    async recover(input, saved) {
      recoveries++;
      return { ...saved, status: "interrupted", turn_status: "interrupted", process_exited: true, thread_cleanup: "closed", usage_upper_bound: 300 };
    },
    close() {},
  };
  const request = { plan: modelLed, projectPath: project, runRoot, runId: "run-stopped", buildExecutor: executor, trialBackend: "local", reportDir: false };
  const stopped = await runDeliveryLoop(request);
  assert.equal(stopped.state.blockers[0].code, "goal_usage_unavailable");
  const resumed = await resumeDelivery("run-stopped", { root: project, stateRoot, allowDraft: true, answer: "retry-accounting", buildExecutor: executor, trialBackend: "local", reportDir: false });
  assert.equal(resumed.state.status, "verified");
  assert.deepEqual({ executions, recoveries, tokens: resumed.state.budget.tokens_used }, { executions: 2, recoveries: 1, tokens: 350 });
  assert.equal(JSON.parse(readFileSync(path.join(runRoot, "executor/iteration-001.json"), "utf8")).usage_decision.by, "pritha");
});

test("failed receipt recovery keeps unknown usage blocked without another build", async () => {
  const project = repository();
  const stateRoot = mkdtempSync(path.join(os.tmpdir(), "pritha-loop-recovery-failure-"));
  const runRoot = path.join(stateRoot, "builds", "fixture-agent", "run-pending");
  let executions = 0;
  const executor = {
    name: "fixture-charged-build",
    async execute({ runId }) { executions++; return chargedResult({ executor: this.name, run_id: runId, tokens_used: null, usage_status: "unknown" }); },
    async recover() { throw new Error("disconnected fixture"); },
    close() {},
  };
  await runDeliveryLoop({ plan: plan(), projectPath: project, runRoot, runId: "run-pending", buildExecutor: executor, trialBackend: "local", reportDir: false });
  const result = await resumeDelivery("run-pending", { root: project, stateRoot, allowDraft: true, answer: "retry-accounting", buildExecutor: executor, trialBackend: "local", reportDir: false });
  assert.equal(result.state.blockers[0].code, "goal_usage_unavailable");
  assert.equal(executions, 1);
  assert.equal(result.state.budget.unaccounted_attempts.length, 1);
});

for (const scenario of ["overshoot", "modified-verifier"]) {
  test(`usage recovery preserves the ${scenario} gate`, async () => {
    const project = repository();
    const stateRoot = mkdtempSync(path.join(os.tmpdir(), "pritha-loop-recovery-gate-"));
    const runId = `run-${scenario}`;
    const runRoot = path.join(stateRoot, "builds", "fixture-agent", runId);
    let executions = 0;
    const executor = {
      name: "fixture-charged-build",
      async execute({ worktree, runId }) {
        executions++;
        if (scenario === "modified-verifier") writeFileSync(path.join(worktree, "eval.mjs"), "process.stdout.write('READY');\n");
        return chargedResult({ executor: this.name, run_id: runId, tokens_used: null, usage_status: "unknown" });
      },
      async recover(input, saved) { return { ...saved, tokens_used: 211, usage_status: "measured" }; },
      close() {},
    };
    const initial = await runDeliveryLoop({ plan: plan(), projectPath: project, runRoot, runId, buildExecutor: executor, trialBackend: "local", reportDir: false, budget: { maxTokens: 100 } });
    assert.equal(initial.state.blockers[0].code, "goal_usage_unavailable");
    const frozenInputs = readFileSync(path.join(runRoot, "protected-trial-inputs.json"), "utf8");
    const result = await resumeDelivery(runId, { root: project, stateRoot, allowDraft: true, answer: "retry-accounting", buildExecutor: executor, trialBackend: "local", reportDir: false });
    assert.equal(result.state.status, "blocked");
    assert.equal(result.state.blockers[0].code, scenario === "overshoot" ? "token_budget_exhausted" : "trial_input_baseline_changed");
    if (scenario === "overshoot") assert.equal(result.state.budget.tokens_used, 211);
    assert.equal(executions, 1);
    assert.equal(readFileSync(path.join(runRoot, "protected-trial-inputs.json"), "utf8"), frozenInputs);
    assert.equal(readFileSync(path.join(project, "implementation.txt"), "utf8"), "not-ready\n");
  });
}

for (const separateAmendment of [false, true]) {
test(`a user budget extension preserves resume guidance and the approved plan (${separateAmendment ? 'separate commands' : 'combined command'})`, async () => {
  const project = repository();
  const stateRoot = mkdtempSync(path.join(os.tmpdir(), "pritha-loop-budget-continue-"));
  const runRoot = path.join(stateRoot, "builds", "fixture-agent", "run-extend");
  let executions = 0;
  const executor = {
    name: "fixture-charged-build",
    async execute({ worktree, runId, tokenBudget, guidance }) {
      executions++;
      assert.equal(runId, "run-extend");
      if (executions === 2) {
        assert.equal(tokenBudget, 200);
        assert.equal(guidance, "Write ready to implementation.txt; keep the verifier unchanged.");
        writeFileSync(path.join(worktree, "implementation.txt"), "ready\n");
      }
      return chargedResult({ executor: this.name, run_id: runId, thread_id: `thread-${executions}`, tokens_used: executions === 1 ? 100 : 80 });
    },
    close() {},
  };
  const paused = await runDeliveryLoop({ plan: plan(), projectPath: project, runRoot, runId: "run-extend", buildExecutor: executor, trialBackend: "local", reportDir: false, budget: { maxTokens: 100 } });
  assert.equal(paused.state.blockers[0].code, "token_budget_exhausted");
  assert.ok(paused.state.blockers[0].options.some(option => option.id === "extend-budget"));
  const frozenPlan = readFileSync(path.join(runRoot, "trial-plan.json"), "utf8");
  const initialTrials = readFileSync(path.join(runRoot, "trial-results/verification-001.json"), "utf8");
  const amendment = { root: project, stateRoot, allowDraft: true, answeredBy: "user", budgetRequestId: "extend-200", addTokens: 200, buildExecutor: executor, trialBackend: "local", reportDir: false,
    guidance: "Write ready to implementation.txt; keep the verifier unchanged." };
  if (separateAmendment) await amendDeliveryBudget("run-extend", amendment);
  const finished = await resumeDelivery("run-extend", { ...amendment, ...(separateAmendment ? { addTokens: undefined } : {}) });
  assert.equal(finished.state.status, "verified");
  assert.equal(finished.state.operator_guidance, amendment.guidance);
  assert.equal(finished.worktree.worktree, paused.worktree.worktree);
  assert.deepEqual(finished.state.spec, paused.state.spec);
  assert.equal(finished.state.budget.tokens_used, 180);
  assert.equal(finished.state.budget.max_tokens, 300);
  assert.equal(finished.state.budget.amendments.length, 1);
  await amendDeliveryBudget("run-extend", amendment);
  assert.equal(readDeliveryLedger(runRoot).budget.max_tokens, 300);
  assert.equal(executions, 2);
  assert.equal(readFileSync(path.join(runRoot, "trial-plan.json"), "utf8"), frozenPlan);
  assert.equal(readFileSync(path.join(runRoot, "trial-results/verification-001.json"), "utf8"), initialTrials);
});
}

test('budget recovery does not count the unchanged scaffold as another failed repair',async()=>{
  const project=repository(),stateRoot=mkdtempSync(path.join(os.tmpdir(),'pritha-loop-interrupted-')),runRoot=path.join(stateRoot,'builds','fixture-agent','run-interrupted');let calls=0;
  const executor={name:'fixture-budget-interruption',async execute({worktree,runId,iteration,tokenBudget}){
    calls++;
    if(calls===1)throw new ExecutionBackendError('token_budget_exhausted','request stopped before implementation',{executorResult:chargedResult({executor:this.name,run_id:runId,iteration,token_budget:tokenBudget,status:'failed',turn_status:'interrupted',process_exited:true,thread_id:'first-thread',tokens_used:100,error_code:'provider_budget_exhausted'})});
    writeFileSync(path.join(worktree,'implementation.txt'),'ready\n');return chargedResult({executor:this.name,run_id:runId,thread_id:'second-thread',tokens_used:80});
  },close(){}};
  const first=await runDeliveryLoop({plan:plan(),projectPath:project,runRoot,runId:'run-interrupted',buildExecutor:executor,trialBackend:'local',reportDir:false,budget:{maxTokens:120,maxIterations:2,repeatedFailureThreshold:2}});
  assert.equal(first.state.blockers[0].code,'token_budget_exhausted');assert.equal(first.state.consecutive_failure_count,1);
  const verified=await resumeDelivery('run-interrupted',{root:project,stateRoot,allowDraft:true,hostOnly:true,buildExecutor:executor,trialBackend:'local',reportDir:false});
  assert.equal(verified.state.blockers[0].code,'token_budget_exhausted');assert.equal(calls,1,'host verification must not dispatch another builder');
  assert.equal(verified.state.budget.tokens_used,100);assert.ok(verified.state.blockers[0].options.some(option=>option.id==='extend-budget'));
  // A pre-fix ledger may already have lost the reservation blocker. Only the
  // exact latest, accounted receipt can recover it for a new explicit grant.
  const legacy=transitionDelivery(runRoot,'blocked',{phase:'verification_needs_implementation',blockers:[{...verified.state.blockers[0],code:'verification_needs_implementation'}]}).state;
  assert.equal(deliveryBudgetExtensionAllowed(runRoot,legacy),true);
  for(const patch of [{status:'abandoned'},{iteration:2},{budget:{...legacy.budget,max_tokens:320}},{budget:{...legacy.budget,legacy_usage_unverified:true}},{budget:{...legacy.budget,unaccounted_attempts:[{reason:'usage_unavailable'}]}},{blockers:[{...legacy.blockers[0],code:'verifier_modified'}]}]){
    assert.equal(deliveryBudgetExtensionAllowed(runRoot,{...legacy,...patch}),false);
  }
  const receiptFile=path.join(runRoot,legacy.executor_last_result),receipt=JSON.parse(readFileSync(receiptFile,'utf8'));
  for(const patch of [{run_id:'different-run'},{iteration:2},{tokens_used:0},{process_exited:false},{thread_cleanup:'pending'},{error_code:'neuraldeep_model_identity_mismatch'}]){
    writeFileSync(receiptFile,JSON.stringify({...receipt,...patch}));assert.equal(recordedDeliveryBudgetBlocker(runRoot,legacy),null);
  }
  writeFileSync(receiptFile,JSON.stringify(receipt));
  const timeOnly=await amendDeliveryBudget('run-interrupted',{root:project,stateRoot,allowDraft:true,answeredBy:'user',budgetRequestId:'time-only-recovery',addElapsedMs:10000});
  assert.equal(timeOnly.state.status,'blocked');assert.equal(timeOnly.state.blockers[0].code,'token_budget_exhausted','time alone cannot resolve a token reservation shortfall');
  await amendDeliveryBudget('run-interrupted',{root:project,stateRoot,allowDraft:true,answeredBy:'user',budgetRequestId:'budget-recovery-1',addTokens:200});
  assert.equal(recordedDeliveryBudgetBlocker(runRoot,readDeliveryLedger(runRoot)),null,'an authorized extension supersedes the old shortfall');
  const second=await resumeDelivery('run-interrupted',{root:project,stateRoot,allowDraft:true,buildExecutor:executor,trialBackend:'local',reportDir:false});
  assert.equal(second.state.status,'verified');assert.equal(calls,2);assert.equal(second.state.budget.tokens_used,180);assert.equal(second.state.budget.max_iterations,2);assert.equal(second.state.failure_history.length,1);
});

for (const turnStatus of ["completed", "unknown"]) {
  test(`host-only verification respects the ${turnStatus} execution state without a new model turn`, async () => {
    const project = repository();
    const stateRoot = mkdtempSync(path.join(os.tmpdir(), "pritha-loop-host-only-"));
    const runId = `run-host-${turnStatus}`;
    const runRoot = path.join(stateRoot, "builds", "fixture-agent", runId);
    let executions = 0;
    const executor = {
      name: "fixture-charged-build",
      async execute({ worktree, runId }) {
        executions++;
        writeFileSync(path.join(worktree, "implementation.txt"), "ready\n");
        return chargedResult({ executor: this.name, run_id: runId, tokens_used: null, usage_status: "unknown", turn_status: turnStatus });
      },
      close() {},
    };
    await runDeliveryLoop({ plan: plan(), projectPath: project, runRoot, runId, buildExecutor: executor, trialBackend: "local", reportDir: false });
    const result = await resumeDelivery(runId, { root: project, stateRoot, allowDraft: true, hostOnly: true, buildExecutor: executor, trialBackend: "local", reportDir: false });
    assert.equal(result.state.status, turnStatus === "completed" ? "verified" : "blocked");
    assert.equal(result.state.budget.unaccounted_attempts.length, 1, "verification cannot invent missing usage");
    assert.equal(executions, 1);
  });
}

test("concurrent delivery orchestration cannot dispatch a second attempt for the same run", async () => {
  const project = repository();
  const runRoot = path.join(mkdtempSync(path.join(os.tmpdir(), "pritha-loop-exclusive-")), "builds", "fixture-agent", "run-exclusive");
  let started;
  const running = new Promise(resolve => { started = resolve; });
  let finish;
  const held = new Promise(resolve => { finish = resolve; });
  let executions = 0;
  const executor = new FunctionBuildExecutor(async ({ worktree }) => {
    executions++; started(); await held;
    writeFileSync(path.join(worktree, "implementation.txt"), "ready\n");
    return { summary: "implemented" };
  });
  const request = { plan: plan(), projectPath: project, runRoot, runId: "run-exclusive", buildExecutor: executor, trialBackend: "local", reportDir: false };
  const first = runDeliveryLoop(request);
  try {
    await running;
    await assert.rejects(runDeliveryLoop(request), error => error.code === "delivery_running");
  } finally { finish(); }
  assert.equal((await first).state.status, "verified");
  assert.equal(executions, 1);
});


test("unavailable provider build runtime preserves its retry action without recommending Codex", async () => {
  const project = repository();
  const runRoot = path.join(mkdtempSync(path.join(os.tmpdir(), "pritha-provider-runtime-")), "builds", "fixture-agent", "run-provider-runtime");
  let executions = 0;
  const executor = {
    name: "claude-code-build",
    async probe() { return { backend: this.name, available: false, error: "provider_credential_access_denied" }; },
    async execute() { executions++; throw new Error("Must not execute before credential access works"); },
    close() {},
  };
  const result = await runDeliveryLoop({ plan: plan(), projectPath: project, runRoot, runId: "run-provider-runtime", buildExecutor: executor, trialBackend: "local", reportDir: false });
  assert.equal(result.state.status, "blocked");assert.equal(executions, 0);
  assert.equal(result.state.iteration,0);assert.equal(result.state.budget.tokens_used,0);
  const blocker = result.state.blockers[0];assert.equal(blocker.code, "build_runtime_unavailable");
  assert.equal(blocker.summary, "provider_credential_access_denied");
  const retry = blocker.options.find(option => option.id === "retry-after-upgrade");
  assert.ok(retry);assert.match(retry.effect, /selected executor|provider connection/);assert.doesNotMatch(JSON.stringify(blocker), /Codex/);
});

test('repairing a failed runtime probe preserves the only approved implementation iteration',async()=>{
  const project=repository(),stateRoot=mkdtempSync(path.join(os.tmpdir(),'pritha-runtime-repair-'));
  const runId='run-runtime-repair',runRoot=path.join(stateRoot,'builds','fixture-agent',runId);
  let ready=false,executions=0;
  const executor=new FunctionBuildExecutor(async input=>{
    executions++;writeFileSync(path.join(input.worktree,'implementation.txt'),'ready\n');
    return {summary:'implemented',changed_files:['implementation.txt'],tokens_used:12,thread_id:'runtime-repair-thread',turn_id:'runtime-repair-turn'};
  });
  executor.probe=async()=>({backend:executor.name,available:ready,error:ready?null:'provider_unavailable'});
  const initial=await runDeliveryLoop({plan:plan(),projectPath:project,runRoot,runId,budget:{maxIterations:1,maxTokens:100,maxElapsedMs:60000},buildExecutor:executor,trialBackend:'local',reportDir:false});
  assert.equal(initial.state.blockers[0].code,'build_runtime_unavailable');
  assert.equal(initial.state.iteration,0);assert.equal(executions,0);
  ready=true;
  const resumed=await resumeDelivery(runId,{root:project,stateRoot,allowDraft:true,answer:'retry-after-upgrade',buildExecutor:executor,trialBackend:'local',reportDir:false});
  assert.equal(resumed.state.status,'verified',JSON.stringify(resumed.state.blockers));assert.equal(resumed.state.iteration,1);assert.equal(executions,1);
  assert.equal(resumed.state.budget.tokens_used,12);assert.equal(resumed.state.budget.max_tokens,100);
  assert.equal(resumed.state.budget.max_iterations,1);assert.equal(resumed.state.budget.max_elapsed_ms,60000);
  assert.deepEqual(resumed.state.budget.amendments,[]);
});

// A revision starts from a version that already works: its checks pass before any build.
function appliedRepository() {
  const root = repository();
  writeFileSync(path.join(root, "implementation.txt"), "ready\n", "utf8");
  git(root, ["commit", "-am", "applied version"]);
  return root;
}

function revisionRun(name, project) {
  const stateRoot = mkdtempSync(path.join(os.tmpdir(), "pritha-loop-revision-"));
  const runRoot = path.join(stateRoot, "builds", "fixture-agent", name);
  const options = { trialBackend: "local", reportDir: path.join(stateRoot, "reports") };
  const report = (file) => readFileSync(file, "utf8");
  return { stateRoot, runRoot, options, report, resume: (extra) => resumeDelivery(name, { root: project, stateRoot, allowDraft: true, ...options, ...extra }) };
}

test("a revision whose checks already pass on the applied version builds nothing and is not verified", async () => {
  const project = appliedRepository();
  const run = revisionRun("run-undemonstrated", project);
  let builds = 0;
  const executor = new FunctionBuildExecutor(async () => { builds += 1; return { summary: "unexpected", changed_files: [] }; });
  const result = await runDeliveryLoop({ plan: plan(), projectPath: project, runRoot: run.runRoot, runId: "run-undemonstrated",
    buildExecutor: executor, requireDemonstratedChange: true, ...run.options });

  assert.equal(result.state.status, "blocked");
  assert.equal(result.state.blockers[0].code, "improvement_not_demonstrated");
  assert.match(result.state.blockers[0].summary, /No build was started and nothing was changed/);
  assert.deepEqual(result.state.blockers[0].options.map((option) => option.id), ["revise-examples", "repair-without-example", "stop-run"]);
  assert.equal(builds, 0);
  assert.equal(result.state.iteration, 0);
  assert.deepEqual(result.state.change_policy, { mode: "revision", demonstrated_by: null, code_change: null });
  assert.equal(readDeliveryWorktreeFile(result, "implementation.txt"), "ready\n");
  const explained = deliveryExplanation(result.state).blockers[0];
  assert.equal(explained.title, "Revision shows no change");
  assert.deepEqual(explained.options.map((option) => option.label), ["Revise the examples", "Repair without an example", "Stop"]);
  assert.match(run.report(result.reportPath), /## Change demonstration\n\n- Not demonstrated: no check of this revision failed on the applied version\./);

  // The policy is in the ledger: a resume that does not repeat the option still refuses.
  const again = await run.resume({ buildExecutor: executor });
  assert.equal(again.state.blockers[0].code, "improvement_not_demonstrated");
  // Ending the revision leaves the applied version as it was.
  const ended = await run.resume({ buildExecutor: executor, answer: "revise-examples" });
  assert.equal(ended.state.status, "abandoned");
  assert.equal(builds, 0);
  assert.equal(readFileSync(path.join(project, "implementation.txt"), "utf8"), "ready\n");

  // A first build keeps its meaning: passing checks without the revision policy are a verified result.
  const first = revisionRun("run-first-build", project);
  const plain = await runDeliveryLoop({ plan: plan(), projectPath: project, runRoot: first.runRoot, runId: "run-first-build", buildExecutor: executor, ...first.options });
  assert.equal(plain.state.status, "verified");
  assert.equal(plain.state.change_policy, undefined);
  assert.doesNotMatch(first.report(plain.reportPath), /Change demonstration/);
});

function readDeliveryWorktreeFile(result, file) {
  return readFileSync(path.join(result.worktree.worktree, file), "utf8");
}

test("a repair without an example ends only after a build that changes the project", async () => {
  const project = appliedRepository();
  const run = revisionRun("run-repair", project);
  let builds = 0;
  let change = false;
  const seen = [];
  const executor = new FunctionBuildExecutor(async ({ worktree, failures }) => {
    builds += 1;
    seen.push(failures.map((item) => item.id));
    if (change) writeFileSync(path.join(worktree, "notes.txt"), "repaired\n", "utf8");
    return { summary: change ? "repaired" : "nothing to do", changed_files: change ? ["notes.txt"] : [] };
  });
  const blocked = await runDeliveryLoop({ plan: plan(), projectPath: project, runRoot: run.runRoot, runId: "run-repair",
    buildExecutor: executor, requireDemonstratedChange: true, ...run.options });
  assert.equal(blocked.state.blockers[0].code, "improvement_not_demonstrated");

  // The operator allows a repair that no check shows. The build runs, changes nothing, and that is not a result.
  const unchanged = await run.resume({ buildExecutor: executor, answer: "repair-without-example", answeredBy: "user" });
  assert.equal(unchanged.state.status, "blocked");
  assert.equal(unchanged.state.blockers[0].code, "repair_no_changes_applied");
  assert.deepEqual(unchanged.state.blockers[0].options.map((option) => option.id), ["retry-build", "add-guidance", "stop-run"]);
  assert.equal(builds, 1);
  assert.equal(unchanged.state.iteration, 1);
  assert.equal(unchanged.state.change_policy.code_change.required_by, "user");
  assert.deepEqual(seen[0], ["requested-repair"]);
  assert.equal(deliveryExplanation(unchanged.state).blockers[0].title, "Repair changed nothing");

  // Another build that does change the project completes the run.
  change = true;
  const repaired = await run.resume({ buildExecutor: executor, answer: "retry-build" });
  assert.equal(repaired.state.status, "verified");
  assert.equal(builds, 2);
  assert.equal(repaired.state.iteration, 2);
  assert.deepEqual(seen[1], ["requested-repair"]);
  // A requested repair is not a failed check.
  assert.equal((repaired.state.failure_history || []).length, 0);
  assert.equal(repaired.state.change_policy.demonstrated_by, null);
  assert.equal(readDeliveryWorktreeFile(repaired, "notes.txt"), "repaired\n");
  assert.equal(existsSync(path.join(project, "notes.txt")), false);
  const report = run.report(repaired.reportPath);
  assert.match(report, /- Not demonstrated by a failing check: every check already passed on the applied version\./);
  assert.match(report, /- A repair without an example was requested by: user/);
  assert.match(report, /The checks show that earlier behavior still holds, not that the requested change was made\./);
});

test("a repair requested with the revision is built at once", async () => {
  const project = appliedRepository();
  const run = revisionRun("run-requested-repair", project);
  let builds = 0;
  const executor = new FunctionBuildExecutor(async ({ worktree }) => {
    builds += 1;
    writeFileSync(path.join(worktree, "notes.txt"), "repaired\n", "utf8");
    return { summary: "repaired", changed_files: ["notes.txt"] };
  });
  const result = await runDeliveryLoop({ plan: plan(), projectPath: project, runRoot: run.runRoot, runId: "run-requested-repair",
    buildExecutor: executor, requireDemonstratedChange: true, requireCodeChange: true, ...run.options });
  assert.equal(result.state.status, "verified");
  assert.equal(builds, 1);
  assert.equal(result.state.iteration, 1);
  assert.equal(result.state.change_policy.code_change.required_by, "request");
  assert.match(run.report(result.reportPath), /A repair without an example was requested by: request/);

  // Host-only verification cannot stand in for the build a repair needs.
  const hostOnly = revisionRun("run-requested-repair-host", project);
  const waiting = await runDeliveryLoop({ plan: plan(), projectPath: project, runRoot: hostOnly.runRoot, runId: "run-requested-repair-host",
    buildExecutor: executor, requireDemonstratedChange: true, requireCodeChange: true, hostOnly: true, ...hostOnly.options });
  assert.equal(waiting.state.blockers[0].code, "verification_needs_implementation");
  assert.match(waiting.state.blockers[0].summary, /requested repair has not been built yet/);
  assert.equal(builds, 1);
});

test("a revision is demonstrated by the check that fails on the applied version", async () => {
  // The applied version here does not satisfy the revised check, as after a real change request.
  const project = repository();
  const run = revisionRun("run-demonstrated", project);
  const executor = new FunctionBuildExecutor(async ({ worktree, failures }) => {
    assert.equal(failures.some((item) => item.id === "requested-repair"), false);
    writeFileSync(path.join(worktree, "implementation.txt"), "ready\n", "utf8");
    return { summary: "implemented", changed_files: ["implementation.txt"] };
  });
  const result = await runDeliveryLoop({ plan: plan(), projectPath: project, runRoot: run.runRoot, runId: "run-demonstrated",
    buildExecutor: executor, requireDemonstratedChange: true, ...run.options });
  assert.equal(result.state.status, "verified");
  assert.equal(result.state.iteration, 1);
  assert.deepEqual(result.state.change_policy.demonstrated_by, { verification: "trial-results/verification-001.json", trials: ["main"] });
  const first = JSON.parse(readFileSync(path.join(run.runRoot, "trial-results/verification-001.json"), "utf8"));
  assert.equal(first.verification_status, "failed");
  const report = run.report(result.reportPath);
  assert.match(report, /- Demonstrated by checks that failed on the applied version before any build: main/);
  assert.match(report, /- Evidence reference: trial-results\/verification-001\.json/);
});
