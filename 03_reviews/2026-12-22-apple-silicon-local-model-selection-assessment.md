---
id: 2026-12-22-apple-silicon-local-model-selection-assessment
type: assessment
status: reviewed
created: 2026-12-22
updated: 2026-12-22
topics: [local-inference, apple-silicon, model-selection, context-length, tool-use]
tools: [Pritha, Codex, llama.cpp, oMLX, uzu]
agent_platforms: [Pritha, Codex CLI]
model_context: [Qwen3-4B, Qwen4-35B-A3B, DeepSeek-V4.1-Flash-1214, DeepSeek-R1-0528-Qwen3-8B]
runtime_environment: [Apple Silicon, macOS, local-cli]
config_surfaces: [local-provider, model-checkpoint, inference-server]
portability: environment-specific
sources:
  - source-7817aa2b-4b52-4e94-ba66-2115e8e5f7a9
  - https://huggingface.co/Qwen/Qwen4-35B-A3B
  - https://huggingface.co/mlx-community/Qwen4-35B-A3B-oQ4e-mtp/blob/b2ba2a33a33b9885ec2795ad418bcf54735499d1/README.md
  - https://omlx.ai/benchmarks/performance/xp1e8qct
  - https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1214
  - https://unsloth.ai/docs/models/deepseek-v4.1-flash
  - https://github.com/jundot/omlx/releases/tag/v0.8.8
  - https://github.com/trymirai/uzu/tree/0.7.16
related:
  intakes: [00_inbox/links/2026-12-22-apple-silicon-local-model-selection-intake.md]
  signals: [01_sources/signals/2026-12-22-apple-silicon-local-model-selection-signal.md]
  reviews: [03_reviews/2026-12-17-public-standards-qa-experiment.md]
  workflows: [07_workflows/local-provider-offline.md]
  standards: [04_standards/agent-runtime-placement.md]
  decisions: [05_decisions/2026-12-17-document-qa-evaluation.md]
supersedes: []
superseded_by: []
freshness_status: current
source_published: unknown
source_updated: 2026-12-21
source_version: Qwen4 MTP update of December 7, DeepSeek Flash-1214, oMLX 0.8.8 and uzu 0.7.16
retrieved: 2026-12-22
verified: 2026-12-22
valid_for: M4 Pro with a 20-core GPU and 64 GiB, subject to OS, engine revision and process isolation
temporal_status: version-bound
recommendation: experiment
pritha_fit: watch
source_class: mixed
anonymous_source_id: source-7817aa2b-4b52-4e94-ba66-2115e8e5f7a9
retention_status: source-purged
usefulness: high
evidence_quality: medium
memory_domain: agent-building-knowledge
memory_domains: [agent-building-knowledge, pritha-self]
subject: {kind: assessment, id: apple-silicon-local-model-selection}
privacy: public
retention: durable
review_status: reviewed
confidence: medium
---

# Local coding models on a 64 GiB M4 Pro

**Qwen4-35B-A3B in oMLX is the first candidate for a standalone trial on macOS 26.5.** Its 4-bit checkpoint fits, the project ships an app for macOS 26, and a published run covers the same chip, GPU core count and memory capacity. Changing Pritha's Local provider would also require a compatible offline process. [oMLX release](https://github.com/jundot/omlx/releases/tag/v0.8.8) · [M4 Pro benchmark](https://omlx.ai/benchmarks/performance/xp1e8qct) · [Pritha Local workflow](../07_workflows/local-provider-offline.md)

## What the alternatives require

