---
id: 2026-12-12-model-specific-harness-ablation-assessment
type: assessment
status: reviewed
created: 2026-12-12
updated: 2026-12-12
topics: [agent-harness, instruction-design, model-evaluation, tool-selection, verification, progressive-disclosure]
tools: [Pritha, Claude Code, Codex, Gemini, Freehand]
agent_platforms: [Claude Code, Codex, Gemini CLI, Pritha]
model_context: [Claude Opus, GPT-6 Astra, Gemini 4, lower-tier models]
runtime_environment: [isolated task fixtures, coding-agent harnesses]
config_surfaces: [AGENTS.md, CLAUDE.md, skills, tool interfaces, outcome verifiers]
portability: portable
sources:
  - 01_sources/signals/2026-12-12-model-specific-harness-ablation-signal.md
  - http://www.incompleteideas.net/IncIdeas/BitterLesson.html
  - https://www.ycombinator.com/library/UN-boris-cherny-we-cut-80-of-claude-code-s-prompt
  - https://developers.openai.com/blog/rethinking-skills-and-prompts-for-gpt-6-astra
  - https://claude.dev/blog/unhobbling-agent-harnesses/
  - https://ai.engineer/talks/AnUH-wLTizU-i-deleted-90-my-harness-it-got
  - https://ai.engineer/talks/O_zcc6Xl12g-all-code-is-slop-except-mine
  - https://arxiv.org/html/2612.02442v1
  - https://arxiv.org/html/2612.02442v2
related:
  intakes: [00_inbox/links/2026-12-12-model-specific-harness-ablation-intake.md]
  signals: [01_sources/signals/2026-12-12-model-specific-harness-ablation-signal.md]
  standards: [04_standards/agent-harness-evaluation.md, 04_standards/agent-feedback-sensors-and-evaluation-loops.md, 04_standards/agent-minimal-core-extension-surface.md, 04_standards/pritha-good-state-alignment.md]
supersedes: []
superseded_by: []
freshness_status: current
source_published: 2019-03-13
source_updated: 2026-12-09
source_version: "2019 essay, 2026 engineering guidance and conference materials, Freehand arXiv 2612.02442 v1 and v2"
retrieved: 2026-12-12
verified: 2026-12-12
valid_for: the cited model versions, tasks and harness configurations
temporal_status: version-bound
recommendation: experiment
pritha_fit: experiment
memory_domain: agent-building-knowledge
memory_domains: [agent-building-knowledge]
subject:
  kind: review
  id: model-specific-harness-ablation
privacy: public
retention: durable
review_status: reviewed
confidence: medium
---

# When to retire an instruction in a multi-model harness

**Decision for Pritha.** Keep a common set of project facts, permission boundaries and verifiable outcomes. When a model changes, test whether an old instruction still improves the work. The best-supported use in Pritha is a paired evaluation of one workaround at a time. The studies give no local performance estimate or target prompt length.

## What the primary sources establish

