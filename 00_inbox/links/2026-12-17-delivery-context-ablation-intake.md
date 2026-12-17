---
id: 2026-12-17-delivery-context-ablation-intake
type: intake
status: processed
created: 2026-12-17
updated: 2026-12-17
topics: [agent-harness, working-context, resource-accounting, harness-evaluation]
tools: [Pritha, Codex]
source_type: mixed
source_class: mixed
ingested_at: 2026-12-17
processed_at: 2026-12-17
retention_status: source-purged
usefulness: high
evidence_quality: medium
anonymous_source_id: source-16f805c9-3525-4139-bbe9-c803d4eabcbf
sources: [source-16f805c9-3525-4139-bbe9-c803d4eabcbf]
related:
  signals: [01_sources/signals/2026-12-17-delivery-context-ablation-signal.md]
  assessments: [03_reviews/2026-12-17-delivery-context-ablation-assessment.md]
supersedes: []
superseded_by: []
memory_domain: source-material
subject: {kind: intake, id: delivery-context-ablation}
privacy: public
retention: source-purged
review_status: processed
confidence: medium
---

# How much context does a build executor need twice?

A comparison of terminal agents raises three design questions for Pritha. Which delivery instructions reach a model more than once? Which resource measurements can the host show reliably? What working context can a model discard while another process still verifies the outcome?

The [assessment](../../03_reviews/2026-12-17-delivery-context-ablation-assessment.md) checks the reported results against the paper, the published implementation and Pritha's native build path.
