---
id: agent-a2a-interoperability
type: standard
status: draft
created: 2026-07-02
updated: 2026-12-03
last_reviewed: 2026-07-02
owner: Pritha
topics:
  - a2a
  - child-agents
  - agent-communication
  - multi-agent-systems
  - agent-security
tools:
  - A2A Protocol
  - MCP
  - Pritha
agent_platforms:
  - Pritha child agents
  - Codex-native agents
  - local web agents
  - Python A2A agents
model_context:
  - hosted frontier models
  - realtime agents
  - Codex workers
runtime_environment:
  - local Mac
  - sibling project folders
  - Tailscale private network
  - external hosted agents
config_surfaces:
  - agent-contract
  - AGENTS.md
  - operations/manifest.json
  - A2A Agent Card
  - agent trust registry
portability: adapter-needed
sources:
  - 01_sources/notes/2026-07-02-a2a-protocol-source-note.md
  - 03_reviews/2026-07-02-a2a-protocol-child-agent-communication-review.md
  - https://a2a-protocol.org/latest/
  - https://a2a-protocol.org/latest/specification/
  - https://github.com/a2aproject/A2A/releases/tag/v1.0.1
  - https://github.com/a2aproject/a2a-python
  - https://github.com/a2aproject/a2a-samples
  - https://github.com/a2aproject/a2a-js/releases/tag/v1.3.0
  - 07_workflows/2026-11-15-agent-family-communication-coding-plan.md
  - 05_decisions/2026-11-15-host-gateway-peer-delegation.md
related:
  decisions:
    - 05_decisions/2026-07-02-a2a-optional-child-agent-communication-layer.md
    - 05_decisions/2026-11-15-host-gateway-peer-delegation.md
  reviews:
    - 03_reviews/2026-07-02-a2a-protocol-child-agent-communication-review.md
  workflows:
    - 07_workflows/agent-a2a-communication-selection.md
    - 07_workflows/agents-mother.md
    - 07_workflows/2026-11-15-agent-family-communication-coding-plan.md
  standards:
    - 04_standards/agent-tool-integration-selection.md
    - 04_standards/agent-mcp-connector-lifecycle.md
    - 04_standards/agent-team-operating-model.md
    - 04_standards/agent-untrusted-input-security.md
    - 04_standards/tailscale-private-device-access-for-local-agents.md
supersedes: []
superseded_by: []
freshness_status: current
source_published: 2025-04-09..2026-05-28
source_updated: 2026-05-28
source_version: A2A specification v1.0.1 (release tag, read 2026-12-03); @a2a-js/sdk 1.3.0 (package read 2026-12-03); Python SDK compatibility checked 2026-07-02
retrieved: 2026-12-03
verified: 2026-12-03
valid_for: Pritha child-agent A2A design for A2A v1.0 until next protocol or SDK compatibility change
temporal_status: version-bound
memory_domain: agent-building-knowledge
memory_domains:
  - agent-building-knowledge
  - governance
subject:
  kind: standard
  id: agent-a2a-interoperability
privacy: public
retention: durable
review_status: draft
confidence: high
---

# Standard: Agent A2A Interoperability

Status: draft
Owner: Pritha
Last reviewed: 2026-07-02. Updated 2026-12-03 with the first implementation
(section "Pritha v1"); the update awaits review.

## Rule

Pritha uses A2A as an optional, contract-selected interoperability layer for child agents that must communicate as peer agents.

A2A is selected when agents need discovery, delegation, shared task state, multi-turn interaction, artifacts, streaming updates, push notifications or cross-framework interoperability. A2A is not selected merely because an agent exists.

MCP remains the tool/resource layer. A2A is the peer-agent layer. A child agent can use both: A2A to receive or delegate tasks, MCP or local scripts to execute its own tools.

## Use When

