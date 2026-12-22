---
id: 2026-12-19-pritha-readiness-standards-review
type: review
status: active
created: 2026-12-19
updated: 2026-12-19
topics: [pritha, agent-standards, release-engineering, readiness]
tools: [Node.js, Git, GitHub]
sources: [04_standards, 07_workflows/agents-mother.md]
related:
  workflows: [07_workflows/control-center-staged-release.md]
supersedes: []
superseded_by: []
freshness_status: current
source_version: 5040017
retrieved: 2026-12-19
verified: 2026-12-19
temporal_status: version-bound
memory_domain: agent-building-knowledge
memory_domains: [agent-building-knowledge, pritha-self]
subject:
  kind: review
  id: pritha-readiness-and-standards
privacy: public
retention: durable
review_status: reviewed
confidence: medium
---

# Readiness standards and desktop release review

On 19 December 2026 the runtime source at `5040017` contained 37 standards. Their top-level frontmatter identified 24 drafts and 13 active standards. The recommendations below refer to the specific rules exercised by the cited tests or described by the cited workflows. Changes to a standard’s status belong to a separate editorial decision.

| Draft standard | Review decision | Evidence |
| --- | --- | --- |
| [agent-a2a-interoperability](../04_standards/agent-a2a-interoperability.md) | Recommend acceptance for the local A2A binding. Keep remote interoperability separately scoped until a second implementation passes the same discovery and expiry cases. | [agent-communication-a2a.test.mjs](../tests/agent-communication-a2a.test.mjs) |
| [agent-ai-safe-security-checklist](../04_standards/agent-ai-safe-security-checklist.md) | Revise the universal checklist into checks for the modules selected by the Contract. The current action safety tests exercise local command policy, only one of its layers. | [control-center-codex-safety.test.mjs](../tests/control-center-codex-safety.test.mjs) |
| [agent-creation-harness](../04_standards/agent-creation-harness.md) | Recommend acceptance of separate Contract and Outcome approvals and independent product verification. The model-led workflow exercises all three boundaries. | [factory-model-led.test.mjs](../tests/factory-model-led.test.mjs) |
| [agent-environment-compatibility](../04_standards/agent-environment-compatibility.md) | Update legacy project terminology and identify which tool adapters have a tested environment. Preserve the existing portable versus environment-specific distinction. | [2026-05-17-agent-environment-configuration-portability.md](../03_reviews/2026-05-17-agent-environment-configuration-portability.md) |
| [agent-feedback-sensors-and-evaluation-loops](../04_standards/agent-feedback-sensors-and-evaluation-loops.md) | Promote the requirement to turn a repeated failure into a reproducible trial. Keep claims about universal sensor coverage pending separate measurements. | [agent-sensor-and-eval-design.md](../07_workflows/agent-sensor-and-eval-design.md) |
| [agent-harness-evaluation](../04_standards/agent-harness-evaluation.md) | Retain as an evaluation method. Require a reproducible fixture, cost and results by task class before assigning an overall harness ranking. | [agent-sensor-and-eval-design.md](../07_workflows/agent-sensor-and-eval-design.md) |
| [agent-interface-experience](../04_standards/agent-interface-experience.md) | Revise acceptance examples to cover a single responsive card, keyboard controls and an actionable confirmation on both screen sizes. | [control-center.spec.ts](../interfaces/control-center/tests/e2e/control-center.spec.ts) |
| [agent-mcp-connector-lifecycle](../04_standards/agent-mcp-connector-lifecycle.md) | Retain as design guidance. The selection workflow documents owner review and retirement. Add a connector exhibiting upgrade, revocation and cleanup before promoting the entire lifecycle. | [agent-mcp-connector-selection.md](../07_workflows/agent-mcp-connector-selection.md) |
| [agent-proactivity-scheduling](../04_standards/agent-proactivity-scheduling.md) | Separate owner-created instance schedules from child-proposed automation. Verify target snapshots, time zone and provenance using a scheduled occurrence. | [store.ts](../interfaces/control-center/src/lib/proactivity/store.ts) |
| [agent-runtime-placement](../04_standards/agent-runtime-placement.md) | Keep task-specific placement. Require comparable successful outputs, failure counts, cost and elapsed time before recommending a provider and role. | [contract.mjs](../scripts/agents-mother/contract.mjs) |
| [agent-shell-evaluation](../04_standards/agent-shell-evaluation.md) | Retain as selection guidance. A media workflow illustrates the use case. Add a repeatable comparison on the same adversarial and recovery fixtures. | [media-intake-processing.md](../07_workflows/media-intake-processing.md) |
| [agent-skill-pack-lifecycle](../04_standards/agent-skill-pack-lifecycle.md) | Recommend acceptance of host-selected packs and the generated local status check. New or external packs still require their own provenance and review. | [agents-mother-skills.test.mjs](../tests/agents-mother-skills.test.mjs) |
| [agent-team-operating-model](../04_standards/agent-team-operating-model.md) | Keep the role catalogue optional. Add an end-to-end handoff with independent output review before requiring a specialist for any particular task. | [agents-mother.md](../07_workflows/agents-mother.md) |
| [agent-tool-integration-selection](../04_standards/agent-tool-integration-selection.md) | Revise the selection matrix to distinguish an adopted module, a local skill and a service connector. Each has a different installation and evidence boundary. | [agent-mcp-connector-selection.md](../07_workflows/agent-mcp-connector-selection.md) |
| [agent-trajectory-control-and-evidence](../04_standards/agent-trajectory-control-and-evidence.md) | Recommend acceptance of ledger-bound verification and explicit incomplete results for factory delivery. Keep generalization to other harnesses for a later review. | [delivery-loop.mjs](../scripts/agents-mother/delivery-loop.mjs) |
| [agent-untrusted-input-security](../04_standards/agent-untrusted-input-security.md) | Recommend acceptance of treating external content as data. Require each adapter to demonstrate its own isolation before claiming full protection. | [research-writer-privacy.test.mjs](../tests/research-writer-privacy.test.mjs) |
| [child-agent-lifecycle-metadata](../04_standards/child-agent-lifecycle-metadata.md) | Update the stage vocabulary to distinguish drafts, scaffolds, applied verified results and live services. Identity and current artifact attribution already have regression coverage. | [control-center-agent-identity.test.mjs](../tests/control-center-agent-identity.test.mjs) |
| [codex-goals-for-long-running-agent-work](../04_standards/codex-goals-for-long-running-agent-work.md) | Recommend acceptance for the Codex adapter. The continuation fixture covers recovery and completion within its measured budget. | [codex-goal-continuation.test.mjs](../tests/codex-goal-continuation.test.mjs) |
| [local-video-to-structured-text](../04_standards/local-video-to-structured-text.md) | Retain the local-first workflow as an option. Compare transcript quality, recovery and temporary media deletion on an owner-approved sample before promoting it. | [media-intake-processing.md](../07_workflows/media-intake-processing.md) |
| [memory-domains](../04_standards/memory-domains.md) | Recommend acceptance of independent maturity and semantic domain axes. The routing workflow identifies private destinations and rebuildable indexes. | [memory-domain-routing.md](../07_workflows/memory-domain-routing.md) |
| [pritha-self-model](../04_standards/pritha-self-model.md) | Recommend acceptance of curated artifacts as the authority for self-knowledge. Check factual claims against their dated sources during review. | [memory-curated-retrieval.test.mjs](../tests/memory-curated-retrieval.test.mjs) |
| [raster-ui-assets-for-child-agents](../04_standards/raster-ui-assets-for-child-agents.md) | Retain as a conditional UI choice. Add a reviewed child interface demonstrating readability and useful fallback when assets fail to load. | [raster-ui-asset-generation.md](../07_workflows/raster-ui-asset-generation.md) |
| [source-retention-and-anonymization](../04_standards/source-retention-and-anonymization.md) | Recommend acceptance of minimizing stored source material. Keep the executable privacy audit as scoped evidence and review input paths separately. | [privacy-audit.test.mjs](../tests/privacy-audit.test.mjs) |
| [user-memory-privacy](../04_standards/user-memory-privacy.md) | Recommend acceptance of local-private user memory. Require explicit permission before moving any derived information into shared artifacts. | [user-memory-update.md](../07_workflows/user-memory-update.md) |

## Dependency review

The four open dependency updates were checked against GitHub on 19 December. Evaluate each action update against the pinned workflow revision and the Node runtime matrix. The checkout needs to preserve the existing credentials and source inventory behavior, setup-node needs to reproduce both interface builds, and setup-python needs to pass the indexing and embedding checks. Verify any updated action from its official repository and pin the reviewed commit. [Checkout PR 3](https://github.com/NumericalArt/Pritha/pull/3) · [Setup-node PR 18](https://github.com/NumericalArt/Pritha/pull/18) · [Setup-python PR 19](https://github.com/NumericalArt/Pritha/pull/19)

The sentence-transformers update needs a separate comparison against the curated retrieval cases and an index rebuild in a disposable state root. Record package compatibility, retrieval results and baseline changes before accepting it. [Dependency PR 24](https://github.com/NumericalArt/Pritha/pull/24) · [Curated retrieval cases](../tests/memory-curated-retrieval.test.mjs)

## Evaluating paired agents

For each route record transport success, the requested and completed segments, fallback use, elapsed time and the independently recomputed totals from individual items. An HTTP success establishes transport completion. An overall provider ranking requires repeated, comparable runs. Capture missing data and count unavailable segments separately.
