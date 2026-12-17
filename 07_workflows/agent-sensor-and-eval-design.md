---
id: agent-sensor-and-eval-design
type: workflow
status: experimental
created: 2026-08-22
updated: 2026-12-17
topics:
  - agent-engineering
  - feedback-sensors
  - agent-evals
  - observability
  - rapid-feedback-loops
tools:
  - Codex
  - OpenTelemetry
sources:
  - 04_standards/agent-feedback-sensors-and-evaluation-loops.md
  - 04_standards/agent-harness-evaluation.md
  - 04_standards/agent-trajectory-control-and-evidence.md
related:
  standards:
    - 04_standards/agent-feedback-sensors-and-evaluation-loops.md
    - 04_standards/agent-harness-evaluation.md
    - 04_standards/agent-trajectory-control-and-evidence.md
  workflows:
    - 07_workflows/agents-mother.md
  templates:
    - 08_templates/agent-project-contract.md
  decisions:
    - 05_decisions/2026-08-16-outcome-driven-agent-delivery.md
    - 05_decisions/2026-12-17-document-qa-evaluation.md
supersedes: []
superseded_by: []
memory_domain: agent-building-knowledge
memory_domains:
  - agent-building-knowledge
subject:
  kind: workflow
  id: agent-sensor-and-eval-design
privacy: public
retention: durable
review_status: reviewed
confidence: high
---

# Workflow: Agent Sensor and Eval Design

Status: experimental

## Implementation inventory — 2026-09-06

This remains a draft design, not a claim that a universal sensor harness ships.
Implemented primitives: contract/outcome validation (`contract.mjs`,
`outcome-spec.mjs`), deterministic Trials and protected inputs (`trial-runner.mjs`,
`trial-input-declarations.mjs`), command timeout/output controls
(`execution-backends.mjs`), result/revision/acceptance projection
(`result-readiness.mjs`), explicit operator probes (`command-probe.mjs`) and
manual platform self-test. Their corresponding `tests/agents-mother-*.test.mjs`
and `tests/async-probe.test.mjs` provide regression evidence.

A generic sensor manifest/runtime, automated sensor decay remediation,
calibrated LLM judges, entropy scoring and periodic sensor jobs are proposed;
they are not enabled or required merely because this document describes them.
No background sensor service is installed by this roadmap preparation.

## Goal

Manual incident intake is now specified in `07_workflows/agent-failure-to-trial.md`, with the reusable `08_templates/agent-failure-evidence.md`. It binds observations to the deployed revision and requires negative/positive controls before promotion to a protected Trial. This does not implement a universal sensor runtime or scheduled collection.

Turn an accepted agent outcome and risk model into executable constraints,
fast feedback sensors, representative evals, production metrics and a durable
improvement loop before scaffold or delivery is considered ready.

## Inputs

- draft agent contract;
- independently authored Outcome Spec and Trial coverage;
- selected tools, permissions, runtime and deployment mode;
- critical side effects and human approval boundaries;
- comparable failures from Pritha memory and current project evidence.

## Algorithm

### 1. Define claims and failure modes

For every core outcome, critical side effect and recovery path, write:

- the claim that must be true;
- the observable final state;
- likely failure modes;
- consequence if undetected;
- who can authoritatively decide success.

Include at minimum false completion, repeated or stalled execution, stale
state, invalid tool arguments, partial side effects, unavailable dependencies,
budget exhaustion and evaluator tampering.

### 2. Choose the lowest adequate verification layer

For each claim, decide in this order:

1. Can an exception-free deterministic invariant enforce it?
2. If not, can a representative domain eval grade it?
3. If not, what explicit human judgment or approval is required?

Do not classify a model-based grader as deterministic. Do not encode nuanced
product judgment as a brittle invariant merely to automate it.

### 3. Place the sensor

Map each selected sensor to one or more placements:

- pre-action;
- in-loop;
- post-action;
- pre-commit/local;
- CI/offline;
- production;
- periodic drift/entropy review.

Prefer early placement when it can prevent damage. Prefer post-action read-back
when an external API can acknowledge a call without producing the intended
durable state.

### 4. Specify the sensor contract

Record for every sensor:

| Field | Required content |
| --- | --- |
| ID | stable project-local identifier |
| Claim/risk | what it proves or detects |
| Class | deterministic, inferential or human |
| Trigger | when and how often it runs |
| Evidence | exact state, artifact, event or judgment observed |
| Result | pass, fail, unknown, timeout or infrastructure error |
| Message | concise cause and safe remediation |
| Recovery | retry, rollback, degrade, escalate or stop |
| Budget | latency, cost, sample rate and timeout |
| Integrity | who may modify sensor, fixtures and results |
| Retention | redaction and storage policy |
| Readiness | planned, implemented, ready, degraded or blocked |

### 5. Protect the verifier

