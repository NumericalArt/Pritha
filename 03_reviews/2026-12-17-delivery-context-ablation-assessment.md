---
id: 2026-12-17-delivery-context-ablation-assessment
type: assessment
status: reviewed
created: 2026-12-17
updated: 2026-12-17
topics: [agent-harness, harness-evaluation, working-context, resource-accounting, outcome-delivery]
tools: [Pritha, Codex App Server, Freehand, Claude Code, Gemini CLI]
agent_platforms: [Pritha, Codex, Claude Code, Gemini CLI, DeepSeek Harness]
model_context: [GPT-6-astra, Claude Opus 5.5, Gemini 4 Carbon, GPT-6 Sol, Claude Sonnet 5.5, DeepSeek V4.1 Flash]
runtime_environment: [isolated benchmark runners, native Codex delivery executor]
config_surfaces: [build prompt, Goal activation, factory budget, working context, protected Trials]
portability: adapter-needed
sources:
  - 01_sources/signals/2026-12-17-delivery-context-ablation-signal.md
  - https://arxiv.org/html/2612.02442v2
  - https://github.com/microsoft/FreeHand/blob/f0e2395f46d07c3b55b51c285fd200db9df9979c/src/freehand/runtime/agent.py
  - https://github.com/microsoft/FreeHand/blob/f0e2395f46d07c3b55b51c285fd200db9df9979c/SECURITY.md
  - https://claude.dev/blog/unhobbling-agent-harnesses/
related:
  intakes: [00_inbox/links/2026-12-17-delivery-context-ablation-intake.md]
  assessments: [03_reviews/2026-12-12-model-specific-harness-ablation-assessment.md, 03_reviews/2026-12-17-native-delivery-prompt-ab.md]
  standards: [04_standards/agent-harness-evaluation.md, 04_standards/agent-trajectory-control-and-evidence.md]
  decisions: [05_decisions/2026-09-05-delivery-goal-lifecycle-and-accounting.md, 05_decisions/2026-08-16-outcome-driven-agent-delivery.md]
  workflows: [07_workflows/2026-12-17-delivery-prompt-ablation.md, 07_workflows/delivery-usage-accounting.md]
supersedes: []
superseded_by: []
freshness_status: current
source_published: 2026-12-01
source_updated: 2026-12-16
source_version: "arXiv 2612.02442v2 (December 9), FreeHand f0e2395f46d07c3b55b51c285fd200db9df9979c (December 16), Pritha a9f1dec853b1"
retrieved: 2026-12-17
verified: 2026-12-17
valid_for: the specified model and harness versions and the inspected Pritha delivery path
temporal_status: version-bound
recommendation: experiment
pritha_fit: experiment
memory_domain: agent-building-knowledge
memory_domains: [agent-building-knowledge, pritha-self]
subject: {kind: review, id: delivery-context-ablation}
privacy: public
retention: durable
review_status: reviewed
confidence: medium
---

# What Pritha can borrow from Freehand

**Test the second copy of the build instructions first.** Pritha already lets the model choose an implementation and grades the result with host-owned Trials. In the native Codex executor, the approved task reaches the thread before Goal activation and again in the explicit turn. The first copy has a timing requirement. The repeated lists of Trials and demo steps in the second copy give Pritha a narrowly testable change. [Outcome-driven delivery decision](../05_decisions/2026-08-16-outcome-driven-agent-delivery.md) · [Local measurement and pilot](../07_workflows/2026-12-17-delivery-prompt-ablation.md)

## What the benchmark measured