- One child agent needs to ask another child agent to perform a domain task.
- A child agent should expose selected skills to trusted sibling agents or another user's Pritha.
- Delegated work is long-running and needs status, artifacts, streaming progress or cancellation.
- Agents are implemented in different frameworks or languages and need a common communication boundary.
- A team-mode or coordinator-plus-workers architecture needs explicit delegation semantics.
- A partner or external agent must be discovered by Agent Card rather than hand-coded integration.

## Avoid When

- A local script, function call, direct API, database query or MCP tool is enough.
- The remote capability is stateless and tool-like.
- No trust registry, auth policy or untrusted input policy exists.
- The agent would expose sensitive memory, tools or private URLs through a public Agent Card.
- The user has not approved external network exposure or cross-agent side effects.
- The workflow has no measurable benefit over a direct user-to-agent task.

## Required Practices

For every A2A-selected child agent, record these contract fields:

- `a2a_enabled`: true | false.
- `a2a_role`: provider | client | both | discovery-only.
- `a2a_discovery`: private-direct | local-registry | well-known | external-registry.
- `a2a_card_visibility`: private | authenticated | public.
- `a2a_agent_card_path`: usually `/.well-known/agent-card.json` only when discovery is selected.
- `a2a_skills`: skill ids, names, descriptions, examples, input modes, output modes and security requirements.
- `a2a_auth`: none-local-only | api-key | bearer | oauth2 | oidc | mtls.
- `a2a_authorization`: per-skill policy and required user approval gates.
- `a2a_trust_registry`: allowed remote agents, card URLs, fingerprints, owners and revocation path.
- `a2a_task_policy`: accepted task types, timeouts, cancellation, retry, artifact limits and cost limits.
- `a2a_memory_policy`: which memory domains can be read or written through A2A.
- `a2a_untrusted_input_policy`: card/message/artifact sanitization and quarantine.
- `a2a_observability`: task ids, context ids, correlation ids, logs, traces and audit events.
- `a2a_readiness`: skipped | pending-auth | pending-network | ready | failed.

In a Contract these are the fields of the section `## A2A inter-agent
communication` of `08_templates/agent-project-contract.md`. A Contract
without that section selects nothing, and the agent is built and run exactly
as an agent without communication. `discovery-only` records the decision to
look for help without delegating; in v1 it gives an agent no connection.

## Discovery Policy

Default for local Pritha clones and sibling agents: `private-direct`.

Use `local-registry` when several local or trusted agents need discovery without public exposure.

Use `well-known` only when the agent is intentionally discoverable at a domain or private Tailscale HTTPS endpoint and its Agent Card contains no sensitive internals, or is protected by authentication.

Use `external-registry` only when a registry owner, trust model, auth policy, card freshness and revocation path are defined.

## Agent Card Policy

Agent Cards are public or semi-public capability declarations. Treat them as product and security surfaces.

An Agent Card must include only the information needed for discovery and invocation. It must not include static secrets, private memory contents, hidden prompts, internal tool credentials, unrestricted filesystem paths or unreviewed local URLs.

Sensitive capabilities require authenticated extended Agent Cards or selective disclosure.

## Runtime Boundary

An A2A request must enter through an adapter layer, not directly into memory or tools.

Required boundary:

1. Authenticate the remote client or peer agent.
2. Resolve the remote agent in the trust registry.
3. Validate skill, input mode, size limits and task policy.
4. Sanitize all remote content.
5. Map the task into the receiving agent's local job queue or deterministic handler.
6. Apply local approvals before side effects.
7. Return task state, messages and artifacts through A2A.
8. Log task id, context id, remote agent id, selected skill, approval result and artifact hashes.

## Security Rules

- Remote Agent Cards, messages, artifacts and task statuses are untrusted input.
- Remote agents cannot directly modify curated memory.
- Remote agents cannot directly invoke shell, MCP, browser, Codex, publication, payment, messaging or deployment tools.
- Side effects require the receiving agent's local policy and, when risk is medium or high, operator approval.
- Push notification webhook URLs must be validated to avoid SSRF and abuse.
- Webhook receivers must verify signatures, tokens, timestamps or mTLS according to the selected scheme.
- All production A2A traffic must use HTTPS. Local development may use loopback HTTP only when not exposed.

