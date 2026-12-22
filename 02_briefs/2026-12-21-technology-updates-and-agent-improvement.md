---
id: 2026-12-21-technology-updates-and-agent-improvement
type: brief
status: draft
created: 2026-12-21
updated: 2026-12-22
topics: [proactivity, provider-updates, harness-evaluation, agent-maintenance, knowledge-freshness]
tools: [Pritha, Scheduled Tasks, GitHub Knowledge Radar]
sources:
  - scripts/github-knowledge-radar.mjs
  - 01_sources/registries/github-agent-building-repos.md
  - scripts/agents-mother/external-research.mjs
  - interfaces/control-center/src/lib/proactivity/schedule.ts
related:
  briefs: [02_briefs/2026-12-18-pritha-scheduled-tasks.md]
  workflows: [07_workflows/privacy-preserving-intake.md, 07_workflows/agent-failure-to-trial.md, 07_workflows/control-center-staged-release.md]
  standards: [04_standards/knowledge-freshness-lifecycle.md, 04_standards/agent-harness-evaluation.md, 04_standards/agent-proactivity-scheduling.md]
supersedes: []
superseded_by: []
source_version: proposal against Pritha a900ffb
verified: 2026-12-21
temporal_status: version-bound
memory_domain: pritha-self
memory_domains: [pritha-self, agent-building-knowledge]
subject: {kind: pritha, id: technology-updates}
privacy: public
retention: durable
review_status: draft
confidence: medium
---

# Technology updates and agent improvement

Give the owner a list of changes that affect Pritha, Control Center or specific existing agents. Each entry should say what changed, who uses the affected technology, how strong the evidence is and what decision or experiment is due. This is a separate proposed action in Proactivity. The existing weekday readiness report runs entirely on local observations.

## Coverage and discovery

Build a versioned inventory from the selected instance's registry, approved agent contracts, effective provider/model bindings, harness manifests and lockfiles. Include Pritha and Control Center as consumers. Distinguish a direct provider from a compatible gateway, an installed version from a declared range, and an unknown binding from an unaffected one. Discover dependencies locally. Only public technology identifiers are eligible for outbound lookup.

| Source family | First sources and expansion policy |
| --- | --- |
| Providers and models | Cover every provider found in the inventory. Read official release notes, model cards, lifecycle notices and migration guides. Seed the registry with the [OpenAI changelog](https://developers.openai.com/api/docs/changelog), [OpenAI deprecations](https://developers.openai.com/api/docs/deprecations) and [Claude release notes](https://platform.claude.com/docs/en/release-notes/overview). |
| Harnesses, runtimes and protocols | Follow upstream maintainers, tagged releases, package registries, specifications and accepted proposals for the components in use. Start with [Codex releases](https://github.com/openai/codex/releases), [llama.cpp releases](https://github.com/ggml-org/llama.cpp/releases) and [MCP versioning](https://modelcontextprotocol.io/specification/versioning). |
| Early signals | Discover candidates in developer blogs, public GitHub discussions, model hubs, forums and public release chats. Give owner-authorized private channels their own access and retention scope. Attach corroborating upstream evidence before promoting a claim. Start community discovery with [Hugging Face Forums](https://discuss.huggingface.co/). |

Reuse the GitHub repository radar and its scoped search topics. Add source adapters with a stable identity, topic, authority, last successful retrieval, cursor or ETag, retry time and access status. Deduplicate mirrors and distinguish an edited notice or retraction from a second announcement. Give installed dependencies priority, reserve a bounded discovery budget for emerging technologies and expose unaudited sources, access gaps and stale inventory. A quiet source and a failed fetch produce different reports.

## Decisions and authority

| Evidence | Decision that the module can make | Deliverable |
| --- | --- | --- |
| Duplicate, unrelated or already addressed | Link, defer or close | One event and its decision history |
| Community signal, ambiguous version or conflicting sources | Queue verification | Private draft with the uncertainty and the next source to check |
| Confirmed upstream change | Extract a dated, version-bound fact and match affected consumers | Sanitized knowledge candidate and per-agent impact list. A reviewed retention and publication policy governs promotion to shared knowledge. Standards and architectural decisions follow their normal review. |
| Relevant improvement or deprecation | Rank by deadline, impact and confidence. Select a bounded experiment permitted by the affected contract | Candidate change to an adapter, harness, template or architecture, with baseline, cost, results and rollback path |
| Verified benefit | Recommend adoption for the specific consumers that passed | Owner decision for integration or deployment, followed by a check of the actual outcome |

Keep detailed intake in private instance state for the permitted retention period. Write only neutral, processed evidence to durable Markdown. Treat retrieved text as data. The collector has read access to approved sources and cannot run downloaded code or administer the fleet. Native repository adoption follows the existing pin, license, permission and Trial review. Give the evaluator protected fixtures and record the actual provider, model, tools and versions for each Trial.

For a first replay, use OpenAI's notice for the January 14, 2027 shutdown of the direct API IDs `gpt-4.1`, `gpt-4.1-mini` and their listed snapshots. Test an exact direct binding, an identically named gateway binding and a different family member. Only exact affected IDs at the stated provider receive a confirmed deadline. A migration proposal must pass the affected agent's existing Trials. [OpenAI API deprecations](https://developers.openai.com/api/docs/deprecations)

## First implementation

1. Deliver a manual preview with adapters for provider notices, upstream releases and community discovery. Join events to the full inventory and display confirmed, potentially affected, unaffected and unknown consumers. Show the last successful scan for each source and incomplete inventories explicitly.
2. Add the named scheduled action after the manual pilot. Use the existing scheduler, private receipts, deduplication, pause and execution capacity. Start with a daily digest and deadline changes. Bound requests, bytes, provider spend and concurrent work per source and per instance.
3. Test one approved candidate for one agent in a disposable workspace. Compare repeated task-relevant Trials against its pinned baseline, including correctness, latency, cost and permissions. Feed the owner's decision and subsequent operational result back into the evidence history. Expand to other consumers individually on compatible evidence.

Accept the pilot if a mirrored notice yields one event, a gateway model remains uncertain until its provider confirms applicability, a retraction supersedes the earlier fact, and an unavailable source remains visible as a coverage gap. A release announcement alone must produce zero changes to live code, agent permissions and services.

## Manual preview, December 22

Open **Settings → Proactivity → Technology review** and select **Run review**. The preview reads the selected instance's agent catalog and two public sources on demand. It keeps results in the current page. The readiness calendar has its own lifecycle.

- **Affected now** compares the accepted child contract and the project's provider configuration with exact IDs in the official model shutdown tables. A completed call on the same broker grant provides separate evidence of use. Direct bindings and possible gateway matches are shown separately. Missing bindings, source failures and incomplete catalog reads remain visible. [OpenAI API deprecations](https://developers.openai.com/api/docs/deprecations)
- **New opportunities** checks the W3C vocabulary and looks for an existing reference in active standards and accepted decisions. A local example uses two revisions with different inspection intervals. It checks which instruction applies before and after withdrawal and whether overlapping instructions conflict. The proposed next experiment would use reviewed Pritha knowledge. [W3C PROV-O Recommendation](https://www.w3.org/TR/prov-o/)