| Claim | Finding and scope |
| --- | --- |
| Higher scores and lower cost | The authors report positive score differences in all 11 model–benchmark settings. The equal-weight mean gain was 5.1 percentage points (95% interval 3.3–7.0). Aggregate mean cost per task at list prices fell 45.4% (36.1–52.0%). Some individual score intervals include zero. [Preprint v2, Table 2 and Appendix G](https://arxiv.org/html/2612.02442v2) |
| Dependence on the model | Astra and Opus ran on five benchmarks each. Carbon ran on Terminal-Bench 4 only. On that same benchmark the first-party harness led Freehand by 5.7 points for Sol, 6.7 for Sonnet and 5.1 for DeepSeek Flash. This is limited evidence for choosing a profile on a new workload. [Authors' results](https://microsoft.github.io/FreeHand/) · [Lower-tier experiment, Table 8](https://arxiv.org/html/2612.02442v2) |
| Which part helped | On Astra's Agents' Last Exam, restoring the Codex prompt **and** tools raised mean cost from $2.06 to $3.44 and the score fell from 67.5 to 63.7. Replacing editable context and its status feedback with automatic compaction cost $2.43 and scored 67.7. These comparisons change several things together. The effect of showing a meter alone is still open. [Controlled ablations, Appendix E](https://arxiv.org/html/2612.02442v2) |

An independent Opus 5.5 experiment gives a reason to look for unnecessary work. Adding a repeat order lookup on 44 synthetic support tickets raised mean cost about 23% at comparable accuracy. That experiment tests repeated tool use. The effect of sending repeated text through Pritha's transport needs its own measurement. [Anthropic engineering experiment, December 8](https://claude.dev/blog/unhobbling-agent-harnesses/)

## Which mechanisms fit Pritha?

The paper's model-facing interface was about 200 words and one Bash tool. The model chose command timeouts inside an externally limited task. The published Harbor adapter also illustrates the distinction between feedback and billing. It uses flat rates for the displayed meter, while the paper accounts for each model at its published rates. In Pritha, cost comparisons should come from measured receipts and a recorded price basis. [Benchmark setup and accounting](https://arxiv.org/html/2612.02442v2) · [Published benchmark adapter](https://github.com/microsoft/FreeHand/blob/f0e2395f46d07c3b55b51c285fd200db9df9979c/src/freehand/integrations/harbor.py#L83-L89)

| Freehand mechanism | Application to Pritha | Trade-off and priority |
| --- | --- | --- |
| A short runtime description and a shell | Let the executor choose its implementation strategy inside its existing worktree. Test duplicated task context while holding tool access fixed. | **Test first.** Low engineering cost. Freehand's published CLI runs with the operator's permissions, while the benchmarks ran in containers or VMs. Adopting that CLI would change the trust boundary. [Published security model](https://github.com/microsoft/FreeHand/blob/f0e2395f46d07c3b55b51c285fd200db9df9979c/SECURITY.md) · [Experimental setup](https://arxiv.org/html/2612.02442v2) |
| Resource feedback | At a build boundary, test one read-only line with the effective token allowance and applicable time window. The factory already tracks observed and reserved tokens, uncertain attempts and active time. The delivery loop also checks a wall-clock deadline. Label the scope and keep unknown usage explicit. | **Test separately.** Freehand shows context size, cumulative usage, cost when known and elapsed time. A remaining allowance would be a Pritha adaptation. A Goal or provider can expose some information already. A second counter adds noise and can disagree with the host. [Freehand meter](https://github.com/microsoft/FreeHand/blob/f0e2395f46d07c3b55b51c285fd200db9df9979c/src/freehand/runtime/agent.py#L1703-L1712) · [Factory budget](../scripts/agents-mother/factory-budget.mjs) · [Delivery loop](../scripts/agents-mother/delivery-loop.mjs) |
| Model-managed working context | For a long repair only, compare a disposable attempt summary of observations, unresolved checks and artifact references with the usual context. Resume from the host ledger and bound attempt identity. Durable knowledge follows the reviewed Markdown intake. | **Defer until traces show context pressure.** Editing a prefix can invalidate cache hits. On short tasks an extra summary can cost a turn. Native transcript mutation would also couple the design to provider message formats. The published implementation retains a last-good copy and can compact at overflow. [Context implementation](https://github.com/microsoft/FreeHand/blob/f0e2395f46d07c3b55b51c285fd200db9df9979c/src/freehand/runtime/agent.py#L1016-L1057) · [Compaction change](https://github.com/microsoft/FreeHand/blob/f0e2395f46d07c3b55b51c285fd200db9df9979c/CHANGELOG.md) · [Pritha execution ledger](../04_standards/agent-trajectory-control-and-evidence.md) |

## Adoption judgment

The subsequent native-executor pilot measures this particular prompt change on Astra and Sol. Use its per-model results for local deployment decisions. The ratings below describe the evidence available before that pilot. [Measured Pritha builds](2026-12-17-native-delivery-prompt-ab.md)

**Experiment** with one native executor path. The current delivery is the control. A model may choose tools and working notes within its contract. The host enforces permissions, budgets, protected verifier inputs, recovery and acceptance authority. The public FreeHand repository is a technical reference. Its root license is MIT and the inspected revision postdates the paper. [Repository license](https://github.com/microsoft/FreeHand/blob/f0e2395f46d07c3b55b51c285fd200db9df9979c/LICENSE) · [Harness evaluation standard](../04_standards/agent-harness-evaluation.md)

This **refines** the December 12 review with a specific duplication, an activation-order constraint and an offline measurement. It **confirms** the existing model-specific evaluation method. The evidence supports a high score for relevance (5/5), version coverage (5/5) and feasibility of a local pilot (5/5). Novelty is limited (2/5). Evidence for the external comparison is stronger (4/5) than evidence for savings on Pritha (1/5). Maintenance cost is low for the prompt experiment and substantially higher for a second runtime or writable conversation history. Revisit after a change to the model, native Goal behavior, billing or protected delivery checks. [Earlier assessment](2026-12-12-model-specific-harness-ablation-assessment.md) · [Pilot and promotion criteria](../07_workflows/2026-12-17-delivery-prompt-ablation.md)