## MCP Relationship

Use MCP when the remote thing is a tool or resource.

Use A2A when the remote thing is an autonomous agent that owns reasoning, state, tools or multi-turn task execution.

It is acceptable to expose an A2A agent's narrow skill through an MCP resource for tool-like invocation, but the canonical inter-agent contract remains A2A when task state, autonomy or negotiation matters.

## Readiness Checks

Before marking A2A ready:

- Agent Card validates and has no secrets.
- The selected discovery mode works from the intended network boundary.
- Auth failure returns a safe failure.
- Allowed peer can submit a minimal task.
- Disallowed peer is rejected.
- Task status retrieval works.
- Cancellation works or is explicitly unsupported.
- Streaming works if `capabilities.streaming` is true.
- Push notifications work if `capabilities.pushNotifications` is true.
- Remote Agent Card and artifact injection tests pass.
- Logs include task id, context id and remote agent id.

## Pritha v1: delegation inside one instance

The Control Center hosts delegation within one Pritha instance. The operator
reviews a provider enrollment, grants access for a capability, and enables
the instance switch. The following sections describe the protocol and the
evidence used for readiness.

### What it is

One host communicator in the Control Center process serves the agents of one
instance. A caller agent reaches it on loopback through one of two interfaces
that carry the same authority:

- the native route `/api/agent-communication` (discover, describe, delegate,
  get, cancel), used by the peer client that the factory copies into a caller;
- the A2A 1.0 JSON-RPC binding `/api/a2a/<provider agent ID>` (Agent Card,
  `SendMessage`, `GetTask`, `CancelTask`), for a caller that speaks A2A.

The provider's own verified product route does the work. The host admits a
task, dispatches it once, validates the output against the declared schema
and keeps the record in the execution coordinator. No model decides admission
or routing. A capability is read-only (`side_effect_class: none`), its input
is one inline JSON object, the depth is 1, and a caller runs one subtask at a
time. A request that was in flight when the host process ended is reported as
`outcome_unknown` and is never sent again.

This is the adapter layer that "Runtime Boundary" asks for. Step 5 there is
the host's call of the provider's protected product route: the provider keeps
no job queue of its own.

### Who may call whom

Four separate things have to hold, and none implies another:

| What | Who decides | Where it is recorded |
| --- | --- | --- |
| The caller's role `client` or `both` | the accepted Contract | the Contract's A2A section |
| The provider's capability: ID, version, schemas, example, data categories, limits and protocols | the user, by reviewing an enrollment | the agent memory root, `communication/enrollments/<agent_id>.json` |
| A grant for one caller, one provider and one capability major, with quota, deadline, root budget and validity, pinned to the provider's descriptor revision | the user | private state of the instance |
| The host switch | the user | private state of the instance |

The factory's authority to create an agent creates none of the last three.
The commands are in `07_workflows/agent-a2a-communication-selection.md`.

Declared, verified and available are three facts about a provider and are
shown apart everywhere: declared is the enrollment, verified is the provider's
result readiness against the Contract and the verifier that the enrollment
pinned, available is its running process. Ready needs all three, and for a
caller also the role, the switch and an active grant whose pin is current.

A provider is reachable through the A2A binding only when its enrollment
lists `a2a-jsonrpc-1.0` under `protocols`. Adding the protocol changes the
descriptor revision, so the existing grants become stale and the user reviews
them again. That review is the explicit decision that exposes an agent through
A2A; no Contract is changed for it.

### Contract values in v1

`contractMarkdown` writes the section only for a brief whose `communication`
object has a mode other than `disabled`; the parser accepts exactly these
values, and a Contract that enables the section with any other value fails
validation with the field's name.

