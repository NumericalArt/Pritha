---
id: 2026-12-17-native-delivery-prompt-ab
type: assessment
status: reviewed
created: 2026-12-17
updated: 2026-12-17
topics: [harness-evaluation, outcome-delivery, protected-trials, resource-accounting]
tools: [Pritha, Codex App Server, Node.js]
model_context: [gpt-6.3-astra, gpt-6.2-sol]
sources:
  - 03_reviews/2026-12-17-native-delivery-prompt-ab-results.json
  - scripts/agents-mother/build-executors.mjs
  - scripts/experiments/delivery-context/run.mjs
  - scripts/experiments/delivery-context/recover-archives.mjs
  - https://learn.chatgpt.com/docs/pricing
  - https://developers.openai.com/api/docs/pricing
related:
  assessments: [03_reviews/2026-12-17-delivery-context-ablation-assessment.md]
  decisions: [05_decisions/2026-09-05-delivery-goal-lifecycle-and-accounting.md]
  standards: [04_standards/agent-harness-evaluation.md]
  workflows: [07_workflows/2026-12-17-delivery-prompt-ablation.md]
supersedes: []
superseded_by: []
source_version: Pritha a9f1dec853b1 and Codex App Server 0.166.0-alpha.5.1
retrieved: 2026-12-17
verified: 2026-12-17
freshness_status: current
temporal_status: version-bound
valid_for: the two named hosted models at high effort on public Pritha implementation replays
memory_domain: agent-building-knowledge
memory_domains: [agent-building-knowledge, pritha-self]
subject: {kind: review, id: native-delivery-prompt-ab}
privacy: public
retention: durable
review_status: reviewed
confidence: medium
recommendation: decision
---

# Repeating Trials and demo steps in the native Codex builder

**Keep the current second message for both GPT-6.3 Astra and GPT-6.2 Sol.** Astra's 8.4% lower cost per success on the initial four tasks reversed on two fresh tasks. B cost 37.7% more per success there at equal quality. Sol showed a 9.8% saving on the initial sample, with a missed clarification in one artifact and an interval compatible with higher costs. The production choice is A for both tested model IDs at high effort. Keep B accessible through the experiment runner for future model or App Server revisions. [Attempt-level results](2026-12-17-native-delivery-prompt-ab-results.json)

The study used 54 real build attempts across six public historical Pritha tasks. Two qualified the transport, 48 formed the paired series and four independently checked Astra's result. The combined standard-price equivalent was **$11.3804**. Each charge contributes exactly once.

## Results on four historical tasks

The main series completed all 48 planned builds. Each model and arm ran three fresh attempts for each of four tasks. A success required a completed native implementation within the four-minute turn window and an independently verified, in-scope product. The artifact column also counts passing products left by a timed-out turn. All nine timeouts occurred on the Goal-budget classifier. [Per-attempt measurements and frozen schedule](2026-12-17-native-delivery-prompt-ab-results.json)

| Model at high effort | Second message | Successful builds | Passing artifacts | Total spend | USD per success |
| --- | --- | ---: | ---: | ---: | ---: |
| GPT-6.3 Astra | A, repeat | 10/12 | 12/12 | 4.0816 | 0.4082 |
| GPT-6.3 Astra | B, omit lists | 11/12 | 12/12 | 4.1106 | 0.3737 |
| GPT-6.2 Sol | A, repeat | 9/12 | 12/12 | 1.0914 | 0.1213 |
| GPT-6.2 Sol | B, omit lists | 9/12 | 11/12 | 0.9847 | 0.1094 |

**Astra.** B cut spend per completed, verified build by 8.4%. Its total spend rose by 0.7%. One additional timely completion accounted for the improved cost per success. If the operator values every passing artifact left on disk, the corresponding costs were $0.3401 for A and $0.3426 for B. The task-cluster 95% interval was 0 to +25 percentage points for completion quality and 0.709–0.962 for the B/A cost-per-success ratio. Both numerical thresholds qualified Astra for confirmation on new tasks. Four purpose-selected tasks limit the reach of these intervals.

**Sol.** B cut the measured cost per success by 9.8%, with the same nine successful builds in each arm. On the budget parser both arms timed out three times. One B artifact treated a two-line mixed instruction as ordinary text where the contract required clarification. It granted no budget change. The 12 budget artifacts across both models passed the supplementary TypeScript consumer check. For Sol, 255 of 256 task resamples had a defined cost ratio. Their 95% interval was 0.824–1.023. In the remaining draw every resampled task had zero successes in both arms. Sol did not qualify for promotion or the metered confirmation stage.