| Candidate | Footprint and compatibility | Assessment |
| --- | --- | --- |
| Qwen4-35B-A3B-oQ4e-mtp | The checkpoint contains 35.215 GB of tensors (32.797 GiB). Optional SSD offload for the 12.8 GB n-gram table leaves about 22.4 GB of resident weights. Cache and runtime buffers add to both figures. | Start with one request at 8K or 32K. Test MTP on and off on the same inputs. Pin and review the tokenizer and chat-rendering code bundled with this checkpoint. [Quantizer's model card](https://huggingface.co/mlx-community/Qwen4-35B-A3B-oQ4e-mtp/blob/b2ba2a33a33b9885ec2795ad418bcf54735499d1/README.md) |
| DeepSeek-V4.1-Flash-1214 | Unsloth's smallest listed UD-IQ1_S has five shards totaling 233 GB. Its minimum configuration streams Engram from SSD and caches MoE experts. The guide lists about 64 GB at the low end and budgets about 128 GB in its worked setup. | Too little headroom for a daily coding assistant on a shared 64 GiB Mac. A hardware-matched interactive result for this checkpoint remains unverified. [DeepSeek release](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1214) · [Unsloth hardware guide](https://unsloth.ai/docs/models/deepseek-v4.1-flash) |
| DeepSeek-R1-0528-Qwen3-8B | DeepSeek distilled reasoning into Qwen3-8B. Unsloth's Q4_K_M GGUF is 5.03 GB. | A lightweight DeepSeek comparison for reasoning on fixed examples. Test tool use independently. [DeepSeek model card](https://huggingface.co/deepseek-ai/DeepSeek-R1-0528-Qwen3-8B) · [GGUF files](https://huggingface.co/unsloth/DeepSeek-R1-0528-Qwen3-8B-GGUF/tree/main) |

Qwen4 activates about 3B parameters from its 35B language backbone per token. Its additional embedding table and MTP weights help explain the checkpoint size. The native context window is one million tokens. Usable latency and retrieval accuracy at that length depend on the engine, machine and task. Qwen updated its MTP weights on December 7. [Qwen model card](https://huggingface.co/Qwen/Qwen4-35B-A3B)

## Decode speed, prompt reading and parallel requests

A December 12 oMLX community run used a 20-core M4 Pro, 64 GB, macOS 15.8.3, oMLX 0.8.6rc1 and Lightning MTP on Python code. The table gives that run's peak-memory metric. The operating system, workload and engine version affect how closely another machine will reproduce it. [Original run and settings](https://omlx.ai/benchmarks/performance/xp1e8qct)

| Context | Prompt processing (tok/s) | Generation (tok/s) | Reported peak (GB) |
| ---: | ---: | ---: | ---: |
| 1K | 832.9 | 69.8 | 34.1 |
| 32K | 753.8 | 63.4 | 35.7 |
| 128K | 749.6 | 55.9 | 38.7 |

An M5 Max community run on code reported 166.8 generated tok/s for one short request and 291.1 tok/s across four. A 445,000-token input taking 125 s until the first token implies about 3,560 input tok/s over that interval. Peak and sustained output rate, aggregate throughput, and first-token latency answer different questions. Evidence for the exact long-input run, its cache state and the reported power draw remains anecdotal. [M5 Max run](https://omlx.ai/benchmarks/performance/z5gi0tqt)

## Where uzu fits

Mirai's Qwen4 pack uses its own format and speculative decoding. Mirai measured 236 output tok/s on its mixed workload on an M5 Max. The MTPLX team also measured uzu with that **Qwen4** pack and reported 291.1 tok/s on a coding task with a 26K prompt. Neither measurement establishes 309 tok/s for DeepSeek Flash-1214. [Mirai measurement](https://trymirai.com/models/trymirai-qwen4-35b-a3b-m?device=macos-m5-max) · [MTPLX test conditions](https://www.mtplx.com/compare/mtplx-vs-uzu/)

The uzu 0.7.16 app, CLI and Apple Silicon Python wheel target macOS 27. The current CLI can load a Mirai pack and serve Chat Completions. Its documented chat routes cover model discovery and Chat Completions. Codex requires streaming Responses. The older 0.7.7 SDK has an arm64 macOS 26 wheel and demonstrates Qwen3.5-0.8B-M. It is an option for studying the engine on macOS 26.5 with a period-appropriate pack. Qwen4 chat encoding landed later. [Current CLI](https://github.com/trymirai/uzu/blob/0.7.16/README.md) · [Current wheel](https://pypi.org/project/uzu/0.7.16/) · [Earlier SDK](https://pypi.org/project/uzu/0.7.7/) · [Version comparison](https://github.com/trymirai/uzu/compare/0.7.7...0.7.10)

## Pritha fit and trial

**Pritha/Agents Mother fit is watch for production, with a standalone hardware experiment recommended.** The current CPU model established real Responses tool calls and resume inside the owned process. The project recorded that its isolation prevented Metal access. An oMLX Codex launch is documented for Codex 0.148 and later. Pritha still needs proof of local-only operation, streaming tool arguments and results, resume, cancellation and full process exit under its own supervisor. The existing llama.cpp build b11960 predates Qwen4 support in b12969. [Local provider history](../07_workflows/2026-11-01-pritha-provider-convergence-roadmap.md#checkpoint-41--общая-регрессия-и-готовность-к-локальной-активации) · [oMLX integration](https://github.com/jundot/omlx/blob/v0.8.8/README.md#integrations) · [OpenAI Docs](https://learn.chatgpt.com/docs/models#other-models) · [llama.cpp Qwen4 release](https://github.com/ggml-org/llama.cpp/releases/tag/b12969)

The December 17 public standards QA comparison scored Qwen3-4B at 8/14 under each of two prompts. Retrieval delivered sufficient evidence for all eight answerable cases. A December 22 component check on the M4 Pro produced 50.8 and 51.0 output tok/s for 96-token completions and returned the expected synthetic function call. On a 3,188-token inventory, the first visible text took 34.6 s from a fresh prompt and 0.52 s on a follow-up that reused 3,175 tokens in the same process. Reversing question order in a fresh process preserved which of the two lookups passed. When asked for the label of record 073 on that repeat, the model supplied the label of record 177. [Frozen QA results](2026-12-17-public-standards-qa-experiment.md)

For the coding comparison, use the same 14 QA cases, a small patch with existing tests, and a defensive review with known defects and clean examples. Record correctness, false positives, time to first visible text and time to a correct final result. Use one request, a cold and warm prefix, and the same output budget for each engine. Measure memory pressure and swap growth with the intended co-resident apps. A larger context is worth testing when a real task needs it. This refines the existing runtime placement guidance. [Evaluation decision](../05_decisions/2026-12-17-document-qa-evaluation.md) · [Runtime placement](../04_standards/agent-runtime-placement.md)
