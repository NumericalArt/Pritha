---
id: 2026-12-18-shared-decision-handoff-assessment
type: assessment
status: reviewed
created: 2026-12-18
updated: 2026-12-18
topics: [shared-memory, decision-history, agent-handoff, retrieval-evaluation, evidence-verification]
tools: [Pritha, Markdown, SQLite FTS5, GBrain]
agent_platforms: [Pritha, Hermes Agent]
model_context: [unspecified in demonstration, deterministic local comparison, qwen3-4b-local]
runtime_environment: [local-filesystem, local-cli]
config_surfaces: [AGENTS.md, family-memory, project-instructions]
portability: portable
sources:
  - source-25255f80-64d2-4524-a5ac-15b743484aac
  - tests/family-memory.test.mjs
  - scripts/family-memory/journal.mjs
  - scripts/family-memory/search.mjs
  - scripts/family-memory/child-client.mjs
  - https://github.com/garrytan/gbrain/blob/cae1b4ec55ff52ef5f3c12487512c6fa2454b492/docs/guides/memory-boundaries.md
related:
  intakes: [00_inbox/links/2026-12-18-shared-decision-handoff-intake.md]
  signals: [01_sources/signals/2026-12-18-shared-decision-handoff-signal.md]
  workflows: [07_workflows/agents-mother.md, 07_workflows/agent-failure-to-trial.md]
  decisions: [05_decisions/2026-10-21-curated-retrieval-promotion.md, 05_decisions/2026-12-17-document-qa-evaluation.md, 05_decisions/2026-12-18-shared-decision-handoffs.md]
  standards: [04_standards/memory-structure.md, 04_standards/knowledge-freshness-lifecycle.md, 04_standards/user-memory-privacy.md]
supersedes: []
superseded_by: []
recommendation: decision
pritha_fit: adopted for authored decisions and scoped family dictionaries
freshness_status: current
source_published: 2026-12-14
source_updated: unknown
source_version: Walkthrough software version unspecified. Local baseline 08efbe113a47 and the 2026-12-18 family-memory-event-v1 extension.
retrieved: 2026-12-18
verified: 2026-12-18
valid_for: Shared decisions visible to authorized readers and the tested Pritha dictionary implementation
temporal_status: version-bound
source_class: video
anonymous_source_id: source-25255f80-64d2-4524-a5ac-15b743484aac
retention_status: source-purged
usefulness: high
evidence_quality: medium
memory_domain: agent-building-knowledge
memory_domains: [agent-building-knowledge, source-material]
subject: {kind: pattern, id: shared-decision-handoff}
privacy: public
retention: durable
review_status: reviewed
confidence: medium
---

# Can a fresh agent recover the current decision and its evidence?

A second agent in the demonstration identified a project from a description. In a separate exchange, one agent closed the project and another reported who closed it and when. These examples suggest two different checks for Pritha. Can an agent discover the record without its name? Once it finds the record, can it establish that the decision still applies?

## What belongs in shared memory

The demonstrated team keeps a short route in its agent instructions. A decision card identifies the latest change and points to a project page, which leads to the supporting material. The card records what changed, when, why and which decision it replaced. An agent reading an existing answer has no new decision to publish. A confirmed change to the next step gives the agent a reason to update the existing record. One role can prepare the update and another can register it. The reader then checks that the published record leads back to the intended evidence.

