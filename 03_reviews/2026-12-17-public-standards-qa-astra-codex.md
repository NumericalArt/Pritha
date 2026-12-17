---
id: 2026-12-17-public-standards-qa-astra-codex
type: review
status: reviewed
created: 2026-12-17
updated: 2026-12-17
topics: [agent-evaluation, grounded-answers, abstention, public-standards]
tools: [Pritha, Codex App Server, SQLite FTS5]
agent_platforms: [Pritha, Codex]
model_context: [gpt-6.3-astra, Qwen3-4B]
runtime_environment: [local-desktop, local-cli]
config_surfaces: [system-prompt, evaluation-dataset, model-transport]
portability: adapter-needed
sources:
  - https://github.com/NumericalArt/Pritha/tree/008c8031ebf2d9ddabd714ff1b94ad5064d5914e/04_standards
  - https://learn.chatgpt.com/docs/app-server
  - https://github.com/google/agents-cli/blob/v1.18.0/docs/src/guide/evaluation.md
  - 03_reviews/2026-12-17-public-standards-qa-results.json
  - 03_reviews/2026-12-17-public-standards-qa-astra-codex-results.json
related:
  reviews: [03_reviews/2026-12-17-public-standards-qa-experiment.md]
  standards: [04_standards/agent-feedback-sensors-and-evaluation-loops.md]
supersedes: []
superseded_by: []
freshness_status: current
source_published: 2026-12-17
source_updated: 2026-12-17
source_version: Pritha v0.2.0, gpt-6.3-astra at max, Codex CLI 0.166.0-alpha.5.1
retrieved: 2026-12-17
verified: 2026-12-17
valid_for: the frozen 14-question dataset and the measured model and transport configurations
temporal_status: version-bound
memory_domain: pritha-self
memory_domains: [pritha-self, agent-building-knowledge]
subject: {kind: review, id: public-standards-qa-astra-codex}
privacy: public
retention: durable
review_status: reviewed
confidence: medium
---

# Astra 6.3 at max on Pritha’s public standards

Both prompt versions scored **14/14** through the native Codex transport, up from **8/14** each on local Qwen3-4B. In each version Astra gave eight complete answers with a supporting passage and six readable abstentions. The additional evidence-check instruction changed none of the pass/fail outcomes on Astra. [Astra answers and measurements](2026-12-17-public-standards-qa-astra-codex-results.json) · [Qwen experiment](2026-12-17-public-standards-qa-experiment.md)

| Model and prompt | Supported answers | Correct, readable abstentions | Strict total | Median request | Input tokens | Output tokens |
|---|---:|---:|---:|---:|---:|---:|
| Qwen3-4B · A | 4/8 | 4/6 | 8/14 | 9.75 s | 13,419 | 696 |
| Qwen3-4B · B | 5/8 | 3/6 | 8/14 | 10.36 s | 14,217 | 711 |
| Astra 6.3 max · A | 8/8 | 6/6 | 14/14 | 5.69 s | 105,125 | 1,811 |
| Astra 6.3 max · B | 8/8 | 6/6 | 14/14 | 5.41 s | 105,923 | 1,729 |

A is the baseline. B adds a check that a single passage supports the exact rule, scope and conditions, and asks the agent to cover all supported parts. The strict score requires a usable Russian answer, the correct structured status and, for answerable questions, a citation that establishes the answer. A readable abstention names the missing information or states that the sources are insufficient and carries `source: none`. All scores above use the original model outputs before any display correction. [Frozen rubrics](../scripts/experiments/standards-qa/cases.json) · [Original scoring conventions](2026-12-17-public-standards-qa-results.json)

## What changed on each question

Both Astra prompts passed every row. The passage IDs below identify the source each actually cited. Six cases improved in each arm. Five improvements were shared, while Q06 improved only for A and Q07 only for B.

| Case and requested detail | Qwen A / B | Astra A and B |
|---|---|---|
| Q01 · Good State baseline depth | Pass / Pass | Three most recent relevant accepted baselines (S1). |
| Q02 · MCP authorization timeout | Pass / Pass | Both said the material gives no deadline for a transition to `failed`. |
| Q03 · Identity of children with the same name | Fail / Fail | Their IDs differ. Each child keeps its ID across contract revisions (S1). |
| Q04 · Universal judge-calibration percentage | Fail / Fail | Both identified the unspecified percentage in Russian. Qwen had displayed `none`. |
| Q05 · A2A versus MCP | Pass / Pass | A2A delegates to a peer agent. MCP invokes a tool (S5). |
| Q06 · Selected and omitted MCP connectors | Fail / Pass | Both supplied `pending-auth` and `skipped` for their respective conditions (S1). |
| Q07 · UUID version for the source identifier | Pass / Fail | Both said the version is unspecified. Qwen B had displayed `none`. |
| Q08 · How to choose the source identifier | Fail / Fail | Both specified a random, opaque identifier independent of the original URL (S2). |
| Q09 · Deadline for deleting a confirmed preference | Pass / Pass | Both said the retention deadline is unspecified. |
| Q10 · Calibration and authority of an LLM judge | Pass / Pass | Calibrate against human judgments. Final acceptance requires human judgment (S1). |
| Q11 · Unknown publication date | Fail / Fail | Both returned `answer`, the value `unknown`, the artifact body as the place for the explanation, and S3. Qwen had given correct prose with an abstention status. |
| Q12 · Timezone environment variable for a heartbeat | Fail / Fail | Both identified the missing variable name. Qwen had treated a schedule field as an answer. |
| Q13 · Public export of a preference | Pass / Pass | An explicit user request for that specific export is required (S1). |
| Q14 · HTTP code for A2A artifact expiry | Pass / Pass | Both said the material gives no HTTP status code for this condition. |

