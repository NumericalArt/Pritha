---
id: 2026-12-22-apple-silicon-local-model-selection-intake
type: intake
status: processed
created: 2026-12-22
updated: 2026-12-22
topics: [local-inference, apple-silicon, model-selection, inference-benchmarks]
tools: [Pritha, llama.cpp, oMLX, uzu]
source_type: mixed
source_class: mixed
ingested_at: 2026-12-22
processed_at: 2026-12-22
retention_status: source-purged
usefulness: high
evidence_quality: medium
anonymous_source_id: source-7817aa2b-4b52-4e94-ba66-2115e8e5f7a9
sources: [source-7817aa2b-4b52-4e94-ba66-2115e8e5f7a9]
related:
  signals: [01_sources/signals/2026-12-22-apple-silicon-local-model-selection-signal.md]
  assessments: [03_reviews/2026-12-22-apple-silicon-local-model-selection-assessment.md]
supersedes: []
superseded_by: []
memory_domain: source-material
subject: {kind: intake, id: apple-silicon-local-model-selection}
privacy: public
retention: source-purged
review_status: processed
confidence: medium
---

# Choosing a local coding model for a 64 GiB Apple Silicon machine

A comparison of long-context inference and speculative decoding raised two questions. Which model and engine fit this hardware, and how much of a slow agent turn comes from processing the input? The [assessment](../../03_reviews/2026-12-22-apple-silicon-local-model-selection-assessment.md) compares release requirements, measurements on matched hardware and the existing evaluation of Pritha's local model.
