---
id: 2026-12-22-apple-silicon-local-model-selection-signal
type: signal
status: refined
created: 2026-12-22
updated: 2026-12-22
topics: [local-inference, apple-silicon, prompt-caching, model-evaluation]
tools: [llama.cpp, oMLX, uzu, Codex]
sources: [source-7817aa2b-4b52-4e94-ba66-2115e8e5f7a9]
related:
  intakes: [00_inbox/links/2026-12-22-apple-silicon-local-model-selection-intake.md]
  assessments: [03_reviews/2026-12-22-apple-silicon-local-model-selection-assessment.md]
generated_from: [00_inbox/links/2026-12-22-apple-silicon-local-model-selection-intake.md]
signal_quality: high
extraction_mode: codex-assisted
refinement_status: codex-refined
harness: 07_workflows/prompts/signal-extraction-harness.md
source_class: mixed
anonymous_source_id: source-7817aa2b-4b52-4e94-ba66-2115e8e5f7a9
processed_at: 2026-12-22
retention_status: source-purged
usefulness: high
evidence_quality: medium
supersedes: []
superseded_by: []
memory_domain: source-material
memory_domains: [source-material, agent-building-knowledge]
subject: {kind: signal, id: apple-silicon-local-model-selection}
privacy: public
retention: source-purged
review_status: reviewed
confidence: medium
---

# Reading a local model benchmark before choosing a runtime

## Core signal

The Qwen4 35B mixture of experts has a usable 4-bit build on 64 GiB Apple Silicon. A short decode result on an M5 Max gives little information about the wait for a long, uncached prompt on an M4 Pro.

## Technical details

Qwen4's checkpoint includes an n-gram lookup table and an MTP head. Disk size, resident weights and peak process memory describe different costs. A server may also reuse a prompt prefix or share work across requests. Report the input length, cache state, request count and accelerator alongside the speed.

## Agent design implications

An interactive chat can work while an agent integration fails to stream a tool call or resume a conversation. Check the exact API and the project runner's process and network boundaries.

## Candidate rules

Compare first-token latency on a fresh prompt and a reused prefix. Score the final answer and tool arguments on the same fixtures for each model.

## Noise removed

The source's speed ranking and power figures depend on the machine and measurement method.

## Verification required

Measure the selected checkpoint on the target host at typical context lengths. Test the runtime separately with Pritha's owned-process contract before considering a provider change.

## Codex refinement notes

Model publishers, engine releases and a chip-matched community run support an evaluation of Qwen4. The attribution of the reported peak coding rate to the full DeepSeek checkpoint remains unverified.

## Source links

The [assessment](../../03_reviews/2026-12-22-apple-silicon-local-model-selection-assessment.md) links to the technical references and records their versions.
