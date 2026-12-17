---
id: 2026-12-17-delivery-context-ablation-signal
type: signal
status: refined
created: 2026-12-17
updated: 2026-12-17
topics: [agent-harness, working-context, resource-accounting, harness-evaluation]
tools: [Pritha, Codex, Freehand]
sources: [source-16f805c9-3525-4139-bbe9-c803d4eabcbf]
related:
  intakes: [00_inbox/links/2026-12-17-delivery-context-ablation-intake.md]
  assessments: [03_reviews/2026-12-17-delivery-context-ablation-assessment.md]
generated_from: [00_inbox/links/2026-12-17-delivery-context-ablation-intake.md]
signal_quality: high
extraction_mode: codex-assisted
refinement_status: codex-refined
harness: 07_workflows/prompts/signal-extraction-harness.md
source_class: mixed
anonymous_source_id: source-16f805c9-3525-4139-bbe9-c803d4eabcbf
processed_at: 2026-12-17
retention_status: source-purged
usefulness: high
evidence_quality: medium
supersedes: []
superseded_by: []
memory_domain: source-material
memory_domains: [source-material, agent-building-knowledge]
subject: {kind: signal, id: delivery-context-ablation}
privacy: public
retention: source-purged
review_status: reviewed
confidence: medium
---

# Give each delivery instruction a reason to be present

## Core signal

Inspect what the model receives at each entry point. A repeated instruction may be redundant on one path and essential on another. Model version, task and launch sequence determine which copy is useful.

## Technical details

The native Codex Goal can start work before the explicit turn request. Pritha supplies the full task before activation. The later request repeats the outcome and demo, which makes the second copy a candidate for a controlled comparison.

## Agent design implications

A model can choose how to solve a task and summarize intermediate observations. The host owns the approved outcome, permissions, usage receipts, recovery state and independent verifier. Resource feedback is useful only when its scope and measurement are clear.

## Candidate rules

Change one field in one executor path. Compare the same model on the same fixtures, then repeat independently on a second supported model. Inspect verified outcomes and spending across all attempts.

## Noise removed

The retained ranking applies to the tested model versions, tasks and resource limits.

## Verification required

Check automatic Goal activation, explicit start, retry, and recovery after a lost response. Billing and task quality require measured model runs.

## Codex refinement notes

The review distinguishes benchmark scores, the published runtime's behavior and a local measurement of request text.

## Source links

The [assessment](../../03_reviews/2026-12-17-delivery-context-ablation-assessment.md) gives the primary evidence and the [pilot](../../07_workflows/2026-12-17-delivery-prompt-ablation.md) specifies the local comparison.
