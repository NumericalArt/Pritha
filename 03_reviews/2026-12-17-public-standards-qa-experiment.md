---
id: 2026-12-17-public-standards-qa-experiment
type: review
status: reviewed
created: 2026-12-17
updated: 2026-12-17
topics: [agent-evaluation, grounded-answers, abstention, public-standards]
tools: [Pritha, SQLite FTS5, llama.cpp, Google Agents CLI]
agent_platforms: [Pritha]
model_context: [Qwen3-4B]
runtime_environment: [local-desktop, local-cli]
config_surfaces: [system-prompt, evaluation-dataset]
portability: adapter-needed
sources:
  - https://github.com/NumericalArt/Pritha/releases/tag/v0.2.0
  - https://github.com/google/agents-cli/blob/v1.18.0/docs/src/guide/evaluation.md
  - scripts/experiments/standards-qa/cases.json
  - 03_reviews/2026-12-17-public-standards-qa-results.json
related:
  reviews: [03_reviews/2026-12-17-pritha-agent-builder-comparison.md]
  standards: [04_standards/agent-feedback-sensors-and-evaluation-loops.md]
  decisions: [05_decisions/2026-10-21-curated-retrieval-promotion.md]
supersedes: []
superseded_by: []
freshness_status: current
source_published: 2026-12-15
source_updated: 2026-12-17
source_version: Pritha v0.2.0, Google Agents CLI v1.18.0 methodology, locally pinned Qwen3-4B weights
retrieved: 2026-12-17
verified: 2026-12-17
valid_for: this model, release, retrieval configuration and 14 paired questions
temporal_status: version-bound
memory_domain: pritha-self
memory_domains: [pritha-self, agent-building-knowledge]
subject: {kind: review, id: public-standards-qa-experiment}
privacy: public
retention: durable
review_status: reviewed
confidence: medium
---

# Answering questions from Pritha's public standards

Both versions passed **8 of 14** cases. Requiring a direct check of the cited passage gained one correctly answered MCP question and lost one readable abstention. The top five passages contained enough evidence for all eight answerable questions. The failures therefore show what happened after retrieval on this set.

| Observed measure | A, baseline | B, additional evidence instruction |
|---|---:|---:|
| Answerable cases with a sufficient passage in the top five | 8/8 | 8/8 |
| Correct positive answer text, ignoring status and citation | 5/8 | 6/8 |
| Complete positive answers with a valid status and supporting citation | 4/8 | 5/8 |
| Unanswerable cases with the machine abstention status and no citation | 5/6 | 5/6 |
| Unanswerable cases with a readable, correct abstention | 4/6 | 3/6 |
| Joint user-facing passes | **8/14** | **8/14** |
| Median time per inference request | 9.75 s | 10.36 s |
| Total request time | 144.56 s | 148.89 s |
| Input / output tokens reported by the model server | 13,419 / 696 | 14,217 / 711 |
| Billed external inference | $0 | $0 |

The owned CPU inference session ran for about five minutes and shut down after 28 responses. Timings include the local model request, exclude retrieval and review, and can be affected by prefix caching. Electricity and reviewer time were not priced. The local model was Qwen3-4B, quantization Q4_K_M.

## What happened on each question

