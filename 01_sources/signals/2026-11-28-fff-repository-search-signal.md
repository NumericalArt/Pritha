---
id: 2026-11-28-fff-repository-search-signal
type: signal
status: refined
created: 2026-11-28
updated: 2026-11-28
topics: [code-search, coding-agents, fuzzy-search, mcp-tools, evaluation]
tools: [fff, fff-mcp, ripgrep]
sources: [source-65fbcf44-e5ed-4d1d-a3b6-ceacd37683c9]
related:
  intakes: [00_inbox/links/2026-11-28-fff-repository-search-intake.md]
  assessments: [03_reviews/2026-11-28-fff-repository-search-assessment.md]
  standards: [04_standards/agent-tool-integration-selection.md]
generated_from: [00_inbox/links/2026-11-28-fff-repository-search-intake.md]
signal_quality: high
extraction_mode: codex-assisted
refinement_status: codex-refined
harness: 07_workflows/prompts/signal-extraction-harness.md
source_class: document
anonymous_source_id: source-65fbcf44-e5ed-4d1d-a3b6-ceacd37683c9
processed_at: 2026-11-28
retention_status: source-purged
usefulness: high
evidence_quality: medium
supersedes: []
superseded_by: []
memory_domain: source-material
memory_domains: [source-material, agent-building-knowledge]
subject:
  kind: signal
  id: fff-repository-search
privacy: public
retention: source-purged
review_status: reviewed
confidence: high
---

# Reusing a repository index across agent searches

## Core signal

An editor or coding agent can pay the cost of indexing a worktree once, then reuse it while tracing a feature across files. The useful unit of comparison is the time from starting the session to finding the correct source line.

## Technical details

fff v0.11.0 offers fuzzy path lookup, content search and a batched search for any of several literals. Its MCP server can suggest near matches after an exact miss. A watcher picks up edits while the process is running.

## Agent design implications

An approximate result can guide the next file read. Check the actual spelling and surrounding code before citing a declaration or changing a call site. A nested launch directory can resolve to the enclosing Git worktree, so give a search process a worktree it is allowed to read in full.

## Candidate rules

Compare a single cold lookup and a series of warm lookups with the existing shell tools. Score whether each answer reaches the expected file and line, including after a rename or when the requested symbol is absent.

## Noise removed

The project-wide speed claim was narrowed to the workload and two models in the published comparison.

## Verification required

The time saved per session, token use and peak memory on a Pritha coding task remain open.

## Codex refinement notes

Release source establishes search and startup behavior. The maintainers published their six-task comparison after that release.

## Source links

The [assessment](../../03_reviews/2026-11-28-fff-repository-search-assessment.md) links the versioned evidence and the Pritha search baseline.