| Task | Astra successes A / B | Astra spend A / B | Sol successes A / B | Sol spend A / B |
| --- | ---: | ---: | ---: | ---: |
| API scaffold port | 3 / 3 | $0.7097 / $0.6459 | 3 / 3 | $0.1823 / $0.1757 |
| Archive document count | 3 / 3 | $0.7625 / $0.7458 | 3 / 3 | $0.2447 / $0.2158 |
| CLI parsers | 3 / 3 | $0.6471 / $0.6057 | 3 / 3 | $0.2183 / $0.2342 |
| Goal-budget parser | 1 / 2 | $1.9622 / $2.1132 | 0 / 0 | $0.4460 / $0.3590 |

The main series cost $10.2683 across successful and failed attempts. All 48 archive checks verified the sent text and the reconciled token counts. All recorded shell working directories and patch destinations fell inside their assigned workspaces. Replacing the two lists saved 1,499–2,704 UTF-8 bytes in the second message. Across the four tasks the paired task means for the first native request fell by approximately 351–608 input tokens. Cached reads accounted for 82.6–85.7% of aggregate input across the four model/arm combinations. Astra made 86 model requests in A and 89 in B. Sol made 71 and 70, respectively. [Portable data](2026-12-17-native-delivery-prompt-ab-results.json)

All 39 successful builds recorded an empty interrupted continuation lasting 4–17 ms after the primary turn. Each of the nine unsuccessful builds had one interrupted primary turn. The original strict combination of a passing product, a completed turn and exactly one native turn therefore had zero successes in every arm. Cost per strict success is undefined.

## Confirmation on two new Astra tasks

After Astra cleared the initial quality and cost thresholds, the confirmation runner froze two tasks from other parts of Pritha, their grading, the reversed pair order and its decision rule before either new task reached the model. The serializer replay used two historical behavioral tests and a compatibility check on the existing input validator. An offline Chromium page loaded the actual Task Chat stylesheet to measure line breaks, soft wrapping and the effect on surrounding text. Both historical parents failed and both fixes passed. Each arm ran once per task under the same native executor, high effort, 40,000-token Goal and four-minute deadline. [Confirmation protocol](../scripts/experiments/delivery-context/holdout.mjs) · [Grading fixtures](../scripts/experiments/delivery-context/holdout-cases.mjs)

| Held-out task | A success and cost | B success and cost | Change in cost |
| --- | ---: | ---: | ---: |
| Ordered text tool results in the Responses input module | Pass, $0.2185 | Pass, $0.2351 | +7.6% |
| Preserve whitespace in verified Task Chat output | Pass, $0.1208 | Pass, $0.2320 | +92.0% |
| **Cost per successful build** | **2/2, $0.1696** | **2/2, $0.2335** | **+37.7%** |

