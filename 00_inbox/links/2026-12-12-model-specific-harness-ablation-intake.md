---
id: 2026-12-12-model-specific-harness-ablation-intake
type: intake
status: processed
created: 2026-12-12
updated: 2026-12-12
topics: [agent-harness, instruction-design, model-evaluation, verification]
tools: [Pritha, Claude Code, Codex, Gemini]
source_type: video
source_class: video
ingested_at: 2026-12-12
processed_at: 2026-12-12
retention_status: source-purged
usefulness: high
evidence_quality: medium
anonymous_source_id: source-b8384492-efdc-4b1b-ab85-b0508bcf45f3
sources: [source-b8384492-efdc-4b1b-ab85-b0508bcf45f3]
related:
  signals: [01_sources/signals/2026-12-12-model-specific-harness-ablation-signal.md]
  assessments: [03_reviews/2026-12-12-model-specific-harness-ablation-assessment.md]
supersedes: []
superseded_by: []
memory_domain: source-material
subject:
  kind: intake
  id: model-specific-harness-ablation
privacy: public
retention: source-purged
review_status: processed
confidence: medium
---

# Which instructions still help after a model upgrade?

A rule can fix a real failure in one model and make the next model repeat work it already performs. This intake examines how to tell the difference, which kinds of checks belong in code, and how to evaluate a change when several model families share one harness.

The [source review](../../03_reviews/2026-12-12-model-specific-harness-ablation-assessment.md) distinguishes measurements, engineering guidance and an unattributed written reference. The [signal](../../01_sources/signals/2026-12-12-model-specific-harness-ablation-signal.md) condenses the findings for future agent design.
