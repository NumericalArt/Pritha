---
id: 2026-11-15-host-gateway-peer-delegation
type: decision
status: proposed
created: 2026-11-15
updated: 2026-12-17
topics: [agent-family, agent-communication, delegation, capability-discovery, a2a, execution-ownership]
tools: [Pritha, A2A Protocol, Node.js, SQLite]
sources:
  - 07_workflows/2026-11-15-agent-family-communication-coding-plan.md
  - 02_briefs/2026-11-11-pritha-family-communication-architecture.md
  - 03_reviews/2026-11-11-agent-family-communication-assessment.md
  - scripts/lib/execution-coordinator.mjs
  - scripts/lib/child-interaction.mjs
  - scripts/lib/child-model-broker.mjs
  - 04_standards/agent-a2a-interoperability.md
related:
  decisions:
    - 05_decisions/2026-07-02-a2a-optional-child-agent-communication-layer.md
    - 05_decisions/2026-11-13-model-led-local-agent-creation.md
    - 05_decisions/2026-09-08-task-chat-execution-coordination.md
  workflows:
    - 07_workflows/2026-11-15-agent-family-communication-coding-plan.md
    - 07_workflows/agent-a2a-communication-selection.md
    - 07_workflows/agents-mother.md
  standards:
    - 04_standards/agent-a2a-interoperability.md
    - 04_standards/agent-untrusted-input-security.md
supersedes: []
superseded_by: []
source_published: 2026-11-15
source_updated: 2026-12-03
source_version: coding plan v1 with the records of steps S0-S15; A2A specification v1.0.1; @a2a-js/sdk 1.3.0; branch claude/family-communication-pilot at 693aec7
retrieved: 2026-11-15
verified: pending
valid_for: the first family-communication pilot on one Pritha instance
temporal_status: version-bound
review_date: 2027-02-15
memory_domain: governance
memory_domains: [governance, pritha-self, agent-building-knowledge]
subject:
  kind: decision
  id: host-gateway-peer-delegation
privacy: public
retention: durable
review_status: proposed
confidence: medium
---

# Decision: host gateway for peer delegation between local agents

On 2026-12-17 the user approved integrating the tested pilot into Pritha's
working branch. The December 3 assessment below records the earlier branch
state. Production rollout, enrollment of a real pair and its access grants
each follow their own workflow.

In an isolated instance, two factory-built API agents passed their protected
Trials and started through the compiled Control Center. On three different
inputs the caller discovered the specialist, delegated the summary and returned
the same two bullets obtained from a direct specialist call. Revoking the grant
made the next request return the caller's declared HTTP 503 fallback. The
caller also had a separate shared dictionary grant. Both agents stopped
through their cards.

## Context

The accepted 2026-07-02 decision makes A2A an optional, Contract-selected
communication layer for child agents and defers a custom Pritha-only agent bus.
The pilot implements its first use case: one agent delegates
a read-only task to one verified specialist and keeps responsibility for its
own answer.

The agents that exist today are local API processes (`api-process-v1`). They
keep no job store. The host already owns their identity (catalog `agent_id`),
their verified product call (`requestChildProduct` from the protected
verifier), their model connection (a Start-issued scoped token) and durable
admission for Task Chat (the execution coordinator). A delegation gateway that
lives anywhere else would duplicate these.

## Decision (proposed)

1. **The communicator lives in the host.** The Control Center process exposes
   five operations to enrolled callers: discover, describe, delegate, get and
   cancel. Routing is deterministic. No model decides admission or routing.
2. **Children use a native host route.** A caller calls the host with a peer
   token issued at Start and revoked at Stop, the way it already calls the
   model connection. This route is the admission surface of one host. It is
   not an agent bus: it does not relay between hosts, queue work or let one
   child address another directly.
3. **The specialist's process stays the executor.** The host calls its
   verified product path. A task is admitted only when it can be dispatched
   immediately, so the host never keeps a second queue.
4. **Durable records use the existing coordinator.** Tasks and per-root budgets
   are coordinator intents; execution ownership is a coordinator claim. The
   schema version stays `1`. The only coordinator changes are additive.
5. **Authority comes from the host.** Grants are created only by an explicit
   user decision. Factory creation authority never creates one. Identity,
   grant, budget, depth and trace fields sent by a child are rejected.
6. **Lost work is reported, not repeated.** A request in flight when the host
   process ends becomes `outcome_unknown`. It is never resent automatically and
   its budget reservation stays charged. For this reason the first version
   allows only read-only capabilities.
7. **A2A 1.0 is the external binding.** The same internal contracts are
   projected onto A2A 1.0 over JSON-RPC (private Agent Card, SendMessage,
   GetTask, CancelTask) with one profile extension for Pritha fields. Adding the
   SDK needs its own dependency approval. A2A readiness is reported only after
   a real round trip between separate processes. An agent is reachable through
   the binding only when its user-reviewed enrollment lists the protocol.
8. **Readiness states stay separate.** Implemented, protocol-verified,
   behavior-verified, operationally enabled and user-accepted are reported
   separately. None implies another.

## State on 2026-12-03

In the words of the readiness vocabulary (decision 8):

