---
id: 2026-11-28-fff-repository-search-assessment
type: assessment
status: reviewed
created: 2026-11-28
updated: 2026-11-28
topics: [code-search, coding-agents, fuzzy-search, mcp-tools, retrieval, evaluation]
tools: [fff, fff-mcp, ripgrep, Rust, MCP]
agent_platforms: [Codex, MCP clients, Neovim]
model_context: [model-independent search, Opus 5.5 and GPT-6 Astra in upstream benchmark]
runtime_environment: [local Git worktree, editor process, MCP over stdio]
config_surfaces: [MCP client, native SDK, filesystem permissions]
portability: adapter-needed
sources:
  - 01_sources/signals/2026-11-28-fff-repository-search-signal.md
  - https://github.com/dmtrKovalenko/fff/releases/tag/v0.11.0
  - https://github.com/dmtrKovalenko/fff/blob/95fd777c2529fc7b4d7572dabff64cc07268f2c5/crates/fff-mcp/src/server.rs
  - https://github.com/dmtrKovalenko/fff/blob/95fd777c2529fc7b4d7572dabff64cc07268f2c5/crates/fff-mcp/src/main.rs
  - https://github.com/dmtrKovalenko/fff/blob/95fd777c2529fc7b4d7572dabff64cc07268f2c5/LICENSE
  - https://github.com/dmtrKovalenko/fff/blob/609ca22d9041886d2bee3fef882037c0d11a1fa4/README.md
related:
  intakes: [00_inbox/links/2026-11-28-fff-repository-search-intake.md]
  signals: [01_sources/signals/2026-11-28-fff-repository-search-signal.md]
  briefs: [02_briefs/2026-10-21-agent-retrieval-evaluation.md]
  standards: [04_standards/agent-tool-integration-selection.md, 04_standards/agent-mcp-connector-lifecycle.md]
  decisions: [05_decisions/2026-10-21-curated-retrieval-promotion.md]
supersedes: []
superseded_by: []
freshness_status: current
source_published: 2026-09-21
source_updated: 2026-10-19
source_version: fff v0.11.0 at 95fd777c2529fc7b4d7572dabff64cc07268f2c5 and subsequent benchmark at 609ca22d9041886d2bee3fef882037c0d11a1fa4
retrieved: 2026-11-28
verified: 2026-11-28
valid_for: released MCP behavior in v0.11.0 and the separately dated upstream search comparison
temporal_status: version-bound
recommendation: review
pritha_fit: watch
memory_domain: agent-building-knowledge
memory_domains: [agent-building-knowledge]
subject:
  kind: tool
  id: fff-repository-search
privacy: public
retention: durable
review_status: reviewed
confidence: medium
---

# fff for repeated searches in a coding session

**Include fff as a reference for agents that search the same checkout repeatedly. Pritha adoption status is `watch`.** The promising case is tracing a symbol from a filename to its declaration and callers while code is changing. A local comparison would be needed to choose fff for a specific agent.

## What the release provides

fff is a Rust file-search library with a Neovim picker, language bindings and a local MCP server. In v0.11.0, `find_files` ranks paths, `grep` searches contents, and `multi_grep` returns matches for any of several literal patterns. Path ranking can use recent and frequent access. A resident index and filesystem watcher let successive requests share work. The project license is MIT and requires retaining the copyright and permission notice when distributing copies or substantial portions. [Release and supported artifacts](https://github.com/dmtrKovalenko/fff/releases/tag/v0.11.0) · [Search API and ranking](https://github.com/dmtrKovalenko/fff/blob/95fd777c2529fc7b4d7572dabff64cc07268f2c5/README.md#L873-L897) · [License](https://github.com/dmtrKovalenko/fff/blob/95fd777c2529fc7b4d7572dabff64cc07268f2c5/LICENSE)

Two details affect agent use. After an exact miss, `grep` can retry a shorter query or label fuzzy hits as suggestions. An agent citing a definition should open the returned file and verify the spelling. Also, the MCP server resolves a nested starting directory to the enclosing Git worktree. It writes a session log and checks GitHub for updates at startup by default. For an offline evaluation, use a disposable, fully readable test worktree, a private log destination and `--no-update-check`. [Search fallback](https://github.com/dmtrKovalenko/fff/blob/95fd777c2529fc7b4d7572dabff64cc07268f2c5/crates/fff-mcp/src/server.rs#L294-L365) · [Log and network options](https://github.com/dmtrKovalenko/fff/blob/95fd777c2529fc7b4d7572dabff64cc07268f2c5/crates/fff-mcp/src/main.rs#L132-L145) · [Worktree discovery and watcher](https://github.com/dmtrKovalenko/fff/blob/95fd777c2529fc7b4d7572dabff64cc07268f2c5/crates/fff-mcp/src/main.rs#L301-L375)

## What the benchmark measured

On October 19, after the September 21 release, the maintainers published results for six held-out tasks in a small repository. Both models found all six expected answers with each tool. The comparison starts with a warm fff index, excludes startup and indexing, and counts cached input in the token totals. The larger repository had no separate held-out run. [Published methods and measurements](https://github.com/dmtrKovalenko/fff/blob/609ca22d9041886d2bee3fef882037c0d11a1fa4/README.md#L51-L64)

| Model | Shell time | fff time | Shell tokens | fff tokens |
| --- | ---: | ---: | ---: | ---: |
| Opus 5.5 | 10.7 s | 9.0 s | 58.3k | 49.2k |
| GPT-6 Astra | 8.1 s | 9.0 s | 43.9k | 49.3k |

The direction changes with the model. Pritha has no measured time or token saving from fff on its own tasks.

## Fit with existing Pritha knowledge

| Task | Tool and reason |
| --- | --- |
| Locate a known string or declaration once | `rg -n -F` searches a specified file or tree directly. In Pritha revision `4435bed`, exact search located the declaration of `resolvePrithaStateRoot` in `scripts/lib/paths.mjs` at line 40. |
| Explore unfamiliar paths and related symbols across several calls | fff can rank a partial filename, recover from a typo and reuse the index. The costs are startup, RAM, a platform-specific binary and a process to supervise. An editor can embed the SDK. A coding agent can use a scoped MCP adapter. |
| Find an accepted Pritha decision or standard | Curated SQLite FTS v2 searches eligible documents by memory domain and returns section, source and status. It is the appropriate comparison for questions about accepted knowledge. [Retrieval decision](../05_decisions/2026-10-21-curated-retrieval-promotion.md) |

This **refines** the integration-selection guidance with a concrete reason to consider a persistent tool. It **confirms** the existing scope of curated memory retrieval. [Tool-selection standard](../04_standards/agent-tool-integration-selection.md) · [MCP connector lifecycle](../04_standards/agent-mcp-connector-lifecycle.md)

## Decision and evidence needed for use

Programming and agent relevance are high (5/5 each). Typo recovery is useful for developer experience (4/5). Practicality and expected leverage for Pritha are moderate (3/5 each). Evidence for local benefit is limited (2/5). The main operational risk (3/5) is exposing more of the worktree than intended. Adapting an agent also adds native binary updates and maintenance of its MCP configuration.

Revisit when a coding agent spends measurable time on repeated repository searches. On one public fixture, compare a cold lookup and a warm sequence against `rg --files` and `rg -n -F`. Include a misspelled declaration, an absent symbol, a rename and an ignored file. Record correct file and line, elapsed time to the verified answer, tool calls, tokens and peak memory. A reason to adopt would be a repeatable end-to-end gain with correct answers and zero out-of-scope results. Recheck the pin, permissions and license for the component a future contract actually selects.