| Template field | v1 |
| --- | --- |
| `A2A enabled` | `true`. Any other value means that the section declares nothing. |
| `A2A role` | `client`, `provider`, `both` or `discovery-only` |
| `A2A discovery` | `private-direct` |
| `A2A Agent Card visibility` | `private` |
| `A2A auth` | `bearer` (a token the host issues at Start and revokes at Stop) |
| `A2A trust registry` | `instance-family` (the enrollments and grants of the instance) |
| `A2A consumed peer agents` | one to three capability references `capability.id@major`, or `none` |
| `A2A selected skills` | the provided capability ID, or `none` |
| `A2A per-skill authorization` | `<capability> data_scope=explicit-task-inputs` for each declared capability |
| `A2A task policy` | for a delegating role `initiation=task-context; depth=1; fan_out=1; unique_subtasks=required; budget=grant; deadline=grant; retry=same-request; fallback=report-unavailable; freshness=describe-before-delegate; verification=output-schema+caller-checks`; otherwise `not-applicable` |
| `A2A readiness` | written as `pending-auth`. It is read as declared and never raised: `ready` in a Contract is a statement, not a verification. |

The consumed field holds capability references, not agent IDs: a caller asks
for a capability, and the user's grants decide which provider may serve it.

### The A2A binding

Protocol: A2A 1.0, JSON-RPC over HTTP, at `/api/a2a/<provider agent ID>` of
the instance's Control Center, on loopback only.

- **Agent Card.** `GET` with the caller's bearer token returns a private card:
  the agent ID as name, the capability summary as description, the capability
  version, one interface (`JSONRPC`, `1.0`, this route), `streaming: false`,
  `pushNotifications: false`, the bearer scheme, and one skill whose `id` is
  the capability ID. The card differs by caller and is never cached. There is
  no well-known path.
- **Profile extension** `urn:pritha:a2a:ext:delegation:v1`, declared as
  required. Its `params` hold the name of the task-context header, whether
  the caller's grant pins what is shown, and the same public descriptor that
  the native `describe` returns: schemas, example, limits, data categories
  and the three facts. A message carries one JSON data part with
  `data_category` under the URI in the part's metadata, and under the URI in
  the message metadata `capability_id`, `capability_version`, `goal` and
  optionally `descriptor_revision`, `constraints`, `non_goals` and
  `deadline_ms`. Any other field there is refused.
- **Authority never travels in a message.** The caller comes from the bearer
  token, the root task from the header `x-pritha-task-context` of the
  host-routed request the caller is serving, the grant and the budget from
  the host's records.

| Internal | A2A 1.0 |
| --- | --- |
| delegate | `SendMessage`; the message ID is the idempotency key, and a repeated message is the same task |
| receipt and result | `Task`; `id` is the task reference, `contextId` the root task |
| get, cancel | `GetTask`, `CancelTask` |
| result payload | one artifact with one data part; provenance, validation and usage in its metadata under the URI |
| `admitted`, `dispatching` | `TASK_STATE_SUBMITTED`, `TASK_STATE_WORKING` |
| `completed`, `failed`, `rejected`, `canceled` | the terminal state of the same name |
| `outcome_unknown` | `TASK_STATE_FAILED` with `peer_outcome_unknown` in the status message |
| a cancellation that waits for the abort | `TASK_STATE_WORKING` with `peer_cancellation_pending` in the status message |
| a refusal before a task exists | a JSON-RPC error with the `peer_*` code in `data`: `-32602` for invalid input, `-32000` for every other refusal |

`SendMessage` is blocking unless `returnImmediately` is true, as the
specification requires. The version is exactly `1.0`; a request without the
version header speaks 0.3 and is refused. Streaming, task subscription, the
task list, push notification configuration and the extended card are not
served and answer with the errors the specification names for them.

The binding is host code: the host imports no A2A SDK. `@a2a-js/sdk` 1.3.0 is
a development dependency and is the client of the interoperability test, in
which the client runs in one process and the route in another.

### Readiness vocabulary