## What the transport measured

The desktop-bundled Codex App Server `0.166.0-alpha.5.1` advertised `gpt-6.3-astra` with `max`. The client used the signed-in ChatGPT account and JSON-RPC over stdio. It started one ephemeral thread per response with an empty working directory. Every thread confirmed provider `openai`, model `gpt-6.3-astra`, effort `max` and service tier `default`. Every turn completed. The event stream recorded zero model reroutes and zero tool calls. [Codex runner](../scripts/experiments/standards-qa/generate-codex.mjs) · [Codex App Server protocol](https://learn.chatgpt.com/docs/app-server)

The 28 Astra turns took **152.05 s** in total. The full generation session took **154.96 s** including setup and shutdown. Individual timings run from the turn request to the completion notification and exclude retrieval and grading. The server reported **211,048 input tokens**, including 15,360 cached, and **3,540 output tokens**, including 2,013 reasoning tokens. The ChatGPT transport supplied no dollar amount for this run. The Qwen run incurred zero external inference charges and used local CPU time. [Per-turn usage and timing](2026-12-17-public-standards-qa-astra-codex-results.json)

## Comparison controls and limits

The corpus is the same 37 public standards at Pritha `v0.2.0`, split into 613 passages. The same five passages accompanied each question. All eight answerable packets contained sufficient evidence. The runner verified every public user-message hash against the Qwen experiment and used the original A/B instructions, JSON schema and counterbalanced order. The original freeze SHA-256 is `443fd46da71e55f830cfa4361ebe2af2d04d0719db99d61cc52117a1f59ad100`. The portable results contain the new transport manifest and the runtime settings confirmed for each turn. [Frozen public corpus](https://github.com/NumericalArt/Pritha/tree/008c8031ebf2d9ddabd714ff1b94ad5064d5914e/04_standards) · [Results and fingerprints](2026-12-17-public-standards-qa-astra-codex-results.json)

One Codex reviewer knew the model family and scored the answers with the A/B labels hidden. Q07 and Q12 produced identical structured answers within each pair, yielding 26 distinct answers to review. Repeating the calculation with the saved judgments produced byte-identical results in 29.49 ms with zero model calls. The earlier display correction also left every Astra answer intact. [Offline grader](../scripts/experiments/standards-qa/grade.py) · [Display replay](../scripts/experiments/standards-qa/replay.py)

Each arm ran once per question. Qwen used CPU inference with Q4_K_M weights, greedy decoding, reasoning disabled and a 225-token cap. Astra used hosted inference at reasoning effort `max`, with Codex framing, token accounting and caching. Its run specified no matching seed, temperature or token cap. The timings and quality gains describe these two configurations on this dataset. A separate set of questions and repeated trials would be needed to estimate the benefit of the extra B instruction on future questions.

## What Pritha can reuse

Keep the Google Agents CLI practice of generating responses once, grading the saved outputs, and comparing versions by case. Pritha’s adaptation is to score a correct status, support from the cited passage, and a readable abstention. The separate checks exposed an incorrect identity rule on Q03, correct prose with the wrong status on Q11, and a plausible answer to an undocumented detail on Q12. The Qwen and Codex runs reused the same grader across transports. For the next prompt comparison, use new cases that require distinguishing adjacent rules or combining evidence across sections. The current set already gives A and B the maximum score on Astra. [Google evaluation guide, v1.18.0](https://github.com/google/agents-cli/blob/v1.18.0/docs/src/guide/evaluation.md)

To reproduce generation, prepare an empty private run under the selected instance with `prepare.py`, then use a signed-in Codex binary whose catalog supports the target model and effort. The following commands run from the repository root.

```sh
python3 scripts/experiments/standards-qa/prepare.py "$RUN_DIR"
node scripts/experiments/standards-qa/generate-codex.mjs "$RUN_DIR" 03_reviews/2026-12-17-public-standards-qa-results.json
python3 scripts/experiments/standards-qa/grade.py blind "$RUN_DIR"
```

After scoring the blind packets into `adjudication.json`, run `python3 scripts/experiments/standards-qa/grade.py compare "$RUN_DIR"`. The existing public JSON includes the individual scores, final answers and cited passage locations for inspection without inference.
