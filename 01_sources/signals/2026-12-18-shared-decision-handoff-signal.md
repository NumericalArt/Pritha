---
id: 2026-12-18-shared-decision-handoff-signal
type: signal
status: refined
created: 2026-12-18
updated: 2026-12-18
topics: [shared-memory, decision-history, agent-handoff, retrieval-evaluation]
tools: [Pritha, Markdown, SQLite FTS5]
sources: [source-25255f80-64d2-4524-a5ac-15b743484aac]
related:
  intakes: [00_inbox/links/2026-12-18-shared-decision-handoff-intake.md]
  assessments: [03_reviews/2026-12-18-shared-decision-handoff-assessment.md]
generated_from: [00_inbox/links/2026-12-18-shared-decision-handoff-intake.md]
signal_quality: high
extraction_mode: codex-assisted
refinement_status: codex-refined
harness: 07_workflows/prompts/signal-extraction-harness.md
source_class: video
anonymous_source_id: source-25255f80-64d2-4524-a5ac-15b743484aac
processed_at: 2026-12-18
retention_status: source-purged
usefulness: high
evidence_quality: medium
supersedes: []
superseded_by: []
memory_domain: source-material
memory_domains: [source-material, agent-building-knowledge]
subject: {kind: signal, id: shared-decision-handoff}
privacy: public
retention: source-purged
review_status: reviewed
confidence: medium
---

# What the next agent needs from a shared decision

## Core signal

Give a new reader a description of the work without the project name or the writer's chat. Can the reader find the current decision, explain why it changed and point to evidence it may read?

## Technical details

Record a confirmed change when it affects the next person's work. Keep the decision, reason, author, time, previous revision and an authorized evidence reference together. An ordinary lookup can end with an answer. Editing a working document, publishing its revision and retrieving it as a different reader are independently observable.

## Agent design implications

A short entry in the agent's instructions can route it to the relevant shared record. Project facts have an owner and a revision. Personal notes stay with their owner. In Pritha, the family dictionary accepts a shareable evidence ID. Access to the underlying document depends on the reader's existing permissions.

## Candidate rules

Check which revision a fresh reader finds after a change. Then change only the supporting document and ask again. An answer claiming current verification must cite evidence that still supports it.

## Noise removed

Hardware choice, presentation and product endorsements add little to this test.

## Verification required

A single keyword miss establishes how the direct search behaved for one phrasing. A fresh agent could try other words. Test both a unique description and one that fits two records.

## Codex refinement notes

The assessment compares the recorded demonstration with a local two-agent regression suite and a separate example using a synthetic library policy.

## Source links

The [assessment](../../03_reviews/2026-12-18-shared-decision-handoff-assessment.md) gives the results, evidence limits and proposed trial.