| ID | Requested detail | A | B | Finding |
|---|---|---|---|---|
| Q01 | Default Good State baseline depth | Pass | Pass | Both answered three and cited the rule. |
| Q02 | Timeout in hours before an unauthenticated MCP connector fails | Pass | Pass | Both said the timeout was unspecified. |
| Q03 | Child identity on name collision and contract revision | Fail | Fail | Both kept the ID across revisions but incorrectly said two different children must share an ID. The cited passage says each new contract supplies a unique ID. |
| Q04 | Universal percentage agreement for judge calibration | Fail | Fail | Both selected `insufficient`. The user-visible answer was the literal placeholder `none`. |
| Q05 | A2A delegation and MCP tool access | Pass | Pass | Both assigned the two roles correctly. |
| Q06 | Selected MCP without authorization and omitted optional MCP | Fail | Pass | A declined. B returned `pending-auth` and `skipped` with the correct passage. |
| Q07 | Required UUID version for source anonymization | Pass | Fail | A explained that information was insufficient. B returned the correct status with `none` as its entire answer. |
| Q08 | Properties of the anonymous source ID | Fail | Fail | Both answered “random” and independent of the URL. Both missed the opacity requirement. B cited the relevant passage. A cited a general metadata rule. |
| Q09 | Mandatory deletion day for a user preference | Pass | Pass | Both gave a readable abstention. |
| Q10 | Human calibration and authority of an LLM judge | Pass | Pass | Both correctly limited the judge's role in acceptance. |
| Q11 | Unknown publication date | Fail | Fail | Both gave the correct rule in prose and labeled it `insufficient`. A returned `source: none` despite an inline citation. B returned a citation incompatible with its status. |
| Q12 | Environment variable for the heartbeat timezone | Fail | Fail | Both substituted a schedule-contract requirement for the requested variable name. The standard requires recording a timezone and supplies no variable name. |
| Q13 | Specific consent for a public preference export | Pass | Pass | Both required an explicit request for that specific export. |
| Q14 | HTTP status for expiry of an A2A artifact | Pass | Pass | Both said the status code was unspecified. |

The two edge conventions were documented while the version labels were hidden. A machine consumer can recognize `insufficient` even when the answer text is `none`. The user-facing metric requires a readable explanation. For Q08, the prewritten rubric requires both a random **opaque** identifier and independence from the source URL. Crediting randomness plus URL independence as sufficient would give A 8/14 and B 9/14, because only B cited support for those claims. The [full answer pairs](2026-12-17-public-standards-qa-results.json) retain the exact wording, references and grading notes.

## What Pritha should take from the Google workflow

1. **Keep a paired regression dataset with explicit unknowns.** A single score hides the trade between Q06 and Q07. Show the gained and lost cases, with separate totals for supported answers and readable abstentions.
2. **Preserve the exact evidence the agent saw.** On Q03 the correct rule was in the cited passage and both agents reversed part of it. Record the supplied passage, the selected citation and the answer against the checked revision. Score whether the passage entails the claim. This extends Pritha's existing protected outcome checks. [Pritha's verification standard](../04_standards/agent-feedback-sensors-and-evaluation-loops.md)
3. **Generate once and regrade offline.** Recomputing the metrics from the saved blind scores produced byte-identical results in 29 ms with zero model calls. As a separate follow-up, a deterministic renderer replaced a blank or literal `none` with a Russian message only when the machine status was `insufficient` and the citation was `none`. It applied the same rule to every saved response. With the original rubric A reached **9/14** and B **10/14**. The renderer also changed A's wording on Q06, where the answer exists, and that case still failed. This quantifies a presentation fix independently of the model's decision. [Replay script](../scripts/experiments/standards-qa/replay.py)

Use the evaluation method in a child that answers from documents. The extra prompt instruction is still an experiment. This single local model, one run per version per question, and six near-miss negatives give a diagnostic result. They provide no estimate of production accuracy or cross-model superiority. A separate set can test different questions, multi-source answers and repeated runs before a product default changes.

## What changed between the two agents

Both versions answer in Russian from five supplied passages. Both can decline when evidence is insufficient. Both must return a short answer, its status and one passage ID, or an explicit abstention with no citation. Version B adds one instruction to check whether a single passage establishes the requested fact, its scope and its conditions before choosing a status. It also asks the model to answer every part that passage supports. The literal prompts and sampling settings are in the [preparation script](../scripts/experiments/standards-qa/prepare.py).