This **confirms** Pritha's split between authored knowledge, rebuildable indexes and private notes. Our generated wiki aids navigation. A Pritha answer can cite an authorized authored artifact or a published family definition at a specific revision. The family API accepts an opaque evidence ID. Possession of that ID grants no access to another agent's files. [Memory structure](../04_standards/memory-structure.md) · [Family dictionary roles and evidence](../07_workflows/agents-mother.md#shared-metric-dictionaries) · [GBrain's documented memory boundaries](https://github.com/garrytan/gbrain/blob/cae1b4ec55ff52ef5f3c12487512c6fa2454b492/docs/guides/memory-boundaries.md)

## Baseline before the change

All four existing family-memory tests passed locally. In one, a reporting agent retrieves the analyst's published 90-day metric while the analyst is offline. The reporter revises it to 60 days. On restart the analyst reads the new value, and a request for the previous revision identifies it as superseded. The suite also exercises conflicting writes and access boundaries. [Two-agent test](../tests/family-memory.test.mjs)

The baseline journal and search functions were also exercised in a disposable dictionary with one synthetic library metric. The source initially counted readers who had borrowed a book in the previous 45 days.

| Reader or writer action | Observed result |
| --- | --- |
| Search for `активный читатель`, then for the same concept as `Кого мы включаем в число действующих пользователей библиотеки?` | The first query found the record. The full paraphrase found zero. A shorter clue, `книг`, found it again. |
| Edit the separate policy document to 30 days and reread the family key | The dictionary still returned its published revision 1 at 45 days. |
| Have a contributor propose the new definition and a curator publish it | The reader received revision 2 at 30 days. Revision 1 remained available with status `superseded`. |

The baseline search matched prefixes for every supplied term. This example measured direct lookup. A model could reformulate its question. The dictionary checks the journal when rebuilding its index. Checking a separately maintained policy requires access to that policy and a comparison with its contents. [Search implementation](../scripts/family-memory/search.mjs) · [Journal and revision handling](../scripts/family-memory/journal.mjs)

I also checked discovery in Pritha's platform knowledge index. Immediately after the first rebuild, an English search about a fresh reader ranked the trial first and this assessment second. A broad Russian search about passing decisions between agents surfaced neither among its first five results. Use the operator's working language for at least one independently worded trial.

## Initial adoption judgment

**Experiment** with a fresh-reader trial for agents whose contract already includes shared decisions. Give the reader an ordinary description and an authorized synthetic source. Withhold the writer's chat, project name and key. Score the decision, reason, author, time and supported revision separately from discovery. Change the source before publishing the replacement. A reader faced with a mismatch should identify the last published value and the newer evidence. If it cannot access the evidence, it should say which part it could verify. For a description that fits two projects, accept a targeted clarification. [Trial workflow](../07_workflows/agent-failure-to-trial.md#shared-decision-handoff) · [Document-answer evaluation](../05_decisions/2026-12-17-document-qa-evaluation.md)

For example, a Russian-speaking operator handing the library task to a new reader might ask, «Мы меняли правила для библиотеки. Посмотри в общей памяти, какое решение сейчас действует, почему его изменили и по какому документу я могу это проверить?» The evaluator keeps the expected policy revision and the document that supports it.

This **refines** the existing retrieval evaluation by testing what happens between a writer's change and a reader's next task. The low-cost comparison uses the current dictionary and authorized documents. A second memory service would add another index and access policy to maintain. Reconsider it only if repeated reader trials establish a gap the existing route cannot handle. The recorded demonstration shows individual answers. The local fixture establishes dictionary behavior. Reliable model-driven handoff across ambiguous or changing projects remains an open question.

## Adoption and verification on 2026-12-18

The operator approved applying the assessment to Pritha's shared agent memory. The family workflow and generated client now support recording the reason for a confirmed change, looking it up from an ordinary description and checking its cited revision against evidence the reader can open. The journal records who proposed and published the change and when it was published. The child can display those facts directly. The shared dictionary retains the rule, reason, evidence ID and optional digest. Source documents stay with their owners. [Adopted decision](../05_decisions/2026-12-18-shared-decision-handoffs.md) · [Family workflow](../07_workflows/agents-mother.md#shared-metric-dictionaries) · [Generated client](../scripts/family-memory/child-client.mjs)

An integration test exercised three generated clients in an isolated instance. A reader found a workshop rule from a Russian description without the key or the writer's chat. While a change from 14 days to 7 awaited publication, it saw revision 1 at 14 days and detected that the source had changed. After the writer went offline, the curator published revision 2 and the reader matched it to the updated document. A publication made during the document read returned the cited revision as superseded. The test also covers a missing document, a change to whitespace and withdrawal. [Reproducible trial](../07_workflows/agent-failure-to-trial.md#shared-decision-handoff)

### Local reader pilot

Five Russian questions and their expected results were frozen before generation. They covered two synthetic container-return rules, at a lighthouse pier and a mountain depot. A local Qwen3-4B reader received the operator's wording with no project key or writer history. Its broad lexical search retrieved both records in each case. Each free-form answer saw the publications and the source passages its fixture reader was allowed to open. Generation used temperature 0 and seed 42. The original answers were saved before grading.

| Case | Free-form model answer | Client card with a narrower clue |
| --- | --- | --- |
| First publication | Gave 12 days and the right reason, but named the proposer as publisher. | Showed 12 days, the reason, the proposing agent, the publishing curator, the timestamp and revision 1. |
| Document changed before publication | Reported 5 days as revision 2 before that revision existed. | Showed revision 1 at 12 days, the changed-source flag and the readable passage at 5 days. |
| Replacement published | Correctly cited revision 2 at 5 days and explained the new supply schedule. | Showed the same decision and reason, linked it to revision 1 and matched the source bytes. |
| Reader lacked source access | Claimed to have confirmed 5 days in the document. | Showed the publication and explicitly marked the source unchecked. |
| Unspecified location | Listed both locations and values, then ended without asking which one the operator meant. | Asked the operator to choose between the two matching locations. |

The free-form answer met the full rubric in 1 of 5 cases. The narrower-clue and card procedure met it in 5 of 5 on the same saved evidence. In this replay Qwen supplied only a search clue from the original question. Pritha searched the returned candidates, displayed the journal fields and source check, or asked for clarification. The evaluator included the short authorized fixture passage when available. A final check passed the saved queries and clues through the client against a fresh synthetic journal and reproduced all five outcomes. This second score measures the combined procedure. Five synthetic questions in one language and one run leave its performance on other tasks open. [Client behavior](../scripts/family-memory/child-client.mjs) · [Saved-answer evaluation policy](../05_decisions/2026-12-17-document-qa-evaluation.md)
