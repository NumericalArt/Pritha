---
id: child-container-placement-and-updates
type: brief
status: draft
created: 2026-12-17
updated: 2026-12-17
topics: [child-agents, runtime-placement, containers, software-updates]
tools: [Pritha, Docker]
sources:
  - https://docs.docker.com/engine/security/
  - https://github.com/NumericalArt/Pritha/blob/v0.2.1/scripts/lib/provider-sandbox.mjs
related:
  standards: [04_standards/agent-runtime-placement.md]
  decisions: [05_decisions/2026-08-19-instance-local-child-agent-ownership.md]
supersedes: []
superseded_by: []
freshness_status: current
source_published: 2026-12-17
source_updated: 2026-12-17
source_version: Pritha v0.2.1 placement review
retrieved: 2026-12-17
verified: 2026-12-17
valid_for: future child-container and update implementation
temporal_status: version-bound
memory_domain: agent-building-knowledge
memory_domains: [agent-building-knowledge, pritha-self]
subject: {kind: brief, id: child-container-placement-and-updates}
privacy: public
retention: durable
review_status: draft
confidence: medium
---

# Planned child placement and updates

## Operator choices

Settings should offer one default, **Where to run new agents**. Creation should offer one field with three choices: **Use default**, **Together with Pritha**, and **In a separate container**. Persist the requested choice and the effective placement at creation. Changing the default applies to subsequent agents. Moving a running agent requires a separate migration action that preserves its identity, files, state and volumes and verifies them before retiring its previous runtime.

Pritha's own application update and each child's software update have independent versions and actions. Updating Pritha must preserve installed child projects and their data. Design each child's update and rollback around its own artifact and explicit user choice.

## Runtime work

Provide a container image for the web edition of Pritha. Shared placement should support agents in the parent environment, including when Pritha runs in a container. Dedicated placement should work with a desktop, source or containerized parent. Give Docker control to a separate management component with a narrow, instance-scoped API. Keep the engine socket out of Pritha's web process and child containers. If Docker is unavailable, the agent card should explain the reason, retain the requested placement and allow a retry. [Docker Engine security](https://docs.docker.com/engine/security/)

Tool-enabled work on Linux needs a supported sandbox with verified filesystem and network isolation. The provider executor inspected in v0.2.1 requires the macOS sandbox. [Versioned provider executor](https://github.com/NumericalArt/Pritha/blob/v0.2.1/scripts/lib/provider-sandbox.mjs#L12-L20)

## Verification still due

The v0.2.1 review covered eight placement and local execution tests. A real container launch remains pending. Exercise both placements, Docker unavailability and recovery, Linux tool use and a data-preserving move and rollback on a real engine before advertising support.