| State | On 2026-12-03 |
| --- | --- |
| implemented | Yes, on the branch `claude/family-communication-pilot`: the native route, the directory, policy, payload store, service, admin CLI, Start and Stop, the peer client, the factory steps, the card data, removal and the A2A binding. The unit suite passes there. |
| protocol-verified | Yes, for A2A 1.0 over JSON-RPC through the host route: the client of `@a2a-js/sdk` 1.3.0 in one process and the route in another, with fixture agents. |
| behavior-verified | No. No live pair has run. Every check so far uses fixture agents or a local responder. |
| operationally enabled | No. Nothing is released; no instance has an enrollment, a grant or the switch on. |
| user-accepted | No. |

What the implementation decided inside this record's rules, for review with
it:

- **The binding is host code.** The entry check on the SDK found a JSON-RPC
  handler without Express, and a default request handler that names every new
  task itself and writes it through its own store. That handler cannot serve
  tasks the coordinator names and owns, so the host imports no SDK, and the SDK
  is a development dependency used as the client of the interoperability
  test.
- **The binding gives no authority of its own.** It takes the same peer token
  and the same task context as the native route, and admission is the same
  code. A message cannot name a caller, a grant, a budget or a provider.
- **Enrollment decides exposure through A2A** (decision 7). No Contract is
  changed for it, and a changed enrollment makes the existing grants stale.
- **The delegation choice is part of the research decision.** In a
  model-led creation the model records `implement-locally`, `shared-library`
  or `delegate` with its research decision, under the actor decided on
  2026-11-13. The choice selects a design; it creates no enrollment, no grant
  and does not touch the switch.
- **Removal ends authority.** Removing an agent archives its enrollment and
  revokes, for good, every grant that names it and its connection; a restore
  brings back the enrollment and no grant.
- **A direct request is judged by what the web server notes on it.** The
  first check for a forwarded request refused any forwarding header; the web
  server sets such headers on every request, so on a running Control Center
  the native route would have refused every caller. This was found by calling
  the built route and corrected before any release. The token remains the
  authentication; the check is the second line.

## Relationship to the 2026-07-02 decision

This record refines that decision and does not replace it. A2A remains
optional and Contract-selected. An agent without a communication selection is
built byte-for-byte as before. The native route is the internal admission
surface for agents managed by the same host. A2A remains the interoperability
layer for peers that this host does not manage.

## Consequences

- New code lives under `scripts/agent-communication/`, with a factory module,
  a hash-bound peer client for children and a new protected Trial template
  version. Existing templates and their hashes do not change.
- The coordinator gains an optional in-transaction guard for `reserveIntent`
  and a reconciliation for HTTP claims of dead owner processes.
- Private records (token hashes, grants, task contexts, payloads) live under
  `<state>/private/communication/`. Enrollments live under the agent memory
  root. Nothing private enters tracked Markdown.
- Rolling back means turning the host switch off. New delegations are refused
  and existing records stay readable.

## Alternatives considered

| Alternative | Why not now |
| --- | --- |
| A2A between every local pair from day one | Needs an unapproved dependency and adds nothing to policy or recovery for a same-host pair. |
| A job store inside every specialist | Changes every specialist and its protected files. It is needed only for long or side-effecting capabilities. |
| Task Chat runtime or factory build runs as executor | Chat turns and build runs are not product requests. |
| An LLM dispatcher, broker or framework | The first case needs none, and it would make admission depend on a model. |
| An MCP surface for callers | Callers are API processes without a tool loop. |

## Open decisions for the user

The coding plan lists D1–D6 in its section 12. Their state on 2026-12-03:

| | Decision | State |
| --- | --- | --- |
| D1 | The pilot pair and its subtask | Open. Recommended: the existing text-summarization agent as specialist and a new caller that needs a short summary. Needed before the pilot, not before a release. |
| D2 | Enrolling an existing agent as provider without a Contract revision | Open, and it needs explicit approval: the 2026-07-02 baseline lists "A2A silently added without an explicit contract decision" as a regression. As built, enrollment is the user's own reviewed command outside the Contract and changes nothing in the agent; an agent whose Contract enables the A2A section is bound by it. The alternative is a new specialist that declares `provider` in its Contract. |
| D3 | Delegation only inside a host-routed request | Built as recommended. A caller that is called directly on its port cannot delegate. |
| D4 | Grant parameters and data | The CLI's defaults are the recommendation (10 calls per 10 minutes, 60 s, 3 subtasks). Every grant is the user's own decision with its own reviewed plan. |
| D5 | The A2A SDK dependency | Approved by the user on 2026-12-03. Added as an exact development dependency, `@a2a-js/sdk` 1.3.0, which is narrower than a runtime dependency; the lockfile gained it and `jose`. |
| D6 | How the user issues a grant | Checked: no existing host approval surface fits a grant. It is the CLI. A dedicated approval card is an open product decision. |

Raised by the implementation and also open:

- **Refusals before a task exists** (no grant, quota, budget, stale evidence,
  the switch off) are answered to the caller and recorded nowhere, so no card
  can list them. Recording them would be a new store with its own bound and
  retention.
- **Rendering.** The Control Center status carries the communication data of
  an agent; no page shows them. Rendering is a separate staged-release item.
- **Release.** At the December 3 review the pilot was on a separate branch. A release follows
  `07_workflows/control-center-staged-release.md` and needs its own approval,
  and so do starting agents and paid model use for the pilot.

## Review date

2027-02-15, or earlier when the pilot finishes.
