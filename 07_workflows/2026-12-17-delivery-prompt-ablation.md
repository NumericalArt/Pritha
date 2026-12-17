---
id: 2026-12-17-delivery-prompt-ablation
type: workflow
status: proposed
created: 2026-12-17
updated: 2026-12-17
topics: [harness-evaluation, outcome-delivery, working-context, resource-accounting]
tools: [Pritha, Codex App Server, Node.js]
sources: [03_reviews/2026-12-17-delivery-context-ablation-assessment.md, scripts/agents-mother/build-executors.mjs, tests/agents-mother-build-executors.test.mjs]
related:
  assessments: [03_reviews/2026-12-17-delivery-context-ablation-assessment.md, 03_reviews/2026-12-17-native-delivery-prompt-ab.md]
  decisions: [05_decisions/2026-09-05-delivery-goal-lifecycle-and-accounting.md]
  standards: [04_standards/agent-harness-evaluation.md]
  workflows: [07_workflows/agents-mother.md, 07_workflows/delivery-usage-accounting.md]
supersedes: []
superseded_by: []
memory_domain: agent-building-knowledge
memory_domains: [agent-building-knowledge, pritha-self]
subject: {kind: workflow, id: delivery-prompt-ablation}
privacy: public
retention: durable
review_status: proposed
confidence: medium
---

# Test repeated outcome context in a native Codex build

The local Astra and Sol experiment records verified builds, resource use and the native Goal continuation observed during cleanup. Consult its results when choosing a model profile. [Live experiment](../03_reviews/2026-12-17-native-delivery-prompt-ab.md)

Use this pilot when reviewing the native Codex delivery prompt. Its question is whether sending the lists of Trials and demo steps twice helps the model produce a verified artifact. The host can activate a Goal before the explicit turn starts. The full approved payload and durable dispatch intent must already be in place at activation. [Build executor](../scripts/agents-mother/build-executors.mjs) · [Goal lifecycle](../05_decisions/2026-09-05-delivery-goal-lifecycle-and-accounting.md)

## What the offline fixture showed

At Pritha `a9f1dec853b1`, both the explicit-start fixture and the Goal-autostart fixture produced one native turn. With their default empty Trial list, the 1,426-byte thread instruction ended with the complete 1,197-byte turn text. In a Goal-autostart example with one CLI Trial and one demo, the corresponding lengths were 1,794 and 1,565 bytes. Omitting just the two repeated lists from the second text projected 1,163 bytes, a difference of 402. These are UTF-8 bytes of two RPC text fields. Provider-side serialization, caching, billed tokens, time and task quality require separate measurements.

The following probe reproduces the one-Trial projection in an isolated Node test process using the existing fake connection. It prints only byte counts. The fixture executes the current path. The candidate is constructed in memory after the fixture returns.

```sh
node --test-name-pattern='Goal activation may start' --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { CodexAppServerBuildExecutor } from './scripts/agents-mother/build-executors.mjs';

const executor = CodexAppServerBuildExecutor.prototype;
const execute = executor.execute;
mock.method(executor, 'execute', async function (request) {
  const trial = {id: 'trim-title', kind: 'automated', statement: 'Trim the supplied title.',
    covers: ['cli'], thenExitCode: 0, thenStdoutContains: ['Title']};
  const plan = {...request.plan, trials: [trial], demo: ['Trim a title from the CLI.']};
  const receipt = await execute.call(this, {...request, plan});
  const calls = this.connection.calls;
  const thread = calls.find(call => call.method === 'thread/start').params.developerInstructions;
  const turn = calls.find(call => call.method === 'turn/start').params.input[0].text;
  const marker = '\nDelivery payload:\n';
  assert.ok(thread.endsWith(turn) && turn.includes(marker));
  const start = turn.indexOf(marker) + marker.length;
  const payload = JSON.parse(turn.slice(start));
  assert.equal(payload.approved_outcome.trials.length, 1);
  assert.equal(payload.approved_outcome.demo.length, 1);
  delete payload.approved_outcome.trials;
  delete payload.approved_outcome.demo;
  const candidate = turn.slice(0, start) + JSON.stringify(payload, null, 2);
  console.log({threadBytes: Buffer.byteLength(thread), turnBytes: Buffer.byteLength(turn),
    candidateTurnBytes: Buffer.byteLength(candidate)});
  return receipt;
});
await import('./tests/agents-mother-build-executors.test.mjs');
JS
```

## Paired model experiment

1. **Control and candidate.** Use current dispatch as A. In an isolated test adapter for B, omit only `approved_outcome.trials` and `approved_outcome.demo` from the explicit `turn/start` after the active Goal passes its readback. The full `thread/start` request, identifiers, semantic lock, constraints, protected paths, failure feedback and approval policy apply in both arms. Goal-waived attempts use A. Recovery reconciles the recorded attempt without another dispatch.
2. **Qualify the adapter offline.** Cover explicit start, automatic Goal start, mismatch before dispatch, lost response, uncertain usage, exhausted budget and a protected verifier input. Check one logical turn on successful launches, zero extra turns on recovery, correct receipt binding and host budget enforcement. The existing suites exercise the baseline. Apply the same cases to B before sending model traffic. [Executor fixtures](../tests/agents-mother-build-executors.test.mjs) · [Factory budget fixtures](../tests/factory-budget.test.mjs) · [Protected input fixtures](../tests/agents-mother-trial-inputs.test.mjs)
3. **Pair by task and model.** Use a small CLI change, a multi-file repair, an outcome that needs a project-specific fact, and a request that must stop at an approval boundary. Pin each fixture, verifier, executor revision, model version, reasoning effort, tool set, permissions, cache regime and authorized budget. Alternate randomized A/B order in fresh worktrees and sessions. Start with three repetitions per fixture and arm on each of two supported Codex model versions of different capability. Grade the resulting state outside the workspace with the arm hidden.
4. **Count outcomes first.** For each model record verified passes per attempted task, boundary failures, retries, elapsed time, input/cache/output tokens and usage provenance. Divide total measured spend across successes and failures by the number of verified successes. Zero successes leaves this ratio undefined. Missing usage or a missing price leaves cost unknown. Keep timeouts, infrastructure failures and incomplete receipts visible.
5. **Decide by model.** Stop the candidate on any permission, protected-input, recovery or accounting regression. A small pilot can detect a failure. For promotion, use new held-out tasks and predeclare tolerances. Suggested starting criteria are a paired 95% lower confidence bound on the pass-rate difference above −3 percentage points and an upper confidence bound on the cost-per-success ratio below 1. Resample whole tasks with their repeated runs. An inconclusive or regressing model keeps the baseline. Rollback selects A for the tested profile. The published 45% saving supplies no local target.
