---
id: 2026-12-18-shared-decision-handoffs
type: decision
status: accepted
created: 2026-12-18
updated: 2026-12-18
topics: [shared-memory, decision-history, agent-handoff, retrieval, evidence-verification]
tools: [Pritha, Markdown, SQLite FTS5]
sources:
  - 03_reviews/2026-12-18-shared-decision-handoff-assessment.md
  - tests/family-memory.test.mjs
related:
  reviews: [03_reviews/2026-12-18-shared-decision-handoff-assessment.md]
  standards: [04_standards/memory-structure.md]
  workflows: [07_workflows/agents-mother.md, 07_workflows/agent-failure-to-trial.md]
supersedes: []
superseded_by: []
freshness_status: current
source_published: 2026-12-18
source_updated: 2026-12-18
source_version: Local handoff assessment and family-memory-event-v1 extension dated 2026-12-18
retrieved: 2026-12-18
verified: 2026-12-18
valid_for: Pritha-wide authored decisions and children whose Contract includes a family dictionary
temporal_status: current
memory_domain: governance
memory_domains: [governance, agent-building-knowledge, pritha-self]
subject: {kind: decision, id: shared-decision-handoffs}
privacy: public
retention: durable
review_status: accepted
confidence: high
---

# Passing a confirmed decision to another agent

The operator approved this practice on 2026-12-18. When a confirmed decision changes a later agent's next step, record what changed, why, who made or published the decision, when and what it replaces. Link to evidence that the intended reader is allowed to see. An ordinary lookup does not create another decision. Pritha-wide decisions use the authored decision record. Children with a family dictionary use their granted roles to propose, publish and read a revision. [Decision template](../08_templates/decision.md) · [Family dictionary workflow](../07_workflows/agents-mother.md#shared-metric-dictionaries)

A reader can start with the operator's description. If several records fit after searching for a more specific clue, ask which one the operator means. Follow the cited revision to its source using the reader's own access. Report a material difference between the publication and the document, or identify the evidence the reader could not check. Cite the published roles and time directly from the record. [Memory standard](../04_standards/memory-structure.md#shared-decisions-between-agents)

For example, a Russian-speaking operator might ask, «В общей памяти было решение про возврат тары. Кто его утвердил, почему поменялся срок и по какому документу это проверить?» The subject and the changed action give the reader clues even when the operator omits the project name.

In a five-question local trial, a free-form answer cited a revision before publication and another claimed access to an unavailable document. Keeping provenance and the source check in the client preserved these facts. Checking the source adds a document read, and a byte change still requires a reader to judge whether the meaning changed. [Assessment, alternatives and trial results](../03_reviews/2026-12-18-shared-decision-handoff-assessment.md#adoption-and-verification-on-2026-12-18)