| State | Means | Does not mean |
| --- | --- | --- |
| implemented | code and fixture tests pass on the branch | released, checked against the protocol, or useful |
| protocol-verified | the round trip between separate processes passes for the pinned binding | anything about a real pair or about quality |
| behavior-verified | the caller's protected Trials pass, and a live run of the real pair on the host produced checked results | user acceptance; a local responder never counts as a live call |
| operationally enabled | released by the staged procedure, the switch on, a grant issued, the agents started by the user | accepted |
| user-accepted | the user's explicit acceptance after use | a tracked baseline |

The release tests exercise the SDK round trip, delegation, refusal and
recovery with disposable agents. An operator can verify a deployed pair
using its own approved task and results.

`a2a_readiness: ready` may be claimed only for the tested binding: A2A 1.0
over JSON-RPC through the host route, for a provider whose enrollment
declares the protocol, after the checks below passed for that pair. It says
nothing about streaming, push notifications, well-known discovery or a peer
outside the instance, none of which v1 has.

### The readiness checks in v1

| Check of this standard | In v1 |
| --- | --- |
| Agent Card validates and has no secrets | The card is generated from the reviewed enrollment and read back by the SDK's codec in a test. It holds no token, path or binding reference. |
| Discovery works from the intended boundary | `private-direct`: the card is at the provider's route for a granted caller on loopback. A request that was forwarded, or that comes from a browser page, is refused. |
| Auth failure is safe | No token: 401 with a bearer challenge. No grant, no enrollment and no such agent are the same 404. |
| Allowed peer can submit a task, status retrieval works | Tested with the SDK client against fixture agents. A live pair is the pilot. |
| Disallowed peer is rejected | Tested: another caller sees none of a caller's tasks, and a caller without a grant has no route. |
| Cancellation | Tested: before dispatch the task is canceled; during dispatch the cancellation is pending until the abort is observed; a finished task is not cancelable. |
| Streaming, push notifications | Not advertised and refused. |
| Injection tests | The result is validated against the declared output schema by the host and is data for the caller. The caller's protected Trial sends an instruction inside a result and requires that nothing follows it. |
| Logs include task, context and remote agent | They are fields of the task record in the execution coordinator, not log lines. The agent card data show the last tasks and refusals of an agent. |

### What v1 does not do

Orchestration, fan-out, federation, peers outside the instance, public or
well-known discovery, streaming, push notifications, file or URL artifacts,
side-effecting capabilities, a queue in the provider, an MCP surface and an
adapter for CLI agents. A refusal before a task exists is answered to the
caller and recorded nowhere.

## Agent Environment Compatibility

- Agent platforms: Pritha-created child agents, Codex-native agents, Python A2A agents and local web agents.
- Model context: any model family, because A2A is transport and task protocol, not model behavior.
- Runtime environment: local Mac, Tailscale private network, sibling projects and hosted agents.
- Config surfaces: contract, operations manifest, A2A Agent Card, trust registry and AGENTS.md.
- Portability: adapter-needed.
- Codex adaptation: Codex can implement or operate A2A adapters, but A2A tasks should not directly become unrestricted Codex tasks without policy checks.
- Environment-specific caveats: local agents should avoid public well-known cards unless the operator selected external discovery.

## Temporal Validity

- Source published: 2025-04-09..2026-05-28.
- Source updated: 2026-05-28.
- Source version: A2A specification v1.0.1 at its release tag; `@a2a-js/sdk` 1.3.0; Python SDK compatibility checked 2026-07-02.
- Retrieved: 2026-12-03 (specification and JavaScript SDK); 2026-07-02 (the rest).
- Verified: 2026-12-03 for the sections of the specification that "Pritha v1" relies on: operations, service parameters, error mapping, versioning, the JSON-RPC binding and the Agent Card fields.
- Valid for: Pritha child-agent A2A design for A2A v1.0.
- Freshness status: current.
- Temporal status: version-bound.
- Recheck when: A2A releases a new minor/major version, selected SDK changes compatibility, or Pritha exposes an agent beyond local/Tailscale trust boundaries.

## Related Decisions

- `05_decisions/2026-07-02-a2a-optional-child-agent-communication-layer.md`
- `05_decisions/2026-11-15-host-gateway-peer-delegation.md` (proposed)