B passed all six checks across the two tasks and failed the confirmation requirement of lower pooled cost per success. On the CSS task its first input was 236 tokens shorter. Across the build, B used 21,470 uncached input tokens compared with 6,716 for A, even with one fewer model request. This accounts for much of the dollar difference. The two samples provide a concrete reversal under the observed cache conditions. Further work should treat cache behavior, task mix and the completion deadline as separate variables. [Serializer fix](https://github.com/NumericalArt/Pritha/commit/e8fe728dc8dc28521922c58c6301debbb64ebaab) · [Task Chat fix](https://github.com/NumericalArt/Pritha/commit/111e67aaa484489ec32c69874034a2fde933ead5) · [Attempt-level metrics](2026-12-17-native-delivery-prompt-ab-results.json)

For the API port, archive count and CLI tasks, the current Sol builder passed 9/9 at approximately $0.0717 per success. The current Astra builder also passed 9/9, at approximately $0.2355 per success. This is a practical reason to select Sol for similar short, deterministic work while retaining Pritha's existing prompt. The Goal-budget parser exposed the limits of that choice within a four-minute native turn.

## What changed in the experiment

Both arms used Pritha's native implementation executor. The thread received the full approved outcome before activation of a persisted Goal. A sent the current complete second message. B omitted only the two JSON lists of Trials and demo steps in the second message after the host confirmed the active Goal. Every run used a new workspace and thread. Both arms used the same binding rules, protected inputs, iteration count, model settings and authorization rules. [Executor](../scripts/agents-mother/build-executors.mjs) · [Experimental adapter](../scripts/experiments/delivery-context/adapter.mjs)

The paired study specified three repetitions of both arms for each model and task. Each model had its own sequential queue. Both queues ran concurrently. A and B were each scheduled first six times per model. The same arm was first in all three repetitions of the port and archive tasks for a given model. Provider-managed prompt caching could reuse prefixes across fresh workspaces and threads. The pilot allowed one build attempt per cell, a 40,000-token Goal allowance and a 240-second native turn deadline. The common admission threshold was $24 in standard-rate equivalents including the qualification calls, with a $2 reservation per in-flight attempt. [Frozen task schedule and admission logic](../scripts/experiments/delivery-context/run.mjs)

| Historical Pritha task | Product evidence |
| --- | --- |
| HTTP port in the API scaffold | Bare port names, fallback, numeric limits, generated health URL and both command allowlists. [Historical fix](https://github.com/NumericalArt/Pritha/commit/50fb2b3014ea2839f47add79fbb89013355c131c) |
| Document counts after agent removal | Archive manifests, timestamps, Markdown moves and full or partial explanations of a count drop. [Historical fix](https://github.com/NumericalArt/Pritha/commit/12efa8fc8b5f4632aee836ec72f935b6f6cb0078) |
| Shared CLI argument parsing | Both historical grammars, their different handling of equals signs and both application call sites. [Historical fix](https://github.com/NumericalArt/Pritha/commit/7025bfd449e976944332048c39ce44ad3446a929) |
| Direct Goal-budget instructions | Direct Russian and English commands, explicit continuation, invalid or ambiguous amounts, quoted instructions and scope. The artifact is a pure intent classifier. [Historical fix](https://github.com/NumericalArt/Pritha/commit/7c7f1720cb3ded7426a858432a4ba92624aa846e) |

The model saw a public slice exported from the parent commit, an immutable short brief, the Trial statements and demo. An independent deterministic grader copied only the allowlisted product and dependency files into a separate directory. It checked the hash of each protected input, scoped output, syntax and the historical or additional behavioral tests. The Node process had a restricted filesystem and the macOS sandbox denied network access. The coordinator kept model and arm labels separate from the grader inputs. All four parent snapshots failed and all four historical fixes passed. The CLI wiring check covers the static call sites and both parsers. Operational setup and health services are outside this replay. [Fixtures](../scripts/experiments/delivery-context/tasks.mjs) · [Grading](../scripts/experiments/delivery-context/grading.mjs) · [Behavioral checks](../scripts/experiments/delivery-context/checks.mjs)

## Accounting and the qualification calls

OpenAI lists Astra for demanding end-to-end coding and Sol for everyday coding. The bundled App Server advertised both model IDs at reasoning effort `high`. The older standalone 0.153.0 catalog omitted both. Each charged thread had its model, provider, effort and service tier checked. Prices in USD per million uncached input, cached input and output tokens were 8 / 0.40 / 40 for Astra and 2 / 0.10 / 10 for Sol. Their published Standard credit equivalents were 200 / 10 / 1,000 and 50 / 2.5 / 250, respectively. Output includes reasoning. The cost estimate uses the signed-in Codex token record at list prices. Account invoices and differences in subscription entitlements are outside the measurement. [Codex model guide](https://learn.chatgpt.com/docs/models#recommended-models) · [Codex Standard rates](https://learn.chatgpt.com/docs/pricing#token-rates) · [OpenAI API pricing](https://developers.openai.com/api/docs/pricing)

The first qualification run used Astra A and Sol B on the port fix. Both artifacts passed. Each archive contained a second native turn, which triggered the original stop rule before a complete A/B pair had run. A read-only archive inspection found that the host had paused the Goal and interrupted that continuation after 11 ms and 15 ms, respectively. It had zero response records, tool calls and user inputs. The 6 Astra and 5 Sol response records belonged to the primary turn. Their sum matched final thread usage and the independently recorded Goal charge after removing cached reads. Qualification cost $0.2383792 for Astra and $0.0673333 for Sol. The matched series started with new attempts after this inspection.

The revised protocol retained the original strict single-native-turn endpoint. It also specified a product endpoint that can admit one empty interrupted continuation after a completed build. Admission requires an archived terminal primary turn, the correct model and effort, unchanged protected inputs, full product verification, and exact agreement between individual response records, the thread counters and effective Goal usage. Any successor with a model response, user input, tool action or uncertain accounting blocks admission. At the tested revision, native recovery rejected a thread with multiple turns. The archive inspection reads only the attempt identified by its host receipt. [Read-only archive validation](../scripts/experiments/delivery-context/audit.mjs)

Before the recovery fix, calling the native executor against each qualification archive reproduced `executor_recovery_mismatch`. The two probes issued only `initialize` and `thread/read`.

Cost per successful build is all measured build spend in an arm divided by its independently verified successes. Qualification is shown separately. Scores concern one-attempt public implementation slices. Full child projects, downstream deployment, reviewer time and held-out task families require different measurements. [Evaluation workflow](../07_workflows/2026-12-17-delivery-prompt-ablation.md)

## Recovery replay on the closed study, 2026-12-17

The fixed native executor recovered all 45 completed builds with an empty interrupted Goal continuation. The other nine attempts ended during their primary turn. Each replay started with a simulated lost dispatch acknowledgement and a reserved factory budget. It then recovered the original measured receipt, replayed the stale dispatch receipt after the factory had accounted for it, and recovered the result again. Every recovery returned the original primary turn ID. The delivery ledger had one measured entry per build, the factory charged the same amount, and all 45 reservations cleared. [Read-only replay](../scripts/experiments/delivery-context/recover-archives.mjs)

| Model | Recovered archives | Product checks passed | Original Goal tokens | Delivery tokens after all replays | Factory tokens after all replays |
| --- | ---: | ---: | ---: | ---: | ---: |
| GPT-6.3 Astra | 26 | 81/81 | 513,851 | 513,851 | 513,851 |
| GPT-6.2 Sol | 19 | 57/57 | 398,597 | 398,597 | 398,597 |

Run `node scripts/experiments/delivery-context/recover-archives.mjs` on the instance that holds the closed study. Codex App Server 0.166.0-alpha.5.1 and 0.153.0 each served 45 initializations and 180 bound thread reads. The replay restricted RPCs to those two methods. Both readers used the original archives recorded by 0.166.0-alpha.5.1. Independent host checks passed on all 45 existing products. Both runs also checked each original receipt and the file hashes of each candidate worktree before and after recovery. [Native evidence checks](../scripts/agents-mother/codex-goal-continuation.mjs)

## Reproduction

The offline adapter qualification applies B to the existing native executor fixtures, including lost responses, Goal activation, waived Goals, unknown usage and cleanup. Use a Git checkout with the historical revisions listed in the [task definitions](../scripts/experiments/delivery-context/tasks.mjs). If the archive-control revision is missing, fetch it once with `git fetch origin 12efa8fc8b5f4632aee836ec72f935b6f6cb0078` before running the offline check.

The historical control check requires macOS and Node 24. A new metered run needs the supported signed-in App Server. The runner persists its protocol and hashes before admitting any model work and declines to reuse an existing study ID. The private study keeps the original build receipts. The public results contain task-level measurements. [Runner](../scripts/experiments/delivery-context/run.mjs) · [Offline qualification](../scripts/experiments/delivery-context/qualify-adapter.mjs)

```sh
node scripts/experiments/delivery-context/qualify-adapter.mjs
node scripts/experiments/delivery-context/run.mjs qualify delivery-context-offline
```

The analysis rechecks the developer and user message contents in each bound archive, validates the response-level accounting and calculates cost per success. It also checks the exported TypeScript budget contract against a compiled consumer as a supplementary quality measure. The historical implementation passes that type check and removing the public type export makes it fail. The paired intervals enumerate task-level resamples, keeping all matched repetitions of each selected task together. [Archive exposure check](../scripts/experiments/delivery-context/exposure.mjs) · [Type check](../scripts/experiments/delivery-context/budget-type-check.mjs) · [Analysis](../scripts/experiments/delivery-context/analyze.mjs)

The existing executor, protected-input and factory-budget suites passed 47 tests. Running the experimental transformation against the executor fixtures passed 21 tests. The repository self-test reached its 900-second serial unit-suite timeout. All its other named gates passed. The 17 test files from the interrupted file through the end passed separately, 134 tests in total. The complete self-test therefore retains its timeout result.

The subsequent self-test fix schedules up to three isolated files concurrently and checks that every nested test file is included exactly once. The historical pilot above records its original result. [Quality gate](../scripts/quality-gate.mjs) · [Test inventory check](../tests/quality-gate.test.mjs)
