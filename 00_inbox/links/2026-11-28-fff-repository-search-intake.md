---
id: 2026-11-28-fff-repository-search-intake
type: intake
status: processed
created: 2026-11-28
updated: 2026-11-28
topics: [code-search, coding-agents, local-first, mcp-tools]
tools: [fff, ripgrep, MCP]
source_type: document
source_class: document
ingested_at: 2026-11-28T12:01:15Z
processed_at: 2026-11-28T12:02:15Z
retention_status: source-purged
usefulness: high
evidence_quality: medium
anonymous_source_id: source-65fbcf44-e5ed-4d1d-a3b6-ceacd37683c9
sources: [source-65fbcf44-e5ed-4d1d-a3b6-ceacd37683c9]
related:
  signals: [01_sources/signals/2026-11-28-fff-repository-search-signal.md]
  assessments: [03_reviews/2026-11-28-fff-repository-search-assessment.md]
supersedes: []
superseded_by: []
memory_domain: source-material
subject:
  kind: intake
  id: fff-repository-search
privacy: public
retention: source-purged
review_status: processed
confidence: medium
---

# Repeated file search in a coding session

An agent tracing a change may search the same checkout for a filename, a declaration and several call sites. A local search tool could reuse one index across those requests. The initial question was whether fff saves enough time or context to justify building that index.

The review checked how the MCP server chooses its search root, what it returns after an exact miss, and which costs the published benchmark includes. The [assessment](../../03_reviews/2026-11-28-fff-repository-search-assessment.md) records the release, evidence and decision for Pritha.