| Primary material | Finding | Limit of the evidence |
| --- | --- | --- |
| [The Bitter Lesson](http://www.incompleteideas.net/IncIdeas/BitterLesson.html), March 2019 | Historical examples from chess, Go, speech and vision explain how search and learning can make better use of growing compute than expert-designed shortcuts. | A historical argument. It supplies a hypothesis about agent harnesses and contains no measurements of instruction files. |
| [YC Startup School interview on the Claude Code system prompt](https://www.ycombinator.com/library/UN-boris-cherny-we-cut-80-of-claude-code-s-prompt), July 2026 | The Claude Code team describes cutting roughly 80% of its system prompt around Opus 5 and comparing behavior with prompts removed. Old workarounds were reviewed as model behavior changed. | A product-team account about its own system prompt. Removing several prompts at once cannot establish the value of one rule or a target reduction for a repository. |
| [Rethinking skills and prompts for GPT-6 Astra](https://developers.openai.com/blog/rethinking-skills-and-prompts-for-gpt-6-astra), September 11 | A skill description should identify the operation that invokes it. A small routing document can point to detailed instructions on demand. State what constitutes completion and when a safe local test may proceed. | Guidance for a named model. A shared skill can also serve models that benefit from more detail. |
| [Unhobbling agent harnesses](https://claude.dev/blog/unhobbling-agent-harnesses/), December 8 | On 44 synthetic support tickets, requiring Opus 5.5 to repeat an order lookup raised mean cost by about 23%. A reviewer on every tool call raised it about 89% without better accuracy. Forced fact-finding delegation cost about 55% more than making delegation available. | Artificial tasks and deliberately added instructions. The separate 23% average saving from the audit used eight planted patterns. Neither figure estimates savings on Pritha. |
| [I deleted 90% of my harness](https://ai.engineer/talks/AnUH-wLTizU-i-deleted-90-my-harness-it-got), November talk, recording published December 7 | With Gemini 4 Argon on roughly 350 tasks, four harnesses scored 69.4–74.9%. Shell plus a media viewer scored 72.7% at $2.33 per task. Shell alone scored 74.9% at $5.33 and used 39% more tokens than shell plus media. A seven-file-tool configuration also scored 72.7%, at $3.01. | One run per task per harness. A small score gap needs replication. Tool count alone does not predict tool cost or useful modalities. [Original results slide](https://assets.ai.engineer/sites/aiecode2025/sha256/d48bdea8dfda599b36a26ee6adfcfbf7e3f94542c137ece9bc5af1f6fd954b99.webp) |
| [Freehand paper v1](https://arxiv.org/html/2612.02442v1), December 1, and [v2](https://arxiv.org/html/2612.02442v2), December 9 | Across 11 model–benchmark settings, the reported mean gain over first-party harnesses was 5.1 percentage points. The headline cost reduction changed from 49% in v1 to 45% in v2. On Terminal-Bench 4 the three lower-tier models scored 5.1–6.7 points higher with their first-party harnesses. | Two models ran on five benchmarks each, the third on one. Lower-tier results concern one benchmark. The harness changes instructions, tool access and working-context management. Its experiments used isolated environments, host permissions and total budgets. See v2 Table 2 and Figure 5. |
| [All Code Is Slop (Except Mine)](https://ai.engineer/talks/O_zcc6Xl12g-all-code-is-slop-except-mine), November 2026 | Make common mistakes hard to express through APIs or types. Use lint diagnostics, focused tests and observable runtime checks where a property is testable. Remove obsolete examples that future agents might copy. | A team's engineering practice. Human judgment remains necessary for ambiguous requirements. Formal proofs cover the properties actually modeled. |

The seven identifiable references comprise four written works and three talks with published transcripts or slides. The full spoken transcript was cross-checked against a timestamped edition. The original player did not supply a continuous video stream in this environment. A separate unnamed essay was attributed to the last speaker. The talk and related written comments support the technical point, but the description and speech do not identify that essay uniquely. Names such as `architecture.md` and `database.md` illustrate document routing. [AGENTS.md format](https://agents.md/) · [Claude Code project instruction files](https://code.claude.com/docs/en/memory)

## What changes an engineering decision

- **Choose verification that can find an actual failure.** A generic reread, an independent grader and a test of the running application measure different things. In an application-building experiment, intermediate evaluations used for Opus 4.5 gave way to a final evaluation with Opus 4.6. A separate engineering account identifies end-to-end, property and differential tests as useful evidence. Keep the final verifier independent and feed specific failures back with a bounded retry. [Application-building experiment](https://www.anthropic.com/research/harness-design-long-running-apps) · [Verification practices](https://claude.dev/blog/how-the-claude-code-team-thinks-about-verification/)
- **Separate stable constraints from model workarounds.** State the goal, its rationale, the allowed actions and observable completion. Keep required sequencing when it prevents a real failure. Review duplicate or contradictory preferences, scripted reasoning, overlapping tool descriptions, habitual reviews and compulsory subagent roles after a model change. Provide the actual time and token allowance so that the model can plan while the host enforces the ceiling. [Anthropic guidance](https://claude.dev/blog/unhobbling-agent-harnesses/)
- **Choose a tool by the work it saves.** Batchable operations can save round trips, while a viewer can save the cost of reconstructing visual information. Compare output correctness, tool calls, input tokens, cache behavior and cost per verified success. A claim that routing work across multiple models always saves money also needs a local comparison including handoff costs. [Conference comparison](https://ai.engineer/talks/AnUH-wLTizU-i-deleted-90-my-harness-it-got) · [Freehand revisions](https://arxiv.org/abs/2612.02442)

## A bounded comparison for Pritha

1. Select one model-specific instruction and record the failure it was meant to prevent. Freeze a baseline, two supported model versions, permissions, reasoning effort, budget, fixture revision and grading rubric.
2. Compare the baseline with a copy that removes only that instruction. Use fresh sessions on the same fixtures, randomize order and blind the grader to the variant. Include a routine change, a multi-file change, a task requiring a project-specific document and a case that must wait for approval.
3. Measure verified outcomes first. Also record premature stops, boundary violations, unnecessary reads, model and tool calls, cost per successful task and elapsed time. Predeclare the acceptable quality margin. Repeat enough runs to distinguish a useful difference from noise.
4. Consider the shorter variant for a tested model only when quality stays within the agreed margin, protected cases pass and the gain repeats. Keep a workaround for a model that still benefits. Any change to operating policy follows a separate review.

This refines Pritha's existing guidance on fair harness evaluation and on converting repeatable failures into deterministic checks. The new evidence adds a measured reversal between model tiers and a concrete comparison of tool cost at equal score. The current instruction index already routes work by surface. Project permissions, privacy, rollback, protected Trials and human approvals belong to the common host contract. [Instruction index](../AGENTS.md) · [Harness evaluation](../04_standards/agent-harness-evaluation.md) · [Feedback sensors](../04_standards/agent-feedback-sensors-and-evaluation-loops.md) · [Minimal core](../04_standards/agent-minimal-core-extension-surface.md) · [Good State alignment](../04_standards/pritha-good-state-alignment.md)