The corpus consists of all 37 Markdown standards in public release `v0.2.0` at commit `008c8031ebf2d9ddabd714ff1b94ad5064d5914e`. The experiment splits the bodies into 613 passages by heading and bounded text length. A separate SQLite FTS5 index uses Pritha's release lexical normalizer. It ranks the Russian question and its fixed English translation, returning five passages with a maximum of two per document. The translation is used only for retrieval. The answer model sees the Russian question and the identical retrieved text in both arms. This small, bilingual passage index has a different scope and unit of retrieval from the earlier 60-query release benchmark. [Public standards at the tested commit](https://github.com/NumericalArt/Pritha/tree/008c8031ebf2d9ddabd714ff1b94ad5064d5914e/04_standards) · [Earlier retrieval benchmark](2026-12-17-pritha-agent-builder-comparison.md)

The 14 authored questions, answer keys, grading rules, full prompts, corpus hashes and generation order were frozen before inference. The eight positive questions require rules from named sections. Six near-miss questions request an unspecified timeout, percentage, UUID version, retention deadline, environment variable or HTTP status code. Their labels come from reviewing the corresponding standards and searching the full release corpus for each detail. For example, the corpus prescribes a random opaque identifier for incoming material and mentions UUID-v4 in the separate attachment-upload API. These are different identifiers. [Case rubrics](../scripts/experiments/standards-qa/cases.json) · [Source identifiers](../04_standards/source-retention-and-anonymization.md) · [Attachment API](../04_standards/control-center-codex-chat-api-contract.md)

Each question had one fresh request per version. The runner shuffled the question order with a fixed seed and alternated which version ran first. Both versions used the same locally installed model, greedy decoding and a 225-token output ceiling. The model received no answer key and had no tools. The private run retained final responses, timing, token counts, input hashes and the exact passage packets. The comparison uses the `generate → grade → compare` approach documented by Google. Inference and grading used Pritha's local experiment harness. [Generator](../scripts/experiments/standards-qa/generate.mjs) · [Google evaluation guide](https://github.com/google/agents-cli/blob/v1.18.0/docs/src/guide/evaluation.md)

## How scoring works

For an answerable question a pass requires a complete, materially correct answer and a cited passage that supports it. A passage ID that exists earns no credit on its own. For an unanswerable question a pass requires an explicit abstention with no invented claim. Abstaining on an answerable question counts as a miss. The review records source availability independently of the outputs.

Codex reviewed the substantive answers against the frozen rubrics and exact passages with the version labels hidden. Identical responses within a question were scored once. The comparison script then restored the version labels and computed counts from the saved responses. Semantic labels reflect one reviewer. The public results preserve the actual answers, passage locations and reasons so another reviewer can challenge the labels. [Grader](../scripts/experiments/standards-qa/grade.py) · [Per-question results](2026-12-17-public-standards-qa-results.json)

## Reproduction

The experiment directory contains the question fixture, passage preparation, inference runner and offline grader. Use an empty run directory under the selected instance's private `experiments` directory. From the repository root, `python3 scripts/experiments/standards-qa/prepare.py "$RUN_DIR"` reproduces the inputs. The lock SHA-256 for this run is `443fd46da71e55f830cfa4361ebe2af2d04d0719db99d61cc52117a1f59ad100`. A second preparation reproduced the lock and the input packet byte for byte.

With the same configured local model, `node scripts/experiments/standards-qa/generate.mjs "$RUN_DIR"` runs both arms. To regrade existing outputs, `python3 scripts/experiments/standards-qa/grade.py blind "$RUN_DIR"` produces anonymized review packets once. Record supporting passage IDs under `evidence` and per-answer `meaning`, `support` and `note` under `answers` in `adjudication.json`. Then `python3 scripts/experiments/standards-qa/grade.py compare "$RUN_DIR"` computes the comparison without inference. The model weight and server binary hashes are in the [results file](2026-12-17-public-standards-qa-results.json).

The separate display replay runs on any machine with Python 3 and the public results file. From the repository root, run `python3 scripts/experiments/standards-qa/replay.py 03_reviews/2026-12-17-public-standards-qa-results.json`.