- Keep evaluator code, gold fixtures, Outcome Spec locks, approval evidence and
  baseline outside the executor's writable roots.
- Bind results to the exact agent/harness version and workspace revision.
- Treat protected-input mutation, stale evidence and symlink escape as policy
  failures rather than successful Trials.
- If protection is impossible, mark the evidence untrusted and require an
  independent run or human review.

### 6. Define balanced metrics

Choose:

- one primary verified outcome metric;
- safety and permission guardrails;
- semantic quality guardrails;
- latency, token and cost limits;
- trajectory measures for repetition, retries, repairs and handoffs;
- operational SLOs if deployed;
- learning measures for recurrence and incident conversion.

State the keep/revert thresholds before running an improvement experiment.

### 7. Run the fast loop

```text
hypothesis
  -> one bounded change
  -> deterministic sensors
  -> affected regression and capability evals
  -> compare outcome + guardrails + latency + cost
  -> keep | revert | escalate
  -> record attribution and next hypothesis
```

Run neighboring cases with the original reproduction to detect local
overfitting. Use multiple trials for stochastic behavior.

At a major model/runtime change, run the same loop in simplification mode:
remove or narrow one harness layer, re-run representative cases and retain the
simpler form only when outcomes and guardrails remain acceptable.

#### Document-grounded answer comparisons

Use this procedure when a promised outcome is an answer grounded in a specified document corpus. Put the case set and comparison method in the contract's domain-eval entry. [Accepted decision](../05_decisions/2026-12-17-document-qa-evaluation.md)

1. Freeze case IDs, questions, corpus revision, expected answerability and rubrics before generation. Include plausible questions for which the documents omit the requested detail. For a prompt or model comparison, give each version the exact same passages per case and keep answer keys with the grader.
2. Save the original final answer, status, citation, case and version IDs, input fingerprint and run outcome for each attempt. Record model, prompt, transport, timing and measured usage. Keep run data in the selected instance's private evaluation workspace. Use public or synthetic fixtures when the source or answer cannot be retained.
3. Review the saved answers with version labels hidden. For answerable cases, check whether sufficient evidence was retrieved, whether the text answers the whole question, and whether the cited passage supports it. For missing details, require the abstention status, a readable explanation and no invented answer or citation. Count a strict pass only when the text, status and citation agree.
4. Recalculate scores from the saved judgments when only aggregation changes. If the meaning of a criterion changes, review the same saved answers under the new rubric and keep both grading versions. A new prompt, model or evidence packet calls for fresh answers. Record exactly what changed.
5. Match by case ID and check the evidence fingerprints. Report supported answers, readable abstentions, and the IDs gained and lost as well as the total. Keep repeated trials distinguishable and use previously unseen cases to evaluate prompt changes after a set reaches its maximum score.

For the public standards suite, `grade.py blind "$RUN_DIR"` prepares the review packets once. Record the judgments in `adjudication.json`. From the repository root, the following commands recalculate the grades and compare two reviewed runs offline. `BEFORE` and `AFTER` can each be a graded run directory or a portable public results JSON. To compare prompts within a run, pass the same input twice and choose `--candidate-arm B`.

```sh
python3 scripts/experiments/standards-qa/grade.py compare "$RUN_DIR"
python3 scripts/experiments/standards-qa/compare-results.py "$BEFORE" "$AFTER" --baseline-arm A --candidate-arm A
```

### 8. Convert incidents into cheaper controls

For each repeated failure:

1. create a minimal redacted reproduction;
2. add a regression task and neighboring cases;
3. promote to an invariant only if the rule is universal and exception-free;
4. otherwise keep the semantic eval or human boundary;
5. verify the fix against the baseline and guardrails;
6. record owner, recurrence and false positives.

### 9. Gate readiness

Sensor design is ready only when:

- completion has an independent fresh verifier;
- consequential tools have pre-action controls;
- execution has time/step/token/cost/retry bounds and non-progress detection;
- critical side effects have post-action read-back;
- Outcome Trials cover core outcomes and recovery paths;
- evaluator integrity and evidence lineage are explicit;
- human judgment and acceptance boundaries are explicit;
- selected operational sensors have readiness states;
- the incident-to-regression owner and review cadence are named.

## Output

Write the result into `Sensor and feedback design` in the agent contract. Put
detailed task matrices in the Outcome Spec/Trial plan and implementation-level
sensor manifests in the child project. Record later changes in scaffold,
delivery and post-creation reports.

## Retrieval cues for Pritha

Use this workflow when a user asks how a new agent will:

- know that it is wrong;
- prove completion or a durable side effect;
- avoid infinite or repeated tool loops;
- measure quality, latency, cost or regressions;
- improve from incidents or user corrections;
- use tests, metrics, traces, validators or LLM-as-judge;
- run a fast experimentation or self-improvement cycle.
