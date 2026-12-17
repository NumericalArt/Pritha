---
id: 2026-12-12-model-specific-harness-ablation-signal
type: signal
status: refined
created: 2026-12-12
updated: 2026-12-12
topics: [agent-harness, instruction-design, tool-selection, model-evaluation, verification]
tools: [Pritha, Claude Code, Codex, Gemini, Freehand]
sources: [source-b8384492-efdc-4b1b-ab85-b0508bcf45f3]
related:
  intakes: [00_inbox/links/2026-12-12-model-specific-harness-ablation-intake.md]
  assessments: [03_reviews/2026-12-12-model-specific-harness-ablation-assessment.md]
  standards: [04_standards/agent-harness-evaluation.md, 04_standards/agent-feedback-sensors-and-evaluation-loops.md]
generated_from: [00_inbox/links/2026-12-12-model-specific-harness-ablation-intake.md]
signal_quality: high
extraction_mode: codex-assisted
refinement_status: codex-refined
harness: 07_workflows/prompts/signal-extraction-harness.md
source_class: video
anonymous_source_id: source-b8384492-efdc-4b1b-ab85-b0508bcf45f3
processed_at: 2026-12-12
retention_status: source-purged
usefulness: high
evidence_quality: medium
supersedes: []
superseded_by: []
memory_domain: source-material
memory_domains: [source-material, agent-building-knowledge]
subject:
  kind: signal
  id: model-specific-harness-ablation
privacy: public
retention: source-purged
review_status: reviewed
confidence: high
---

# Testing the value of an agent instruction

## Core signal

After a model change, remove one suspected workaround in an isolated comparison. Grade the resulting work and count what it cost to produce. A model can earn the same score while quietly paying for duplicate reads, reviews or tool calls. The same change can reduce the score of a different model.

## Technical details

| What the rule does | What to test |
| --- | --- |
| Reminds the agent to check everything | Specify the observable completion condition. Compare outcomes with a final independent check and with the additional reminder. |
| Makes every task load several documents | Give each document a narrow trigger. Check that the right document is still found on an applicable task and skipped on an unrelated one. |
| Prescribes a tool, a subagent or a fixed sequence | Make the choice optional inside the same permission boundary. Compare tool calls, duplicated work and cost per verified success. Keep required ordering where a later action depends on an earlier result. |
| Repeats a rule about the codebase | Encode a mechanically decidable constraint in a type, schema, lint rule or test. Give a failing example and a repair message. Remove stale examples that encourage agents to repeat the mistake. |

## Agent design implications

Separate product facts, authority and acceptance criteria from model-specific guidance. Make a real deadline or spending limit visible to the agent and enforce it in the host. A model may edit its temporary working context within policy. Durable memory, evidence of approvals and protected graders have separate owners.

## Candidate rules

Prefer a release or observed regression as the trigger for re-evaluation. Keep a reversible baseline, compare one change per run, and include both a capable and a lower-tier model when both are supported. Add a model-specific exception only after repeating a measured difference.

## Noise removed

Advertising, predictions about the future of prompting, a fixed three-month deletion schedule and universal savings targets have no bearing on the local decision.

## Verification required

The effect on Pritha's own tasks remains unmeasured. Include a task that must stop at an approval boundary and a task where the correct answer requires a project-specific fact.

## Codex refinement notes

The review reconciles two revisions of the same preprint, checks the original conference comparison table and distinguishes the cost of redundant review from the value of an independent verifier.

## Source links

The [evidence and proposed comparison](../../03_reviews/2026-12-12-model-specific-harness-ablation-assessment.md) link the independent primary materials and the relevant Pritha standards.
