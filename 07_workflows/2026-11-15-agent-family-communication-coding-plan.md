---
id: agent-family-communication-coding-plan-2026-11-15
type: workflow
status: draft
created: 2026-11-15
updated: 2026-12-03
topics:
  - agent-family
  - agent-communication
  - delegation
  - capability-discovery
  - a2a
  - agents-mother
tools: [Pritha, A2A Protocol, Node.js, SQLite, Next.js]
sources:
  - 02_briefs/2026-11-11-pritha-family-communication-architecture.md
  - 03_reviews/2026-11-11-agent-family-communication-assessment.md
  - 03_reviews/2026-11-11-agent-communication-source-map.md
  - 05_decisions/2026-07-02-a2a-optional-child-agent-communication-layer.md
  - 05_decisions/2026-11-13-model-led-local-agent-creation.md
  - 04_standards/agent-a2a-interoperability.md
  - https://a2a-protocol.org/latest/specification/
  - https://a2a-protocol.org/latest/topics/extensions/
  - https://github.com/a2aproject/a2a-js/releases/tag/v1.3.0
related:
  workflows:
    - 07_workflows/agents-mother.md
    - 07_workflows/agent-a2a-communication-selection.md
    - 07_workflows/control-center-staged-release.md
  standards:
    - 04_standards/agent-a2a-interoperability.md
    - 04_standards/child-agent-identity.md
    - 04_standards/agent-team-operating-model.md
    - 04_standards/agent-minimal-core-extension-surface.md
    - 04_standards/agent-result-type.md
    - 04_standards/agent-untrusted-input-security.md
  decisions:
    - 05_decisions/2026-07-02-a2a-optional-child-agent-communication-layer.md
    - 05_decisions/2026-11-13-model-led-local-agent-creation.md
  briefs:
    - 02_briefs/2026-11-11-pritha-family-communication-architecture.md
supersedes: []
superseded_by: []
source_published: 2026-11-15
source_updated: 2026-11-15
source_version: coding plan v1 against checkout f5d2711, rechecked at 947feee; A2A specification v1.0.1; @a2a-js/sdk v1.3.0
retrieved: 2026-11-15
verified: 2026-11-15
temporal_status: implementation-requires-current-code-and-sdk-evidence
valid_for: implementation of the first family-communication pilot until the decision record is accepted or replaced
memory_domain: pritha-self
memory_domains: [pritha-self, agent-building-knowledge, governance]
subject:
  kind: workflow
  id: agent-family-communication-coding-plan
privacy: public
retention: durable
review_status: draft
confidence: medium
---

# Coding plan: agent family communication (v1)

Status: proposed. This plan authorizes no implementation, dependency, service,
endpoint, credential, release or production change. Every such step below
names the decision or approval it needs.

Rechecked at `947feee` the same day: the six newer commits touch none of the
planned surfaces except an additive `capacityFull()` in the coordinator.
Checked against checkout `f5d2711` on 2026-11-15. Statements of the form
"exists" were verified in that checkout. Everything else is a proposal.

## 1. Result and MVP boundaries

The MVP proves one scenario: **an agent delegates a narrow, read-only task to
an existing verified specialist, gets a verifiable result or a typed error, and
keeps responsibility for its own answer.**

In scope:

- one Pritha instance; explicitly enrolled participants; private discovery;
- caller and specialist are local API process agents (`api-process-v1`);
- delegation only inside a host-issued task context; depth 1; one concurrent
  subtask per caller; the specialist never delegates further;
- read-only capability (`side_effect_class: none`), inline JSON input only;
- a deterministic host communicator: discover, describe, delegate, get, cancel;
- durable admission, idempotency, reconciliation and a per-root budget in the
  existing execution coordinator;
- factory support for creating a caller and declaring a provider;
- an A2A 1.0 JSON-RPC binding with a real round-trip test, gated on a
  separate dependency approval.

Out of scope for the MVP: orchestration, fan-out, swarm, federation, public or
well-known discovery, streaming and push notifications, file or URL artifacts,
handoff, background goals, an MCP surface, and an on-demand CLI adapter.

## 2. Confirmed map of the current implementation

| Area | What exists in `f5d2711` | Limitation that matters here |
| --- | --- | --- |
| A2A decision and standard | Accepted decision (2026-07-02): A2A is optional and selected by the Contract. Draft standard and draft selection workflow list 14 `a2a_*` fields. | Nothing executes them. |
| Contract template | `08_templates/agent-project-contract.md` has an `## A2A inter-agent communication` section. | Model-led Contracts are rendered by `contractMarkdown` in `scripts/agents-mother/index.mjs`, which has **no A2A section**. `contractData`/`validateContract` in `contract.mjs` do not parse it. Generated Contracts of the instance have no A2A lines. |
| A2A code | None in `scripts/`, `interfaces/`, `tests/`. | No SDK, route, card, client or tests. |
| Root package | `package.json`: no dependencies, no lockfile, `engines.node >=20`. | A protocol SDK can only be added where dependencies already exist. |
| Control Center package | Dependencies with a lockfile (`ajv`, `zod`, `undici`, `next`, …), `engines.node >=22.13.0`. | The only reasonable home for an SDK. |
| Catalog and identity | `readAgentCatalog`, `findCatalogAgent` (`identity.mjs`): authored `agent_id`, `instanceKey`, `identityStatus: identified/legacy/conflict`, artifacts with frontmatter. | No capability concept. Conflicts already block automatic use. |
| Verified product call | `childInteractionDefinition` + `requestChildProduct` (`scripts/lib/child-interaction.mjs`). The host reads the path and examples from the protected verifier `verification/product.mjs` (provenance `host-template:api-cli-product-v2`, hash pinned in the approved Outcome), checks `/health` `instance_id` against `.state/service.pid.json`, loopback only, input ≤ 16 KB, output ≤ 64 KB, 185 s timeout. Used by `runAgentInteraction` behind `/api/agents/[id]/interact`. | One POST path per agent; no task identity, no idempotency, no attribution. |
| Agent → host channel | `child-model-broker.mjs`: Start issues a random agent-scoped token bound to Contract hash, project and model; Stop and failed Start revoke it. Per-request `requestId` dedupe, one in-flight request, 30/min, per-agent usage totals. Route `/api/child-model`. Env `PRITHA_CHILD_MODEL_URL`, `PRITHA_CHILD_MODEL_TOKEN`. | Usage is per agent, not per request origin. |
| Start/Stop | `server.ts` issues/revokes the model connection around `executeStructuredAgentCommand`, with a restricted environment for scoped children. | Natural place to issue/revoke a peer token. |
| Durable admission and ownership | `ExecutionCoordinator` (`scripts/lib/execution-coordinator.mjs`): SQLite (WAL, `synchronous=FULL`) at `<state>/execution/execution.sqlite`, schema `1`. `reserveIntent(key, hash, value, {limit})` returns the existing intent for the same key and hash, throws `idempotency_conflict` for a different hash, and enforces atomic per-kind/per-scope limits. `updateIntent(..., expectedRevision)`. `claim()` with generation, drain refusal (`execution_draining`), `reconcileRelease`, `reconcileVoiceHttpRequests` for HTTP work whose owner process died. `executionLifecycleStatus().active` counts non-metadata claims and gates releases. | `transaction()` is not re-entrant, so two reservations cannot be combined today. No budget table. |
| Runtime tasks | `ProviderTaskRuntime` serves Task Chat turns; `task-delivery.mjs` serves factory build runs. | Neither is the executor of a product request to an API agent. Not reused for peer tasks. |
| Budgets | `FactoryBudget` (factory conversations), model-led `count-reserved` rule for builds. | No runtime budget for product requests. Not reused; only its "unknown usage is never zero" principle. |
| Factory proposal | `factory_propose` brief schema (`provider-factory-tools.mjs`), `validateProductProposal`/`compileProductProposal` (`factory-product-proposal.mjs`), protected product Trial template with a local model responder (`product-trial.mjs.tmpl`). | No peer fields, no peer responder. |
| Scaffold | `scaffoldCapability` (`capabilities.mjs`) gates adapters; `withChildProvider` (`provider.mjs`) adds hash-bound model client files only when selected. | Pattern to follow for an optional peer client. The five sources in `child-model-sources.mjs` are hash-bound into every verifier and must not change. |
| Removal | `planAgentRemoval`/`applyAgentRemoval` move a factory child into `archive/agents/`, rebuild the registry; `restore` reverses it. | Does not know about grants or enrollments. |
| Paths | `resolvePrithaStateRoot`, `resolvePrithaAgentMemoryRoot` (`<state>/agents`), `resolvePrithaStatePathFrom(..., 'private', ...)`, `privateStateFile` (refuses symlinks and foreign roots). Existing private namespaces: `child-model`, `agents-mother`, `state-migration`. | New namespace `private/communication` fits the convention. |
| CLI | `node scripts/pritha.mjs <command>` loads the runtime env and dispatches in `scripts/agents-mother/index.mjs` (`delivery`, `improve`, `registry`, …). | A `communication` command fits; its body goes into its own module. |
| Instance agents | Four agents built by the factory pass protected product Trials with a Pritha model connection: one summarizes text into N bullets, three produce short generated text. Two are running now. | No agent that could act as a caller. Names stay out of this tracked plan. |

A2A facts checked on 2026-11-15:

- Latest specification release: v1.0.1 (2026-05-28). Latest SDK release:
  `@a2a-js/sdk` v1.3.0 (2026-09-29), Apache-2.0, `engines.node >=20`,
  ESM and CJS builds, one runtime dependency (`jose`). Express, gRPC,
  protobuf, Kysely and database drivers are optional peer dependencies.
- JSON-RPC methods: `SendMessage`, `GetTask`, `ListTasks`, `CancelTask`,
  `SubscribeToTask`, `GetExtendedAgentCard`. Headers: `A2A-Version` and
  `A2A-Extensions`.
- Task states: `TASK_STATE_SUBMITTED`, `WORKING`, `INPUT_REQUIRED`,
  `AUTH_REQUIRED`, `COMPLETED`, `FAILED`, `CANCELED`, `REJECTED`. Terminal:
  completed, canceled, rejected, failed.
- SendMessage MAY be idempotent; `messageId` can detect duplicates, but nothing
  guarantees it. Extensions are identified by URI, declared in
  `capabilities.extensions`, activated by header, and carry data in the
  `metadata` map of core objects.
- SDK server adapters are Express-based. A transport handler file exists in
  the source tree, but its public API was not verified. `TaskStore`
  (`save`, `load`, `list`) is constructor-injected into `DefaultRequestHandler`.

## 3. Requirement → component → change → check

| Requirement (task section) | Existing component | Change | Check |
| --- | --- | --- | --- |
| Optional, legacy unchanged (3.1) | `contractMarkdown`, `withChildProvider` pattern | Render and parse the A2A section only when communication is selected | Byte-identical legacy Contract, scaffold and verifier snapshots |
| Stable identity (6) | `readAgentCatalog` | Descriptors keyed by `agent_id`; conflicts excluded | Directory tests with conflict and legacy fixtures |
| Declared / verified / available (6) | Outcome verifier hash, `readAgentResultReadiness`, `/health` check | Three separate descriptor fields | Directory tests; never one combined flag |
| Capability contract (7) | Approved Outcome examples | Reviewed enrollment declaration; examples must validate against it | Enrollment refuses inconsistent schemas |
| Host-owned authority (3.5, 12) | Model-broker token pattern | Peer token at Start, task context minted by the host, grants in private state | Tests 3, 4, 21 |
| Durable admission, idempotency (11.1–11.2) | `ExecutionCoordinator.reserveIntent` | Intent kind `peer-task`, scoped key, canonical payload hash | Tests 7, 8 |
| One execution owner (3.3, 11.5) | `claim()` generations, `updateIntent` revisions | Claim on the specialist capability; fenced completion | Test 10 |
| Unknown outcome (11.3, 11.6) | `reconcileVoiceHttpRequests` pattern | Sibling reconciliation for `peer-http` claims | Test 9 |
| Root budget (12) | None (FactoryBudget is not runtime) | `peer-root` intent with reserved/consumed/unknown; one transaction with the task | Tests 12, 13 |
| Executor stays owner (3.3) | `requestChildProduct` | Executor adapter wraps it with gateway deadline and abort | Happy path and cancel tests |
| Untrusted peer content (12) | `agent-untrusted-input-security` | Results stored as data; nothing in them is interpreted | Test 15 |
| Artifact boundary (12) | None | Content-addressed private payload store; no URLs or paths | Test 16 |
| Factory A/B/C choice (8) | `research_decide`, factory status | Family shortlist in status; rationale recorded | Factory regression |
| Factory path (8) | Proposal → Contract → scaffold → Outcome → Trials | Peer fields at each stage; Trial template v3 | Section 10 tests |
| A2A binding (5) | None | JSON-RPC route + Agent Card projection with a pinned SDK | Test 20 in separate processes |
| Rollback (18) | None | Host switch: new delegations refused, records kept | Rollback test |

## 4. Chosen architecture

```text
caller process ──peer client──▶ host communicator (Control Center process)
                                  ├─ directory   (catalog + enrollments → descriptors)
                                  ├─ policy      (peer token, task context, grant, budget)
                                  ├─ admission   (execution.sqlite intents + claims)
                                  └─ executor adapter ──▶ specialist process (existing verified HTTP function)
```

- **Communicator in the host.** Both sides of a local pair are managed by one
  Control Center. Admission, policy and records sit next to the existing
  execution coordinator. The gateway calls no model for routing. Pritha's model
  takes part only when she designs agents.
- **Native transport for children.** A child calls `/api/agent-communication`
  with its Start-issued peer token, the way it already calls `/api/child-model`.
  Section 9 of the task allows a native interface for the first runtime.
- **The executor stays the owner.** The specialist's process executes. The
  host keeps only an admission record and the mapping to it, never a second
  queue: a task is admitted only when it can be dispatched immediately.
- **Honest durability gap.** An API agent keeps no job store. A request in
  flight during a host restart cannot be reconciled with the specialist. It
  becomes `outcome_unknown`, is never sent again automatically, and its budget
  reservation stays charged. Read-only capabilities are therefore mandatory in
  v1. Restart recovery is reported as `admitted-and-completed-only`, not ready.
- **A2A as the external binding.** The same internal contracts are projected to
  A2A 1.0 over JSON-RPC (Agent Card, SendMessage, GetTask, CancelTask) for any
  peer not managed by this host, and verified by a real round trip. Local pairs
  may also be routed through the A2A loopback once the binding exists.
- **Discovery at two times.** Pritha uses the shortlist when she designs a
  caller. A running caller's code calls discover/describe with structured
  constraints from its Contract (capability id and major version). It does not
  browse freely. Free-text ranking only orders candidates that have already
  passed the structured filters.

Deferred alternatives and why:

| Alternative | Reason deferred |
| --- | --- |
| A2A between every local pair from day one | Requires an unapproved dependency and adds nothing to policy or recovery for a same-host pair. It stays available as loopback after stage 3. |
| Executor-side job store in each child | Changes every specialist and its protected files; needed only for long or side-effecting capabilities. |
| Task Chat runtime or factory build runs as executor | Wrong semantics: chat turns and build runs are not product requests. |
| A broker, framework or LLM dispatcher | Excluded by invariant 3.6; nothing in the first case needs it. |
| MCP tool surface for callers | Callers are API processes without a tool loop; native HTTP is smaller. |

## 5. Files

New (proposal; the split may be merged where modules stay small):

| File | Purpose |
| --- | --- |
| `scripts/agent-communication/contracts.mjs` | Schema versions, bounded parsing, minimal JSON-Schema subset validator, canonical JSON and hashes, error codes |
| `scripts/agent-communication/directory.mjs` | Enrollment store, descriptor projection, discover/describe, availability, freshness |
| `scripts/agent-communication/policy.mjs` | Peer tokens, task contexts, grants, admission checks, budget reservation |
| `scripts/agent-communication/artifacts.mjs` | Private content-addressed payload store, limits, retention plan |
| `scripts/agent-communication/task-projection.mjs` | Intent states ↔ public states ↔ A2A states; startup reconciliation |
| `scripts/agent-communication/service.mjs` | The five operations; admin operations exported separately |
| `scripts/agent-communication/adapters/api-process.mjs` | Executor adapter around `requestChildProduct` |
| `scripts/agent-communication/adapters/local.mjs` | In-process transport for tests and the native route |
| `scripts/agent-communication/adapters/a2a.mjs` | Stage 3: Agent Card projection, JSON-RPC mapping, TaskStore over the coordinator |
| `scripts/agent-communication/cli.mjs` | Body of `node scripts/pritha.mjs communication …` |
| `scripts/agents-mother/communication.mjs` | Factory glue: brief normalization, Contract render/parse, scaffold gate, peer files, builder guidance |
| `scripts/lib/peer-client.mjs`, `scripts/lib/peer-client-sources.mjs` | Child-side client and its hash-bound source list, separate from the five model client sources |
| `scripts/agents-mother/scaffold/templates/product-trial-v3.mjs.tmpl` | Product Trial with model and peer responders; v2 stays byte-identical |
| `interfaces/control-center/src/app/api/agent-communication/route.ts` | Child-facing native route |
| `interfaces/control-center/src/app/api/a2a/[agent]/route.ts` | Stage 3 JSON-RPC and private Agent Card route |
| `tests/agent-communication-*.test.mjs` | Contracts, directory, policy, artifacts, service, recovery, rollback, A2A interop |
| `05_decisions/2026-11-xx-host-gateway-peer-delegation.md` | Decision record (proposed) for this architecture |

Changed:

| File | Change |
| --- | --- |
| `scripts/lib/execution-coordinator.mjs` | Additive only: optional synchronous `guard` in `reserveIntent` that runs inside its transaction; `reconcileHttpClaims(executionKind, recordOutcome)` generalizing the voice HTTP rule. Schema stays `1`. |
| `scripts/lib/child-interaction.mjs` | Accept `api-cli-product-v3`; optional task-context header for callers only |
| `scripts/agents-mother/index.mjs` | `contractMarkdown` renders the A2A section when selected; `communication` command dispatch |
| `scripts/agents-mother/contract.mjs` | Parse and validate the A2A section into `communication` |
| `scripts/agents-mother/interview-brief.mjs`, `scripts/lib/provider-factory-tools.mjs` | `communication` object in the brief schema |
| `scripts/agents-mother/factory-product-proposal.mjs`, `factory-product-trial.mjs` | `peer_output`/`peer_error` examples; v3 template selection |
| `scripts/agents-mother/scaffold/capabilities.mjs`, `scaffold/index.mjs` | Gate for client mode; call `withPeerClient` (logic lives in `communication.mjs`) |
| `scripts/agents-mother/host-trial-guidance.mjs` | Peer protocol text shared by AGENTS.md and failure feedback |
| `scripts/agents-mother/agent-removal.mjs` | List and revoke grants/enrollments; archive the enrollment |
| `interfaces/control-center/src/lib/control-center/server.ts` | Issue/revoke peer token at Start/Stop; mint task context in `runAgentInteraction` for callers; expose communication readiness in agent data |
| `interfaces/control-center/package.json` + lockfile | Stage 3 only, after approval: exact `@a2a-js/sdk@1.3.0` |
| `tests/snapshots/scaffold-template-hashes.json` | New entries for v3 and peer client; existing entries unchanged |
| `04_standards/agent-a2a-interoperability.md`, `07_workflows/agent-a2a-communication-selection.md`, `07_workflows/agents-mother.md` | Binding, field mapping, factory steps (English) |

## 6. Versioned internal contracts

All documents carry `schema`. Unknown fields are rejected. Sizes are bounded
by `parseBoundedJson`. Validation is hand-written in `contracts.mjs`; no new
validation dependency in `scripts/`.

### 6.1 Capability descriptor `pritha-capability-descriptor-v1`

Three parts, stored and returned separately:

```json
{
  "schema": "pritha-capability-descriptor-v1",
  "portable": {
    "agent_id": "<authored agent_id>",
    "capability_id": "text.summarize-bullets",
    "capability_version": "1.0.0",
    "summary": "≤ 280 chars",
    "operations": ["invoke"],
    "unsupported": ["file input", "translation"],
    "input_schema": {"type": "object", "...": "minimal JSON-Schema subset"},
    "output_schema": {"type": "object"},
    "media_types": {"input": ["application/json"], "output": ["application/json"]},
    "example": {"input": {}, "output": {}},
    "side_effect_class": "none",
    "data_categories": ["user-supplied-text"],
    "limits": {"max_input_bytes": 16384, "max_output_bytes": 65536, "max_deadline_ms": 60000, "max_concurrency": 1},
    "retry_policy": "no-automatic-retry",
    "verification": {"caller_checks": ["output_schema"], "evidence_format": "pritha-product-demo-v2"},
    "protocols": ["pritha-native-v1"]
  },
  "evidence": {
    "contract_revision": "sha256:…",
    "implementation_revision": "<verified commit>",
    "evidence_revision": "sha256:<verifier>",
    "verified_at": "…",
    "status": "verified | stale | unverified"
  },
  "availability": {"state": "registered | invocable-on-demand | running | unavailable", "observed_at": "…", "valid_for_ms": 30000},
  "binding_ref": "binding:<opaque>",
  "descriptor_revision": "sha256:<canonical portable + evidence>"
}
```

- `portable` comes from a reviewed **enrollment** declaration. Enrollment
  refuses unless every successful example in the approved protected verifier
  validates against `input_schema`/`output_schema` and the operation is the
  verifier's single path.
- `evidence` is derived each time from the catalog, the Outcome-pinned verifier
  hash and result readiness. A changed verifier, Contract or project commit
  makes it `stale`, even with an unchanged schema.
- `availability` is observed (service record plus `/health` `instance_id`)
  with a timestamp and a short validity.
- `binding_ref` resolves only on the host to project path and manifest upstream
  URL. It is never exported, and it does not appear in an Agent Card.
- A breaking schema change needs a new major version; the grant pins the major.

### 6.2 Grant `pritha-peer-grant-v1` (private)

`grant_id`, `caller_agent_id`, `provider_agent_id`, `capability_id`,
`version_major`, `pinned_descriptor_revision`, `data_categories` (subset of the
descriptor), `quota` (`max_calls`, `window_ms`), `deadline_ms` (≤ descriptor
limit), `root_budget` (`max_subtasks`, `max_reserved_tokens`), `issued_by`
(`user`), `issued_at`, `expires_at`, `revoked_at`. A grant is created only by
an admin operation with an explicit user decision. Factory creation authority
never creates one.

### 6.3 Task context `pritha-peer-task-context-v1` (private)

Minted by the host when a request to a caller agent passes through the host
(the card interaction today). It carries `context_id`, `root_ref`,
`caller_agent_id`, `depth: 0`, `expires_at` (the inbound deadline plus a
margin, at most 5 minutes) and the root budget from the grant. It is delivered
to the caller in the request header `x-pritha-task-context`; only its hash is
stored. A request without a context cannot delegate.

### 6.4 Delegation request (child → host) and TaskEnvelope `pritha-task-envelope-v1`

The child sends only `capability_ref` (`capability_id` + `version_major`),
`goal` (≤ 1000 chars), `inputs` (inline JSON parts, each with a declared data
category), `expected_output` (`descriptor` = use the descriptor schema),
`constraints`/`non_goals` (≤ 8 strings each), `deadline_ms`, `idempotency_key`
and `schema: pritha-peer-delegation-request-v1`. The peer token and the task
context travel as request headers, never in the JSON body, so neither can reach
the payload store. Version 1 allows exactly one input part, because the
`api-process-v1` executor takes one JSON object; the array keeps the shape open
for A2A multi-part messages. Any identity, grant, budget, depth or trace field
from the child is rejected with `peer_input_invalid` and the reason
`host_owned_field:<name>`. Other unknown fields are rejected without echoing
their names.

The host builds the stored envelope: `root_ref`, `parent_ref` (`null` at depth 1),
`delegation_ref`, `caller_agent_id` (from the peer token), `receiver_agent_id`
and `capability_id@version` (from the grant), `descriptor_revision`, the
fields above, `input_refs` with `sha256` per part, `grant_ref`,
`budget_reservation_ref`, `trace_ref`, `depth: 1` and the absolute `deadline_at`.

Payload hash = sha256 of canonical JSON (sorted keys, no insignificant
whitespace) over `capability_ref`, `goal`, input part hashes and categories,
`expected_output`, `constraints`, `non_goals` and `deadline_ms`. Tokens,
timestamps, message IDs and trace IDs are excluded. The idempotency scope is
`peer:<caller_agent_id>:<root_ref>:<idempotency_key>`, and the coordinator
key is its sha256. The peer client defaults the key to a hash of context, capability and
canonical inputs, so the same subtask in the same root task maps to one task.
A retry after `peer_delivery_unknown` keeps the key. A new attempt after a
terminal task (for example `rejected/peer_busy`) must use a new key, so the
peer client adds an attempt number to the default key.

### 6.5 Receipt `pritha-peer-receipt-v1`

`task_ref` (coordinator intent ID), `state`, `descriptor_revision`,
`deadline_at`, `budget_reserved`, `created` (false for a duplicate). It is
returned only after the intent is durably stored as `admitted`.

### 6.6 Result `pritha-peer-result-v1`

`task_ref`, public `state`, `result` (data part, ≤ 64 KB, schema-validated
by the host) or `error`, `provenance` (`provider_agent_id`,
`implementation_revision`, `evidence_revision`, `descriptor_revision`),
`validation` (`output_schema: passed | failed`), `incomplete` (true with a
reason when partial), `usage` (`specialist_tokens`, `usage_known`,
`reserved_charged`), `timing` (`admitted_at`, `dispatched_at`, `finished_at`).
No chain of thought is requested or stored.

A receipt or result carries `error` exactly when its state is `failed`,
`rejected` or `outcome_unknown` (and `outcome_unknown` always has
`peer_outcome_unknown`). Only `completed` carries `result`, with
`output_schema: passed`; `canceled` carries neither. `cancel_requested` is a
separate boolean, and `finished_at` is set exactly for terminal states.

### 6.7 Errors `pritha-peer-error-v1`

`{code, retryable, reason?}`. Codes follow the existing `agent_*`, `provider_*`
convention with the `peer_` prefix:

| Task name | Code | Notes |
| --- | --- | --- |
| no_matching_capability | `peer_no_match` | Discover only; a valid empty result |
| peer_unavailable | `peer_unavailable` | Reasons: `not_running`, `host_draining`, `disabled`, `identity_conflict` |
| — | `peer_busy` | Specialist claim held; terminal rejection |
| capability_version_mismatch | `peer_version_mismatch` | Never a silent downgrade |
| evidence_stale | `peer_evidence_stale` | Verifier, Contract or commit changed since enrollment or grant |
| authorization_denied | `peer_authorization_denied` | No grant, expired, revoked, no context, depth exceeded, data category |
| budget_exhausted | `peer_budget_exhausted` | Root budget or quota |
| duplicate_payload_conflict | `peer_idempotency_conflict` | Maps coordinator `idempotency_conflict` |
| delivery_unknown | `peer_delivery_unknown` | Caller side only: no response from the host |
| — | `peer_outcome_unknown` | Host side: in-flight work lost with its owner process |
| result_invalid | `peer_result_invalid` | Output failed the descriptor schema |
| cancellation_pending | `peer_cancellation_pending` | Abort sent; completion not yet observed |
| — | `peer_cancellation_unsupported` | Reserved for executors that cannot abort |
| — | `peer_deadline_exceeded`, `peer_input_invalid`, `peer_artifact_rejected`, `peer_executor_error` | Executor error carries the specialist's HTTP status only |

### 6.8 States

Kept apart, never merged into one flag:

- **Caller delivery state** (peer client, in memory of the caller request):
  `sending → acknowledged | delivery_unknown`. Never stored as an A2A state.
- **Host task state** (coordinator intent): `reserved → admitted → dispatching
  → completed | failed | rejected | canceled | outcome_unknown`, plus
  `cancel_requested` as a flag. Terminal states are final; a correction is a new
  task that references the old one.
- **Verification**: host schema validation in the result; caller's own checks
  are part of its product behavior and its Trials.
- **User acceptance**: only the existing lifecycle (Good State signal).

### 6.9 Admission order (all outside the model, before the executor)

1. Authenticate the peer token (hash lookup, not revoked, bound Contract still accepted).
2. Validate the task context: belongs to this caller, unexpired, depth below limit.
3. Parse the request; reject host-owned fields.
4. Resolve the grant for caller × capability × major; check expiry and revocation.
5. Recompute the descriptor; compare revision and evidence with the grant pin.
6. Validate inputs: schema, size, media type, data categories, no references.
7. Idempotency lookup: same key and hash → existing receipt; different hash → conflict.
8. One coordinator transaction: task intent, root budget reservation, per-caller
   concurrency (`limit.scopeField = caller_agent_id`, max 1), quota window (`guard`).
9. Claim `peer-capability:<provider>:<capability>`; failure → terminal `rejected/peer_busy`, reservation released.
10. Availability check (service record + `/health`); failure → `rejected/peer_unavailable`.
11. Mark `admitted`, return the receipt; dispatch starts in the host process.

## 7. A2A mapping (stage 3)

| Internal | A2A 1.0 (JSON-RPC) |
| --- | --- |
| Descriptor portable part | `AgentSkill` (`id` = capability ID, `name`, `description`, `tags`, `examples`, `inputModes`/`outputModes` = media types) inside a private Agent Card with `name`, `description`, `version`, `supportedInterfaces` (`protocolBinding: JSONRPC`, `protocolVersion: 1.0`), `capabilities` (`streaming: false`, `pushNotifications: false`, `extensions`), `defaultInputModes`, `defaultOutputModes`, `skills`, `securitySchemes` (bearer) |
| Envelope application fields | One profile extension `urn:pritha:a2a:ext:delegation:v1`, declared in `capabilities.extensions`, activated by `A2A-Extensions`; data in `message.metadata["urn:pritha:a2a:ext:delegation:v1"]`: `capability_id`, `capability_version`, `descriptor_revision`, `goal`, `constraints`, `non_goals`, `deadline_ms`. Inputs are `DataPart`s. Identity, grant and budget never travel in metadata; the receiver derives them from authentication. |
| Delegate | `SendMessage` (`messageId` = idempotency key; the receiver still applies its own scoped dedupe) |
| Receipt | Returned `Task` (`id` = `task_ref`, `contextId` = `root_ref`) |
| Get | `GetTask` |
| Cancel | `CancelTask` |
| Result | `Task.artifacts[0]` with one `DataPart`; provenance, validation and usage in artifact metadata under the extension URI |
| `admitted` / `dispatching` | `TASK_STATE_SUBMITTED` / `TASK_STATE_WORKING` |
| `completed` / `failed` / `rejected` / `canceled` | Same-named terminal states |
| `outcome_unknown` | `TASK_STATE_FAILED` with error `peer_outcome_unknown` in status metadata; no invented state |
| `cancel_requested` | Still `TASK_STATE_WORKING` with `peer_cancellation_pending` in status metadata |
| Errors before a task exists | JSON-RPC error with the `peer_*` code in `data` |
| Readiness | `a2a_readiness` stays `pending-network` until the interop test passes |

Stage 3 entry check: from the exact `1.3.0` package, confirm a non-Express
JSON-RPC handler and the `DefaultRequestHandler` constructor. If either is
unsuitable, implement the JSON-RPC binding in the route with SDK types only
and keep the SDK client for interop tests. In both cases `TaskStore` is backed
by the coordinator, never `InMemoryTaskStore`. The database store is not used:
it would add Kysely and a native driver.

## 8. Sources of truth and responsibility

| Fact | Authoritative source | Location |
| --- | --- | --- |
| Agent identity | Authored `agent_id` via `readAgentCatalog` | Agent memory root |
| Capability declaration | Enrollment record (user-reviewed) | `<state>/agents/communication/enrollments/<agent_id>.json` |
| Verification evidence | Approved Outcome + protected verifier + result readiness | Project and agent memory |
| Availability | Service record + `/health` observation | Project `.state/`, observed per call |
| Peer tokens, grants, task contexts | Policy store, token hashes only | `<state>/private/communication/` (0600, `privateStateFile`) |
| Admission, idempotency, ownership, root budget | Coordinator intents `peer-task`, `peer-root`; claims `peer-capability:*` | `<state>/execution/execution.sqlite` |
| Payloads and results | Content-addressed files | `<state>/private/communication/payloads/` |
| Audit | Coordinator events (IDs, states, hashes; no payloads, tokens or prompts) | Same database |
| Execution | Specialist process | Its own project |
| Final answer | Caller | Its own product output |

Roles per task: initiator = the user behind the host-routed request; current
customer = caller agent; executor = specialist; owner of the overall result =
caller; verifying side = host (schema) and caller (semantic checks). All are
recorded in the envelope or derivable from it.

Retention (manual prune command, no watcher):

| Record | Retention |
| --- | --- |
| Input payloads | 7 days after terminal state |
| Results | 14 days after terminal state |
| Dedupe records (intents) | ≥ 30 days; never while the root context, grant or task is not terminal |
| Root budget records | Same as their tasks |
| Audit metadata | 180 days |
| Task contexts | Deleted after expiry plus 24 h |

`outcome_unknown` tasks are never pruned automatically.

## 9. Implementation steps

Each step lands with its tests in the worktree branch
`claude/family-communication-pilot`. Rollback for any code step before release
is reverting its commit. Released steps also have the host switch from S7.

**S0. Decision record and test fixtures**
- Depends on: user review of this plan.
- Files: decision record (proposed) `05_decisions/2026-11-15-host-gateway-peer-delegation.md`; `tests/helpers/agent-communication-fixture.mjs` (temporary instance, two synthetic agent projects with protected verifiers, in-process agent servers); `tests/fixtures/agent-communication/documents.json` (one valid document of each kind with golden hashes).
- Status 2026-11-15: committed in the worktree branch (55df14d); decision record awaits review.
- Behavior: none.
- Tests: `node scripts/validate-memory.mjs`.
- Done: decision record reviewed; fixtures reusable.
- Compatibility: docs only.

**S1. Contracts module**
- Depends on: S0.
- Files: `contracts.mjs`, `tests/agent-communication-contracts.test.mjs`, `tests/agent-communication-fixtures.test.mjs`.
- Status 2026-11-15: committed in the worktree branch (55df14d); 16 tests pass.
- Behavior: schemas 6.1–6.7, bounded parsing, schema subset validator, canonical hash, error constructors.
- Tests: canonical hash stable under key order and transport fields; host-owned fields rejected; schema subset positive/negative cases.
- Done: all document types round-trip; unknown fields fail.
- Compatibility: new code only.

**S2. Coordinator additions**
- Depends on: S1.
- Files: `execution-coordinator.mjs`, `execution-coordinator.d.mts`, `tests/execution-coordinator.test.mjs`.
- Status 2026-11-16: committed in the worktree branch (28e7010); 17 coordinator tests pass (4 new), 14 deliberate code mutations are all caught.
- Behavior: `reserveIntent(..., {guard})` runs inside the same transaction and can veto or update one other intent with an expected revision; `reconcileHttpClaims(kind, recordOutcome)` releases claims of a dead owner process after recording the outcome, using the existing `metadataOwnerGone` proof.
- As implemented: `guard(intent, scope)` runs only when a new intent would be created, after the `limit` check, so an idempotent replay or a per-caller refusal never charges the budget. It receives a copy of the intent exactly as it will be stored. `scope` offers `getIntent`, `countIntents({kind, states, field, value, createdSince})` for the quota window, and `updateIntent(key, patch, expectedRevision)` once, with the revision required. The scope closes when the guard returns, and an asynchronous guard is refused, so nothing can write outside the transaction. `reconcileHttpClaims` accepts only kinds ending in `-http` and only `turn` claims, passes the same kind of scope to `recordOutcome(detail, scope)` so the task can be marked `outcome_unknown` in the releasing transaction, and keeps the claim if recording fails. `reconcileVoiceHttpRequests` now delegates to it.
- Consequence for S6: peer dispatch claims follow the voice pattern (`kind: "turn"`, `detail.executionKind: "peer-http"`), so they count toward the release gate; whether they also take a task slot (`capacity`) is decided in S6.
- Tests: existing suite unchanged and green; multi-process race reserving two tasks against one budget; guard throwing rolls back both; reconciliation only for dead owners.
- Done: no schema change; legacy callers unaffected.
- Rollback: additive; revert.

**S3. Directory and enrollment**
- Depends on: S1.
- Files: `directory.mjs`, `tests/agent-communication-directory.test.mjs`; additive exports `childProductChecks` and `observeChildRuntime` in `scripts/lib/child-interaction.mjs`; document kind `enrollment` (`pritha-capability-enrollment-v1`) in `contracts.mjs`; catalog entries (accepted Contract, approved Outcome) in the test fixture.
- Status 2026-11-16: committed in the worktree branch (f165e5b); 8 directory tests pass; 19 of 20 deliberate mutations are caught, the remaining one is equivalent (a symlinked enrollment is already refused by the regular-file check).
- As implemented: enrollments live in `<agent memory root>/communication/enrollments/<agent_id>.json` (0600, atomic rename, `replace` needed to overwrite) and pin the Contract hash, the Outcome-pinned verifier hash and the verifier's single route. Enrollment refuses legacy, conflicting, foreign-instance and outside-parent identities, more than one route, a declared example that is not a protected example, and any successful protected example outside the declared schemas. The descriptor is projected on every call: evidence is `stale` when the Contract, verifier or route changed since enrollment or readiness reports stale, `verified` only with a verified readiness, a commit and a run time, otherwise `unverified`; availability comes from the service record and `/health` and is excluded from the revision. Discover and describe take the caller's grants from the host (S4 store) and return no host path or binding reference. `resolveBinding` maps a binding reference back to project and route on the host only.
- Consequence for S4/S7: `verified_at` is the build run's last update, so recording acceptance after a grant changes the descriptor revision and the grant must be re-pinned; the pilot order is build, verify, accept, then grant.
- Behavior: enroll (admin) validates examples against schemas; descriptor projection; discover with structured filters → grants → version/schema/data policy → availability/evidence → ranking, at most three; describe returns one exact revision; `peer_no_match`.
- Tests: 2, 5, 6, 17, 19; conflict and legacy identities excluded; foreign `instance_key` and paths outside the agent parent refused; discover without a grant reveals nothing.
- Done: three states shown separately.
- Compatibility: reads only.

**S4. Policy, contexts, grants, budget**
- Depends on: S2, S3.
- Files: `policy.mjs`, `tests/agent-communication-policy.test.mjs`; host-side `hostDescriptor` and `acceptedContractRevision` exported from `directory.mjs`.
- Status 2026-11-16: committed in the worktree branch (0c45b1f); 8 policy tests pass, including a five-process admission race; 26 deliberate mutations are all caught.
- As implemented: private records live in `<state>/private/communication/{tokens,grants,contexts}/` (0600, hashes only for secrets). A peer token is bound to the hash of the caller's accepted Contract and is replaced on reissue. `createGrant` refuses any actor but `user`, a pin that is not the provider's current verified revision, categories or a deadline outside the declaration, and a different major; a stored record not issued by the user does not parse and is never a grant. `mintTaskContext` returns null when the caller has no active grant, takes the most restrictive root budget of its grants and creates the `peer-root` intent; the header value is `<context_id>.<secret>`. `admitDelegation` runs steps 1-8 with typed refusals, each layer checked on its own (grant major and categories, then the descriptor's), caps the deadline by grant, descriptor and remaining context time, and reserves in one coordinator transaction: the `peer-task` intent (state `reserved`), one active delegation per caller (`peer_busy/caller_concurrency`), the grant quota window and the root budget. The per-task token reservation is `max_reserved_tokens / max_subtasks`; charged tokens are measured use plus every reservation still held. `settleRootBudget` is idempotent per task: `released` returns subtask and tokens, `measured` returns the unused reservation, `unknown` keeps it charged.
- Behavior: peer token issue/revoke/verify; context mint/verify; grant create/revoke/expire (admin); admission steps 1–8; root budget reservation and release (measured → release remainder; unknown → keep charged).
- Tests: 3, 4, 12, 13, 21; child-supplied grant/identity fields; context of another caller.
- Done: every refusal happens before the executor is called.

**S5. Payload store**
- Depends on: S1.
- Files: `artifacts.mjs`, `tests/agent-communication-artifacts.test.mjs`.
- Behavior: write/read by sha256 under `private/communication/payloads`; size and media checks; refuse URLs, `file:`, absolute or relative paths, symlinks; prune plan and `--yes` apply.
- Tests: 16; hash mismatch on read is an error; prune never touches non-terminal or unknown tasks.
- Status 2026-11-16: committed in the worktree branch (25f2ffc); 5 artifact tests pass; 27 deliberate mutations are all caught.
- As implemented: inputs and results are separate namespaces (`payloads/inputs`, `payloads/results`) with the input and output byte limits and 7 and 14 days of retention. A payload is the canonical JSON of an inline part's `data`, so its file name, the envelope's `input_refs[].sha256` and the hash of the stored bytes are one value; every read proves the hash and the canonical form, and a mismatch is an error that is kept as evidence, never rewritten. A reference is accepted only as a bare sha256: URIs (including `file:` and `data:`) and paths are refused with `peer_artifact_rejected` before any file access, and a part with any field beyond `media_type`, `data_category` and `data` (an A2A file or URL part) is refused. Text inside a payload is data and is never followed. Symlinked or hard-linked files and directories are refused through `privateStateFile`. Ownership comes from `peer-task` intents: inputs from `envelope.input_refs`, results from the intent field `result_sha256`. The prune plan lists kind, address and size only; a payload is deleted only when every owning task is terminal, none is `outcome_unknown`, and every owner finished (`finishedAt`, else `updatedAt`) more than the retention ago; an unowned payload expires by file age; files the store does not own are reported and kept. Apply needs `yes: true` and an unmodified plan, and re-checks each file under its lock, so a task that began using a payload after planning keeps it. Planning refuses when the coordinator listing reaches its 1000-task bound.
- Consequence for S6: reserve the task intent before writing its input payload, set `result_sha256` (and `finishedAt`) with the terminal state, and read inputs through `readPayload` at dispatch. Pruning task contexts, intents and audit records follows the retention table in S7's `prune` command.

**S6. Service, executor adapter, projection**
- Depends on: S4, S5.
- Files: `service.mjs`, `task-projection.mjs`, `adapters/api-process.mjs`, `adapters/local.mjs`, `tests/agent-communication-service.test.mjs`, `tests/agent-communication-recovery.test.mjs`.
- Behavior: delegate (6.9), dispatch through `requestChildProduct` with the grant deadline and an abort signal, `dispatching` stored before the request, result validation and storage, fenced completion by claim generation and intent revision, get, cancel (before dispatch → `canceled`; during → abort, `cancel_requested`, then `canceled` only if the abort is observed before a response, otherwise the late result is kept and flagged), startup reconciliation on the first communicator call in a process.
- Tests: 1, 7, 8, 9, 10, 11, 14, 15, with real fake-specialist child processes owned by the test and stopped after it.
- Done: no path dispatches the same intent twice; a lost owner always yields `outcome_unknown`.
- Status 2026-11-28: committed in the worktree branch (27bc56c); 10 service tests and 3 recovery tests pass; 63 deliberate mutations are all caught.
- As implemented: `createCommunicator(options)` returns `discover`, `describe`, `delegate`, `get`, `cancel`, `reconcile` and `idle`; the caller is always the peer token's agent, and a body that names `caller_agent_id` is refused. `delegate` refuses on a draining host before any task exists, runs policy admission, and returns the existing task for a repeated key (`created: false`); a repeat that arrives while the first is still being admitted gets the retryable `peer_busy/admission_in_progress` and keeps its key. After the reservation it stores the input, takes the claim `peer-capability:<provider>:<capability>` (kind `turn`, detail `executionKind: "peer-http"`, `peerTaskId`, `taskKey`), observes the specialist and stores `admitted` before the receipt. Failures after the reservation are terminal task states in the receipt with the reservation returned: `rejected/peer_busy` (`provider_busy`), `rejected/peer_unavailable` (`not_running`, `host_draining`, `admission_failed`). Dispatch runs in the same process: `dispatching` is stored before the single request, the deadline and a cancel abort it through one signal, and the terminal record is written only while the owner still holds its claim and against the task's current revision, so a late answer never replaces a recorded outcome. Outputs are checked by the host (object, declared size, output schema) and stored only when valid; an invalid output is `failed/peer_result_invalid` and is not kept; a specialist HTTP error is `peer_executor_error/http_<status>` with no body. `cancel` ends an admitted task as `canceled` with its budget returned; during dispatch it stores `cancel_requested` and aborts, the task ends `canceled` only if the abort is seen before a response, and a response that arrives anyway is kept and flagged. `get` and `cancel` see only the caller's own tasks; another caller's task is indistinguishable from a missing one. A completed task whose result has been pruned answers `peer_artifact_rejected/result_expired`.
- Budget and usage: the terminal record is written first, then the root budget is settled; a failure between the two leaves the reservation charged. A request that certainly never left (`rejected`, canceled or expired before dispatch, lost while `admitted`) returns its reservation. A sent request is settled as measured only when the injected `usageMeter` (`begin(provider_agent_id)`, `end(handle)` → `{tokens, known}`) reports known use; with no meter, a failing meter or implausible values the use is unknown and the reservation stays charged. `reserved_charged` in a result is the task's reservation unless it was released. The broker-backed meter is wired in S8.
- Recovery: `reconcilePeerTasks` runs on the first `delegate`, `get` or `cancel` of a process and on `reconcile()`. For claims whose owner process is provably gone it records the outcome and releases the claim in one transaction: `dispatching` → `outcome_unknown` (charged), `admitted` → `failed/peer_unavailable/host_restarted` (released), `reserved` → `rejected/peer_unavailable/host_restarted` (released). Open tasks that no claim owns are ended the same way after a 30 s grace (`admission_interrupted`), which covers a host that stopped between reservation and claim. A live owner is never touched. Restart recovery stays `admitted-and-completed-only`.
- Decided here (open from S2): a peer dispatch claim does not check `capacity`. It is part of a request the host already let through and is bounded to one per caller and one per specialist capability. It still counts as an active execution for the release gate and for drain, and while it is in flight a new chat turn sees one task slot fewer.
- Contract changes: `timing.admitted_at` of a result may be `null`, only for a `rejected` task that was never dispatched; `admitDelegation` also returns the checked descriptor and stores its implementation and evidence revisions in the task as `provenance`.
- Adapters: `adapters/api-process.mjs` maps `requestChildProduct` to a closed set of outcomes (`output`, `http_error`, `aborted`, `not_sent`, `invalid_response`, `unavailable`) and never retries. `adapters/local.mjs` is the wire form for the native route: body `{operation, query | request | task_ref}` up to 40 KB, answers `{ok: true, …}` or `{ok: false, error}` with a `pritha-peer-error-v1` document; statuses 400, 401 (token), 403, 404, 409, 422, 429, 503, 202 for a cancel still waiting for its abort, and 500 `peer_unavailable/internal` with no error text.
- Tests as run: scenarios 1, 3, 7, 8, 10, 11, 13, 14, 15 and 19 use the fixture's in-process specialist, which lets a test hold a response open; scenario 9, the loss between admission and dispatch, and the same-key race across three hosts use real host and specialist processes that the tests start and end. `task-projection.mjs` also carries the A2A state mapping of section 7 for S15.
- Consequence for S7/S8: the host switch (`disable`) belongs in `delegate` beside the drain check; a repeated key during a drain is refused as `peer_unavailable/host_draining` and can be retried afterwards; a cancel that reaches a process that does not own the dispatch only stores the flag, so the route and the dispatch must stay in one host process.

**S7. Admin CLI and host switch**
- Depends on: S6.
- Files: `cli.mjs`, dispatch in `index.mjs`.
- Behavior: `node scripts/pritha.mjs communication status|describe|plan-enroll|enroll|grant|revoke|disable|enable|prune`. Mutations print a plan and need `--yes`. `disable` refuses new delegations (`peer_unavailable/disabled`) and keeps every record.
- Tests: CLI on a temporary state root; rollback test (disable → new delegate refused → existing tasks readable → enable).
- Status 2026-11-28: committed in the worktree branch (6457533); 6 CLI tests and 1 new coordinator test pass; 50 deliberate mutations are all caught.
- Files as built: `cli.mjs`, `retention.mjs` (new), the host switch and `listPeerTokens` in `policy.mjs`, the switch check in `service.mjs`, `deleteIntents` in `scripts/lib/execution-coordinator.mjs` (with its `.d.mts`), the `communication` dispatch and usage lines in `scripts/agents-mother/index.mjs`, `tests/agent-communication-cli.test.mjs`.
- As implemented: every command prints one JSON document with identifiers, states and hashes, and no token, payload, goal text, binding reference or host path. `status` (the default) shows the switch, each enrollment with declared, verified and available apart, grants with their state and whether their pin is current, which agents hold a token, and task counts; it never creates the execution database. `describe <agent-id>` shows the caller-visible descriptor and its grants. A command that changes something prints its plan and applies only with `--yes`. The two commands that give authority are bound to the user and to the reviewed plan: `enroll <declaration.json>` needs `--reviewed-by user` and the `--plan-lock` printed by `plan-enroll` (the lock covers the declaration, route, Contract and verifier revisions, not the time), plus `--replace` to overwrite; `grant` needs `--approved-by user` and the `--plan-lock` of its own plan, so any change of terms or of the provider's descriptor after the review needs a new review. `grant` requires `--caller`, `--provider`, `--capability`, `--categories`, `--max-reserved-tokens` and `--valid-days`; the defaults of D4 apply to the rest (10 calls per 10 minutes, deadline 60 s or the declared limit, 3 subtasks). It refuses a second active grant for the same caller, provider, capability and major. `revoke <grant-id>` and `disable` reduce authority and need only `--yes`; `enable` needs `--approved-by user --yes`.
- Host switch: stored in `<state>/private/communication/switch.json`. Delegation is off until the user enables it, and a missing or unreadable record is off. While it is off `delegate` answers `peer_unavailable/disabled` before any task exists; `get`, `cancel`, `discover`, `describe` and every record stay as they were. Below the CLI, `setHostSwitch(true)` still needs `actor: "user"`.
- `prune` applies the retention table as it stands at that moment: payloads by the store's rules; task contexts 24 hours after expiry; task records 30 days after a terminal state, never while the task is open, its outcome is unknown, its grant is still active or its context is live; root budget records once none of their task records is kept, 30 days after their last change. Coordinator events, grants, enrollments and peer tokens are not pruned. Deleting records needed one additive coordinator method, `deleteIntents(kind, ids, {states})`, which accepts only the kinds `peer-task` and `peer-root` and deletes a record only in a named state; events of a deleted record stay. With 1000 or more task records the listing is truncated: payloads and roots are then left alone and the oldest task records are pruned first, so the command is run again.
- Found while testing: an owner that had lost its task still stored the late answer as an unowned payload. The dispatch now checks that it still owns the task before it stores a result (fix in `service.mjs`, covered in the S6 tests).
- Consequence for S8: Start must not issue a peer token and `runAgentInteraction` must not mint a context while the switch is off; the route answers `peer_unavailable/disabled` from the service. For D6, the CLI is the grant path that exists now; an approval card in Task Chat would have to end in the same `createGrant(..., {actor: "user"})` with the reviewed plan lock.

**S8. Host routes and Start/Stop**
- Depends on: S6, S7.
- Files: `api/agent-communication/route.ts`, `server.ts`.
- Behavior: native route (bearer peer token, ≤ 40 KB body, `peer_*` codes only); Start issues the peer token only for an accepted Contract with communication `client|both` and an active grant set, Stop and failed Start revoke it; `runAgentInteraction` mints a context and adds the header only for such callers; draining maps to `peer_unavailable/host_draining`. The route refuses requests carrying forwarded or Tailscale identity headers.
- Tests: route handler tests in the existing control-center test style; legacy agents' Start environment and interaction requests unchanged.
- Done: `npm --prefix interfaces/control-center run typecheck` (or the build) passes.
- Status 2026-11-30: committed in the worktree branch (20ed488); 7 host tests and 3 new Start/Stop tests pass; the Control Center typecheck passes; 57 of 58 deliberate mutations are caught and the remaining one is equivalent (the route's bearer format is checked again by the policy). The production build was not run here; it belongs to the staged release and to CI. Before this step the released branch (`4435bed`) was merged into the pilot branch (`3169717`).
- Files as built: `scripts/agent-communication/host.mjs` with `host.d.mts` (new), the pass-through `api/agent-communication/route.ts`, the wiring in `server.ts`, an optional `taskContext` in `requestChildProduct`, a read-only `readChildModelUsage` in the model broker, `contractCommunicationMode` in `directory.mjs`, `tests/agent-communication-host.test.mjs`.
- As implemented: an agent may delegate only when the host switch is on, its accepted Contract declares `A2A enabled: true` with `A2A role: client` or `both` in the existing template fields, and the user has issued it an active grant. Only then Start adds `PRITHA_PEER_URL` and `PRITHA_PEER_TOKEN` to its environment; Stop, a failed Start and a Start that finds the agent no longer eligible revoke the token; the token is redacted from command output like the model token. Only then `runAgentInteraction` mints a task context (200 s, the card request's 185 s plus a margin) and sends it in `x-pritha-task-context` with the product request, never with `/health`. For every other agent the Start environment is the same object as before, the interaction request has no extra header, and no private state, token record or execution database is created. A failure to mint a context does not fail the interaction: the caller then cannot delegate and answers with its fallback.
- Route: `POST /api/agent-communication` takes the bearer peer token, the context header and the wire body of S6. It serves a direct loopback request only: a request with `Forwarded`, `X-Forwarded-*`, `X-Real-IP`, `Via`, any `Tailscale-*` or `Origin` header, or a non-loopback URL or Host, is refused as `peer_authorization_denied/proxied_request` before the token is read. An unknown token is refused before the communicator is created. Other statuses: 401, 405, 413 for a body above 40 KB, 503 `peer_unavailable/disabled` and `host_draining`; every answer is `no-store` JSON, and a failure carries one `pritha-peer-error-v1`.
- Usage: the meter of S6 is now the difference of the specialist's model-broker totals around the dispatch. It counts as known only when the specialist uses a Pritha model connection, the connection was not reissued, no model request was in flight at either end, the broker measured every request, and no host-proxied request reached the same agent in between (`runAgentInteraction` counts those). Otherwise use is unknown and the reservation stays charged.
- Found before any build: `directory.mjs` imported the factory's synchronous readiness reader, which would have pulled Trial and scaffold code into the server bundle and run on the server's event loop. The reader is now supplied by the host: the CLI passes the synchronous one, the Control Center its existing child-process reader, and without a reader nothing counts as verified. A test checks what the route's import closure contains.
- Open after this step: the Contract fields are read with a minimal reader until S10 parses the section; D2 still stands for providers, whose enrollment does not look at the Contract. Start and Stop are executed by the existing harness in `tests/control-center-action-status.test.mjs`, which runs `runAgentRuntimeAction` from `server.ts` with injected collaborators; it gained the four new collaborators and three tests. The interaction wiring and the route pass-through are covered by the typecheck and by a test of their lines, not by a running server. The route was not exercised in a running Control Center; that is part of the staged release checks.

**S9. Peer client for children**
- Depends on: S8.
- Files: `scripts/lib/peer-client.mjs`, `peer-client-sources.mjs`, tests with a fake host.
- Behavior: discover/describe/delegate/get/cancel; reads `PRITHA_PEER_URL`/`PRITHA_PEER_TOKEN`; never logs them; deterministic default idempotency key; bounded retry of the same request on a lost response; polling until terminal or deadline; returns `peer_delivery_unknown` instead of creating a new task.
- Tests: lost acknowledgement retried with the same key; no new key after an unknown delivery.
- Status 2026-11-30: committed in the worktree branch (64b9ad3); 13 peer client tests pass, four of them against the real host handler over loopback HTTP; 116 of 118 deliberate mutations are caught and the remaining two are equivalent (an answer that is not an object, and `candidates` that is not a list, are already refused by the checks that follow).
- Files as built: `scripts/lib/peer-client.mjs`, `scripts/lib/peer-client-sources.mjs`, `tests/agent-communication-peer-client.test.mjs`. The client imports only Node built-ins, so its source list is that one file; the five model client sources are unchanged. Nothing copies the client into a project yet: that is S11.
- As implemented: `createPeerClient()` returns `discover`, `describe`, `delegate`, `get`, `cancel` and `wait`; `taskContextFrom(headers)` reads the context of the request the agent is serving. The connection is read from the environment at each call and must be `http://127.0.0.1:<port>/api/agent-communication` with a 64-hex token; anything else, or nothing, makes every operation fail locally with `peer_unavailable/not_connected`, and creating the client never fails for it. The token is sent only to that address, redirects are refused, and the context header is sent only with `delegate`. A refusal is thrown as a `PeerClientError` with the host's `code`, `retryable` and `reason` and a fixed message; receipts and results are returned as the host's documents. The client has no output channel, and a transport failure is reduced to "no answer" so that its text, which can name the address, is never kept.
- One subtask, one task: `delegate` takes `context`, `capability` (`"id@major"` or the object form), `goal`, `input` (one JSON object), `data_category` and optionally `constraints`, `non_goals`, `deadline_ms`. Any other argument name is refused before anything is sent, so history, memory or an identity field cannot ride along. The default idempotency key is `auto.<attempt>.<sha256>` over the context id (not its secret), the capability reference and the canonical input part. The goal, lists and deadline are not in it, as section 6.4 says: the specialist receives the input only, so a repeated request with other wording names the same task, and the host answers `peer_idempotency_conflict` instead of running it twice. `attempt` (1 to 99, 1 by default) is the only way to a new key, and only the caller's code sets it; an explicit `idempotency_key` excludes `attempt`.
- Lost answers: an answer is usable only if it is a well-formed document for the operation (schema, task reference, known state, a result object for `completed`, a valid error document, a status that fits). Anything else, a closed connection or a timeout counts as no answer: the same bytes are sent again up to `retries` times (2 by default, 5 at most), then the call fails as `peer_delivery_unknown/no_response`, and for `delegate` the error carries the `idempotency_key` that was sent. A later `delegate` with the same arguments computes the same key. A typed refusal is never sent again by the client.
- `wait(receipt)` polls `get` with a growing interval (250 ms to 2 s) until a terminal state or until the receipt's deadline plus 2 s, an optional `timeoutMs`, and never longer than 190 s. It returns the last result document, terminal or not; a poll without an answer is tried again within that time, and when the time ends on such a poll the call fails as `peer_delivery_unknown`. It cancels nothing.
- Checked against the real host: four tests run the client over loopback HTTP against `servePeerHttpRequest` with the fixture specialist. This is the first time a real `fetch` reached the S8 handler, and the headers Node's `fetch` adds are not on its proxy list. A response dropped after the host handled the request leads to one task and one specialist request, both for a single lost acknowledgement and for an unknown delivery followed by a later call. The Next.js route itself is still not exercised in a running Control Center.
- For S11 and S12: the builder guidance must say to pass `taskContextFrom(request.headers)`, to keep a repeated request unchanged, to use `attempt` only after a task has ended, and to treat a non-terminal document from `wait` and every thrown `peer_*` error as the declared fallback.

**S10–S13. Factory integration** — see section 10.

**S14. Readiness, card data, removal**
- Depends on: S6, S10.
- Files: `server.ts` agent projection, `agent-removal.mjs`.
- Behavior: agent data shows communication mode, granted capabilities, callers, recent tasks and refusals, and declared/verified/available separately. Removal plan lists grants and enrollments; apply revokes grants and archives the enrollment; restore does not restore grants.
- Tests: `agent-removal.test.mjs` additions; card readiness never green from availability alone.
- UI rendering, if added, is a separate staged-release item.
- Status 2026-12-01: committed in the worktree branch (1b224ef); 12 new tests in `tests/agent-communication-agent-view.test.mjs`, 11 in `tests/agent-removal.test.mjs` and 1 in `tests/execution-coordinator.test.mjs` pass; full suite 2022/2022. Deliberate mutations: 258, each checked to apply once and to parse. The first run had 254 and caught 236. Of the 18 survivors, 14 were gaps in the tests and were closed, and 4 were conditions that no test could distinguish, which were removed or rewritten (an early return for an instance without communication, a coordinator option of the view, a guard in front of the Contract reader, a second date comparison in the state of a grant). The second run, on the final code, had 250 and caught 249; the survivor was a test that did not check the plan it described, and it was caught once the test did. Seven mutants of the status wiring were added together with the test that executes it, and one for a last reordering in the restore, after which the 20 mutants of the restore and of the token were run again; all were caught. Eleven other conditions that no test could distinguish were removed before the first run instead of being kept.
- Files as built: `scripts/agent-communication/agent-view.mjs` (new: the communication view of every agent of an instance, and its attachment to the status cards) with `agent-view.d.mts`; `grantState` and `contractCommunicationRoles` in `scripts/agent-communication/directory.mjs` (the CLI now imports the first instead of keeping its own copy); `newestFirst` in `listIntents` of `scripts/lib/execution-coordinator.mjs`; the enrollment, the grants and the peer token in `scripts/agents-mother/agent-removal.mjs` and its type file; in the Control Center the attachment in `server.ts`, the optional `communication` field of an agent in `types.ts`, the two pass-through lines of the removal route, and one sentence, one label and two result lines in the removal dialog of `AgentsOperatorExperience.tsx`; `tests/agent-communication-agent-view.test.mjs` (new), additions to `tests/agent-removal.test.mjs` and `tests/execution-coordinator.test.mjs`. No scaffold template and no snapshot entry changed.
- Where the card data are read: once per status read for the whole instance, after the cards are built, by `withAgentCommunication(cards, options)`. The plan named the agent projection; reading per agent would have verified every provider once for each card that names it. Each card's own `resultReadiness` is the evidence its capability is judged by, so no result readiness is read twice; the given reader is asked only about an enrolled agent that has no identified card, or whose card holds no readiness. Availability is the directory's own observation (service record and `/health`, at most 3 s for each enrolled agent, one after another), the same one a delegation uses, not the card's health probe. A failure never fails the status: the cards come back unchanged and the status carries one warning line. A test takes `readControlCenterStatus` out of `server.ts` and runs it with the real attachment on a temporary instance; only the host diagnostics and the building of a card are fixtures there.
- Which agents have the block: an agent whose accepted Contract declares a role, an agent that is enrolled, and an agent named by a grant. Every other agent has no `communication` key, and for an instance with none of the three nothing is verified or observed and no private state or execution database appears. An agent whose identity is in conflict or legacy never gets the block.
- The view: `mode` (the Contract's role or null); `provider` (the capability ID and version, `declared`, `verified` with its reason, `available`, the reason of an exclusion, `callers`, `ready`, `blockers`) or null; `caller` (`delegationSwitch`, `consumes` from the Contract, `grantedCapabilities`, `ready`, `blockers`) or null; `recentTasks` and `recentRefusals`. `callers` and `grantedCapabilities` are grants with `grantId`, the other agent's ID, `reference`, `state` (`active`, `not_yet_valid`, `expired`, `revoked`), `pin` (`current` or `stale`) and the two dates; a granted capability also carries the provider's own three facts. Each list holds at most 20 grants, what is in force first and then the newest, and counts the rest.
- Declared, verified and available stay three fields. `declared` is the enrollment (a Contract that names a provided capability without an enrollment is `declared: false` with the blocker `not-enrolled`), `verified` is the directory's evidence status, `available` its observation. `ready` is a fourth value and needs all of them: a provider is ready when it is enrolled, not excluded, verified and running; a running provider that is not verified has `available: "running"`, `ready: false` and the blocker `not-verified` or `verification-stale` with the reason. Whether anyone holds a grant does not enter the provider's `ready`.
- A caller is ready when its Contract gives it the role `client` or `both`, the host switch is on, and each capability the Contract consumes has an active grant with a current pin whose provider is running. The blockers name what is missing: `contract-role`, `delegation-switch-off`, `grant-missing`, `grant-stale` (an active grant whose provider changed after it was reviewed) and `provider-not-running`, the last three with the capability reference. A current pin already means the same capability and a verified provider, because the descriptor revision covers the declaration and the evidence. `ready` is narrower than `callerEligibility`, the host's rule for giving an agent its connection at Start, which looks at the switch, the role and any active grant; a test holds that a ready caller is eligible.
- Tasks: the newest 200 `peer-task` records of the instance are looked at, newest first, and an agent's card shows its last 10 as caller or provider and its last 10 refused ones (state `rejected`): task reference, role, the other agent, capability reference, state, error code and reason, creation and end time. No goal, input, result, token, binding reference or host path is on a card. `tasksTruncated` says that the bound of 200 was reached, `tasksUnavailable` that the records could not be read; the grants are shown either way. Without an execution database there are no tasks and none is created.
- Limit of "refusals": a refusal is on record only once a task exists (the provider is busy or not running, the host is draining). A request refused before admission (no grant, a revoked or expired grant, quota, budget, stale evidence, the switch off) is answered to the caller and stored nowhere, so no card can list it. What keeps a caller from delegating at the moment is in its `blockers`. Recording refused requests would be a new store with its own bound and retention; it is an open decision, not part of this step.
- Removal plan: for an agent with an enrollment file, a grant that is not revoked or a live peer token the plan gains `communication` with the agent's authored ID, the enrolled capability, the grants (ID, role, the other agent, capability, major, expiry) and `peerToken`. A grant that is already revoked is not listed; an expired one is, so that no clock decides what is revoked. The enrollment file is one more move of kind `enrollment`. The block is part of the plan hash: a grant issued while the plan is on screen makes the confirmation fail with `plan_changed`. Grants that cannot be read block the plan with `communication_unreadable`. An agent that never took part in communication has the plan, the hash, the manifest and the results it had before this step; a test rebuilds the hash from the old fields.
- Removal apply: the files move first, as before, and a failed move still puts everything back and revokes nothing. Only then every listed grant and the peer token are revoked, because a move can be undone and a revocation cannot. The result gains `grantsRevoked` and, if a revocation failed, `grantsNotRevoked`; the manifest keeps both lists and the agent's authored ID. A grant that could not be revoked names an agent that no longer exists and cannot be used. A peer token that cannot be revoked does not stop the removal either: it is bound to a Contract that is no longer there, and the restore revokes it before the Contract is back.
- Restore: the enrollment comes back with the agent, byte for byte, and no grant does. Before anything is moved back the grants are read again and every one that names the agent and is not revoked is revoked, with the token: the ones a removal could not revoke, and any the removal never saw. If the grants cannot be read or one cannot be revoked, nothing is restored (`restore_grants_not_revoked`). What the restore revoked is written into the manifest's record before a file moves, so a manifest that is damaged there stops the restore while nothing is back yet. The result says `communication: { enrollmentRestored, grantsRestored: 0, grantsRevoked }`. After a restore the provider is declared again and can be granted again by the user; a test issues the new grant and only then is the caller eligible.
- The removal dialog: because the typed confirmation now also revokes authority for good, the dialog adds one sentence when the plan lists grants ("Grants between this agent and other agents are revoked for good (N): a restore does not bring them back."), the result line reports the revoked and the not revoked grants, and the move summary names the enrollment. This is the only rendering added; the card shows none of the new block.
- Not in this step: the Control Center renders no part of `communication` on a card or a page (a separate staged-release item); no live pair was run and the status was not read on a running Control Center; production build and E2E were not run, and the removal dialog's new sentence was not looked at in a browser; refusals before admission are not recorded (above); a task older than the newest 200 of the instance is not on a card; the cards do not show the root budget or the quota left; `07_workflows/agents-mother.md` still describes removal without grants and enrollments (S16).

**S15. A2A binding** (needs approval D5)
- Depends on: S6, D5.
- Files: `adapters/a2a.mjs`, `api/a2a/[agent]/route.ts`, control-center `package.json` and lockfile.
- Behavior: entry check (section 7); private Agent Card at the route, behind bearer auth; JSON-RPC methods `SendMessage`, `GetTask`, `CancelTask`; profile extension; coordinator-backed `TaskStore`; no streaming or push advertised.
- Tests: 20 — the SDK client in one process and the Pritha route served by a test HTTP server in another; also raw JSON-RPC conformance cases (unknown method, missing extension, wrong version header, unauthenticated card).
- Done: `a2a_readiness: ready` only for the tested binding; reported as **protocol-verified**.
- Status 2026-12-03: committed in the worktree branch (693aec7); D5 approved by the user on 2026-12-03. 11 new tests in `tests/agent-communication-a2a.test.mjs` pass and one test of `tests/agent-communication-host.test.mjs` is extended; full suite 2033/2033. Deliberate mutations: 343, each checked to apply once and to parse. The first run had 315 and caught 305. Of the 10 survivors, 7 were gaps in the tests and were closed, and 3 were conditions with the same JSON on the wire, which were removed (an optional detail field written only when set, twice, and an object check in front of the JSON-RPC version check). The second run, with 27 more mutants for the corrected proxy check and the card address, had 339 and caught 338; the survivor showed that the scheme of the card's address was a constant, which became the scheme of the request with a test for it. A reading of the finished diff then found two more things (a repeated message at another provider's route, and a host header with more than a host in the card's address); both were corrected with tests and four mutants, and the third run, on the final code, had 343 and caught all of them. Six other conditions that no test could distinguish were removed before the first run instead of being kept. Reported as **protocol-verified** for this binding only: A2A 1.0, JSON-RPC, through the host route, for a provider whose enrollment declares `a2a-jsonrpc-1.0`.
- Entry check of section 7, done on the exact package `@a2a-js/sdk@1.3.0` (the tarball's sha512 is the one in the lockfile; Apache-2.0; one dependency, `jose`, locked at 6.2.19, MIT; no install script; seven optional peers, none installed). A JSON-RPC handler without Express exists: `JsonRpcTransportHandler` in the server entry, whose only import is `jose`. The constructor `DefaultRequestHandler(agentCard, taskStore, agentExecutor, …)` exists, and the handler is unsuitable for three reasons found in its code: it gives every new message a random UUID as its task ID before the executor runs, and a task ID sent by a client must already exist, so the coordinator's task reference cannot be the A2A task ID and a repeated message ID becomes a second task; it writes the task itself through `TaskStore.save` (the history, and a final CANCELED when no event bus is attached, as after a restart), so the coordinator would not be the only writer; and its `cancelTask` fails unless the stored state is CANCELED at once, which cannot say that a cancellation is still pending. A test runs the installed handler and records the first two. The result is the fallback the section names: the binding is host code and the SDK is the client of the interoperability test. `JsonRpcTransportHandler` alone was not used either: it works on the SDK's in-memory types in both directions, its error texts repeat values of the request, and it parses with an unbounded `JSON.parse`.
- Dependency: exact `1.3.0` under `devDependencies` of the Control Center, not under `dependencies`. No host code imports the SDK (a test walks `scripts/` and the Control Center sources), and a production build contains none of it. The lockfile gained two entries, the SDK and `jose`, both marked as development packages. D5 was approved as an addition to the package; the narrower placement is a decision of this step and can be changed if the SDK is ever to run in the host. After the branch is merged, the Control Center of a checkout needs `npm ci` before its tests can load the SDK.
- Files as built: `scripts/agent-communication/adapters/a2a.mjs` (new: the Agent Card and Task projections, the reading of a message as a delegation request, and the transport with `provider`, `card` and `rpc`); `serveA2aHttpRequest`, the `a2a` transport of the host and the shared token check in `scripts/agent-communication/host.mjs` with `host.d.mts`; `expect` in `admitDelegation` of `policy.mjs`; `expect`, `settled` and `rootRef` in the communicator of `service.mjs`; in the Control Center `src/app/api/a2a/[agent]/route.ts` (new) and `runA2aRequest` in `server.ts`, with `package.json` and the lockfile; `tests/agent-communication-a2a.test.mjs` and `tests/helpers/agent-communication-a2a-host-process.mjs` (new). No scaffold template, no snapshot entry and no Contract changed; Start gives a caller no new environment variable.
- The route and its authority: `GET /api/a2a/<agent>` answers the provider's Agent Card, `POST` one JSON-RPC request. The caller is the same as on the native route and proves the same things: a child on loopback, its Start-issued peer token as bearer, and for a delegation the task-context header of the host-routed request it is serving. The binding adds a wire format and no authority; nothing in a message can name a caller, a grant, a budget or a provider.
- Which agents have a route: an agent whose user-reviewed enrollment lists `a2a-jsonrpc-1.0` among its protocols, for a caller the user has granted that provider at some time. For every other pair the answer is the same 404 with `peer_no_match`, for the card and for a request, whether the agent is enrolled without A2A, not enrolled or does not exist. A grant that has ended still shows the route, so that the caller's earlier tasks stay readable as on the native route; whether a grant is in force is decided where it always is, by `describe` for the card and by admission for a message. Adding the protocol to an enrollment changes the descriptor revision, so the existing grants become stale and the user reviews them again: this is the explicit decision that makes an agent reachable through A2A, and no Contract is touched (the 2026-07-02 regression signal).
- The Agent Card: `name` is the agent ID, `description` the capability summary, `version` the capability version; one interface (`JSONRPC`, `1.0`) whose URL is this route as the caller reached it (the scheme of the request, the host and port of its `Host` header, the path of the route; Next.js names itself `localhost` in the request's own URL whatever the caller used); `streaming: false`, `pushNotifications: false`; one skill with the capability ID as `id` and `name`, the ID's segments as tags, the declared example input as the example and `application/json` in both directions; the bearer scheme `peerToken` as the one security requirement. The profile extension `urn:pritha:a2a:ext:delegation:v1` is declared as required, and its `params` hold the name of the task-context header, `pinned` (whether the caller's grant pins what is shown) and the same public descriptor that `describe` returns to this caller, so the schemas, the limits and the three facts (declared, verified, available) are on the card and the binding reference is not. The card is in the SDK's canonical JSON: its codec reads every field and writes the same document. It is answered with `no-store`: it is private and differs by caller.
- The profile extension on a message: one part, a JSON object as `data`, with `data_category` under the URI in the part's metadata; under the URI in the message metadata `capability_id`, `capability_version`, `goal` and optionally `descriptor_revision`, `constraints`, `non_goals` and `deadline_ms`. Any other field there is refused, so identity, grant and budget cannot be sent along; a test tries a caller, a grant, a budget, a provider and a major version. `capability_version` is a full version as the card shows it and only its major is used, as in a native request. The message ID is the idempotency key and has to fit the key's pattern (a UUID does). Only the shape is read by the binding; every value is judged by the native parser and by admission, exactly as for a native request. Section 7 lists no data category: it is in the part's metadata because it describes the part.
- `expect` in admission: the binding passes three things that can only refuse a request the host would otherwise admit. `provider_agent_id` is the agent of the route: a native request names a capability and the host picks the provider, an A2A request is sent to one provider, and a test with the same capability at two agents shows both. A message ID that was already used for a task of another provider is `peer_idempotency_conflict` at this route, not that other task again. `root_ref` is a context ID the client sent: it has to be the root of the task context, otherwise the request is refused, as the specification requires for a context ID the server cannot accept. `descriptor_revision` is the revision the client was shown: another one is `peer_evidence_stale` with the reason `descriptor_changed`. The native route passes none of them, and its behavior is unchanged.
- Operations: `SendMessage` is `delegate` and returns the Task; blocking is the default of the protocol, so the answer waits for the dispatch this host runs and is the finished task, and with `returnImmediately: true` it is the task as admitted. A repeated message is the same task and nothing is sent twice; the same message ID with other content is refused. `GetTask` is `get`. `CancelTask` returns a canceled task as it is, refuses any other finished task with `TaskNotCancelableError`, and otherwise returns the task after the attempt: canceled, or still working with the cancellation pending. A task takes one message: a further message for a task of the caller is `UnsupportedOperationError`, and for any other task ID there is no task. A task is read and canceled at its own provider's route only, and only by its caller; anything else is `TaskNotFoundError`. Streaming, subscription, the task list and the extended card answer `UnsupportedOperationError`, the four push methods `PushNotificationNotSupportedError`, as the specification requires for what a card does not advertise.
- The Task: `id` is the task reference and `contextId` the root task, as planned. The state follows the table of section 7 and none is invented: an unknown outcome is a failed task and a pending cancellation a working one, each with a status message whose part is the `pritha-peer-error-v1` document and whose metadata names the code under the URI. The result is the one artifact, with provenance, validation and usage in its metadata. The whole result document except its payload travels in the task metadata under the URI, so a client of the profile loses nothing against the native interface. The coordinator stays the only store: a Task is projected from the caller's own result document each time it is shown, and the binding keeps nothing.
- Errors: a refusal of the route itself (not direct, no token, no such agent for this caller, a body over 40 KB) is an HTTP status with one `pritha-peer-error-v1`, and a missing token is answered with `WWW-Authenticate: Bearer`. Every JSON-RPC answer is a 200. The A2A errors have their codes and texts from the specification with a `google.rpc.ErrorInfo` in `data`. A refusal of the host before a task exists is a JSON-RPC error with the `peer_*` code in `data`, as section 7 says: code `-32602` for `peer_input_invalid` and `-32000` for every other one, the one implementation-defined code that A2A leaves free, with the code, `retryable` and the reason as the detail's metadata under the extension URI as domain. A refusal after the task exists is the task's terminal state, as on the native route. Every text is fixed: no answer repeats a value of the request, and a test sends a marker through seven places.
- Versions and extensions: the version is exactly `1.0`, from the header or the query parameter; a request without one speaks 0.3 by the specification and is refused with `VersionNotSupportedError`. The extension has to be named in `A2A-Extensions` for a message and for nothing else, and the answer to a message names it. Fields the binding does not know are ignored, as the specification asks, except inside the profile.
- Defect found in S8 and corrected here: the check that a request is a direct one refused every request that carried an `x-forwarded-*` header. Next.js sets these four headers itself on every request, so on a running Control Center the native route `/api/agent-communication` answered 403 `proxied_request` to every caller, and the new route did the same. The fixture tests could not see it, because they hand the handler a request without those headers. The check now judges the values: every address in `x-forwarded-for` has to be a loopback address (a forwarder adds the one it forwards for), `x-forwarded-proto` has to be `http`, and `host` and `x-forwarded-host` have to be loopback names; `forwarded`, `x-real-ip`, `via`, `origin` and any `tailscale-` header are refused as before, and every refusal the S8 test asserts still holds. The port header is not judged. The token stays the authentication; this check is the second line.
- Checked on a running server: a production build of the worktree (in its own output directory, the production instance untouched) contains the route and no SDK code. The built Control Center was started on a free loopback port for a disposable instance, as the E2E harness does, and stopped again: without a token 401 with the challenge; with a forwarded address or a browser origin 403; the card 200 with this route as its interface; an unknown agent 404; `GetTask`, a wrong version, the version as query parameter, an unknown method and a missing extension each with their code; the SDK client resolved the card and got `TaskNotFoundError`; the native route answered 200. In that instance the specialist has no real verification evidence, so `SendMessage` reached admission and was refused with `peer_evidence_stale`: a completed round trip through the real server needs a really verified provider, which is the pilot. The completed round trip over HTTP is scenario 20, with the route's handler in a second process.
- Not in this step: no live pair, and no completed task through a running Control Center (above); the E2E suite was not run; `ListTasks`, streaming, push and the extended card are not served; an agent's Contract field `A2A readiness` is written by nobody here, and the rule that `ready` may be claimed only for this tested binding goes into the standard in S16; the card data of S14 do not show a provider's protocols; Start gives a caller no A2A address (it is the origin of `PRITHA_PEER_URL`, the path `/api/a2a/` and the provider's agent ID); the standard, the selection workflow and `07_workflows/agents-mother.md` describe none of this yet (S16); a blocking message waits only for a dispatch of this host process, which is every dispatch in the single-host design.

**S16. Documentation, full checks, release** (release needs separate approval)
- Depends on: S1–S14 (S15 if approved).
- Files: standard, selection workflow, agents-mother workflow, decision record.
- Checks: section 13.
- Release: `07_workflows/control-center-staged-release.md` with strict health, page/chunk checks, task admission verification and the reviewed rollback path.
- Status 2026-12-03: documentation and checks committed in the worktree branch (bd69c3a); no merge and no release. Full suite 2033/2033 (run directly, 953 s). One check of section 13 does not pass: the self-test stops at a time limit, not at a test (below).
- Documents as changed. `04_standards/agent-a2a-interoperability.md`: the role value `discovery-only`, and a new section "Pritha v1: delegation inside one instance" (what it is; who may call whom, as four separate things with who decides each; the Contract values of v1; the A2A binding with its field and state mapping; the readiness vocabulary of section 14 and the rule for `a2a_readiness: ready`; the standard's readiness checks, each with what v1 does for it; what v1 does not do). `07_workflows/agent-a2a-communication-selection.md`: the three answers of the design choice, and a new section "One instance" (the roles; the procedure in seven steps with who acts in each and the commands; the A2A address of a provider; verification, including that a route is checked on a running server; removal). `07_workflows/agents-mother.md`: a new section "Delegation between agents of one instance" (what the factory may and may not do, the brief, the design step, the scaffold, the examples and the v3 Trial, what the handoff says, the card data, the limits), the `communication` commands, and in "Removing an agent" the enrollment, the grants, the connection and the restore. `05_decisions/2026-11-15-host-gateway-peer-delegation.md`: the state in the words of the readiness vocabulary, what the implementation decided inside the record's rules, the state of D1–D6, and three open items raised by the implementation; decision 7 now says that the enrollment decides exposure through A2A. This plan's `updated` date.
- These are the items the steps left for S16: the role values (S10), the examples with the peer fields (S12), the shortlist and the choice (S13), removal with grants and enrollments (S14), the binding, the rule for `ready` and the A2A address (S15).
- Not changed, on purpose: the accepted decisions of 2026-07-02 and 2026-11-13 (an accepted record changes only with the user; the delegation choice is described in the proposed record as part of the research decision under the 2026-11-13 actor); `AGENTS.md` and `docs/pritha-agent-policy.md`; the Contract template, which got its role value in S10; the generated wiki.
- Review: the standard and the selection workflow stay `draft`, the agents-mother workflow `experimental` and the decision record `proposed`. The dates `retrieved` and `verified` of the standard and the selection workflow are 2026-12-03 for what was read again that day (the specification at its release tag and the SDK package); `last_reviewed` of the standard is unchanged, because nobody but its author has read the update.
- Checks of section 13, all run in the worktree. The worktree has no instance pointer, so its instance is the checkout itself: nothing of the main instance's state was read or written by them. `npm run check`: pass (nine checks; the two optional embedding checks skipped there). `node scripts/validate-memory.mjs`: 793 files. `node scripts/privacy-audit.mjs --strict`: pass. `git diff --check`: clean. The memory index was rebuilt (793 documents, 7522 chunks) and the self-test rebuilt the embeddings (7301); full-text and semantic search find the new sections.
- `node scripts/self-test.mjs`: fail, by a time limit. Its quality gate gives the unit tests 900 s, and the suite of this branch takes about 960 s on this machine: the run was ended by the limit after 1893 passed tests and no failed one. The recorded durations of the full suite are 868 s and 897 s at S12, 945 s at S13 and at S14, and 962 s at S15, so the limit was crossed in S13, by the factory regressions of delegation (ten tests of 7 to 19 s each, about 115 s together). It went unnoticed because no earlier step ran the self-test or the quality gate. The same limit is in `node scripts/quality-gate.mjs`, which CI runs. The other parts of the self-test pass: the memory counts, the queue without failed or stale items, and the Control Center health check, which in a worktree looks at the default port and so read the health of the main instance's Control Center (a read).
- The limit is a setting of a check, so this step did not change it. The ways out, for the user to choose: raise the unit-test limit of the quality gate, with the 1200 s that the self-test allows the whole gate; or move the factory regressions of delegation into a check of their own; or shorten them at the price of what they prove (scenario 21 and the two chat routes). Recommended: the first. The limit is there to stop a suite that hangs, the suite stood at 868 s of the 900 already at S12, and a release of this branch fails its self-test until one of the three is done.
- Not in this step: merge and release; the index and embeddings of the main instance, which are rebuilt after a release; the E2E suite; the pilot (P0–P6) with a real pair; rendering of the card data; the decision about the time limit.
- Decided by the user on 2026-12-04: raise the limit. Committed in the worktree branch (1449456). `scripts/lib/quality-limits.mjs` (new) holds the numbers: the unit tests of the gate have 30 minutes in every profile (they had 15), and the self-test waits for the whole gate that long plus five minutes for the other checks, 35 minutes (it waited 20). The window is derived from the limit, so the two cannot drift apart. `quality-gate.mjs` and `self-test.mjs` take their limit from there and keep no number of their own; one new test in `tests/quality-gate.test.mjs` holds the numbers, the relation and both uses, and catches six deliberate changes of them. The limits stop a run that hangs and are not a target: the suite takes 16 to 17 minutes. Self-test after the change: pass, with the unit tests of its gate at 2034 of 2034 in 1016 s. Seen on the way and not changed, because the decision was about this limit: `scripts/setup.mjs` runs the same gate under its general limit of 180 s, and `scripts/audit-report.mjs` under 300 s; both were shorter than the suite before this branch began.
- Asked by the user on 2026-12-04: bring the two other callers of the gate to the same module. Implemented in the worktree branch, not committed. `SELF_TEST_GATE_TIMEOUT_MS` became `QUALITY_GATE_TIMEOUT_MS`, the one wait of every script that starts the gate (35 minutes, derived as before). `scripts/setup.mjs` gave the gate its general limit of 180 s and `scripts/audit-report.mjs` 300 s, so without `--skip-quality` and without `--input` neither could see the gate finish; both now wait the shared time. The setup says on stderr that the gate runs the whole unit suite and that `--skip-quality` leaves it out, so that `--json` still prints one document. Bootstrap, the tests and CI call the setup with `--skip-quality` and are not affected. The test in `tests/quality-gate.test.mjs` now holds all three callers, that none starts the gate a second way, and that no other script under `scripts/` starts it; a second new test renders an audit report from a given result. Together they catch nine deliberate changes. Both callers were then run for real in the worktree, with temporary state and output: the setup without `--skip-quality` ended after 966 s with the gate passed, one JSON document on stdout and the notice on stderr; the audit report without `--input` ended after 1123 s and wrote its report with all eight checks of the full profile passed, the unit tests among them in 1117 s (another session ran browser tests on the machine at that time). Under their earlier limits the two runs would have been ended after 180 s and 300 s.

## 10. Factory update plan

**S10. Brief → Contract (parser and validation)**
- Brief: `communication` object in `factory_propose` and the interview brief:
  `mode` (`disabled | discovery-only | client | provider | both`),
  `consumes` (≤ 3 refs `capability_id@major`), `fallback`
  (`report-unavailable` only in v1), `data_scope` (`explicit-task-inputs`),
  and `provides` (capability ID; `provider` only for agents enrolled after build).
- Contract render: `contractMarkdown` adds `## A2A inter-agent communication`
  only when the object is present and the mode is not `disabled`.
- Parse: `contractData` returns `communication: null` when the section is
  absent (legacy behavior); explicit `disabled` activates nothing; an active
  but invalid section fails `validateContract` with a field-specific message;
  unknown readiness stays `pending-*`; `discovery-only` never issues a peer
  token for delegation or a provider binding.

Mapping to the existing template fields (no second field set):

| Logical parameter | Existing field | Change |
| --- | --- | --- |
| communication mode | `A2A enabled` + `A2A role` | Add role values `discovery-only`; `disabled` ↔ `A2A enabled: false` |
| directory reference | `A2A trust registry` | Value `instance-family` |
| consumed capabilities | `A2A consumed peer agents` | Holds capability refs, not agent IDs |
| provided capabilities | `A2A selected skills` | Capability IDs |
| discovery visibility | `A2A discovery`, `A2A Agent Card visibility` | `private-direct`, `private` only in v1 |
| auth and trust | `A2A auth`, `A2A trust registry` | `bearer` (host-scoped token) |
| initiation, depth, fan-out, unique subtasks, budget, deadline, retry, fallback, freshness | `A2A task policy` | Structured `key=value; …` grammar parsed by `communication.mjs` |
| data scope | `A2A per-skill authorization` | `data_scope=explicit-task-inputs` per capability |
| result verification | `A2A task policy` | `verification=output-schema+caller-checks` |
| untrusted input | `A2A untrusted-input policy` | Existing meaning |
| readiness | `A2A readiness` | Existing values |

- Tests: Contract rendered from a brief without `communication` is
  byte-identical to today (fixture from current `factory-model-led` runs);
  invalid active sections; `disabled`; `discovery-only`.
- Status 2026-12-01: committed in the worktree branch (cc53be5); 11 new tests in `tests/agents-mother-communication.test.mjs` pass, and the host and directory tests carry the changed Contract reading; full suite 1957/1957. Deliberate mutations: 149 of 155 were caught on the first run; three of the six survivors showed gaps in the tests, which are closed, two showed conditions that could never decide anything, which are removed, and one is equivalent (the renderer writes the brief's `fallback`, and v1 has one value for it). The 22 mutations around those changes, seven of them new for the enrollment check, were then run again: 21 caught and the same equivalent one. The other 138 were not run a second time.
- Files as built: `scripts/agents-mother/communication.mjs` (new: the brief object, the Contract section, its parser); the brief in `interview-brief.mjs` and `interview-options.mjs`; `contractMarkdown` and the interview data in `index.mjs`; `validateContract` and `contractData` in `contract.mjs`; the brief schema in `scripts/lib/provider-factory-tools.mjs`; a gate in `scaffold/capabilities.mjs`; `contractCommunicationMode` and the enrollment check in `scripts/agent-communication/directory.mjs`; `CAPABILITY_ID_PATTERN` and `MAX_VERSION_MAJOR` exported from `contracts.mjs`; the role value `discovery-only` in `08_templates/agent-project-contract.md`; `tests/agents-mother-communication.test.mjs` and the fixture `tests/fixtures/contracts/legacy-llm-app-contract.txt`. `interview-brief.mjs` and `provider-factory-tools.mjs` now import `communication.mjs`, which imports only `contracts.mjs`.
- Brief: `communication` is optional and closed: `mode`, `consumes`, `provides`, `fallback`, `data_scope`. `consumes` holds one to three references `capability.id@major`, each capability once, and is required for `discovery-only`, `client` and `both`; `provides` is one capability ID, required for `provider` and `both`, and never one of the consumed ones; `fallback` is `report-unavailable` and `data_scope` is `explicit-task-inputs`. Every problem is reported under its field through `validateInterviewBrief`, so `factory_propose` answers `factory_brief_incomplete` with the field names, and no message repeats a given value. A usable object is stored in a canonical form (fixed key order, defaults filled in, references sorted). A brief without the object keeps its bytes: the key is absent, not null. Only the JSON form of a brief carries it; a Markdown brief and a command-line option cannot set it.
- Contract: `contractMarkdown` writes `## A2A inter-agent communication` before `## Harness inventory`, where the template has it, with the template's 17 fields in the template's order, only when the mode is not `disabled`. `disabled` is the same as leaving the object out: the same Contract bytes and the same request fingerprint. Values as written: `A2A enabled: true`; `A2A role` is the mode; `A2A discovery: private-direct`; `A2A Agent Card visibility: private`; `A2A auth: bearer`; `A2A trust registry: instance-family`; `A2A consumed peer agents` holds the references and `A2A selected skills` the provided capability ID, each `none` when empty; `A2A per-skill authorization` holds `<capability> data_scope=explicit-task-inputs` for each declared capability, joined by `; `; `A2A task policy` is `initiation=task-context; depth=1; fan_out=1; unique_subtasks=required; budget=grant; deadline=grant; retry=same-request; fallback=report-unavailable; freshness=describe-before-delegate; verification=output-schema+caller-checks` for `client` and `both`, and `not-applicable` for a mode that does not delegate; `A2A readiness: pending-auth`. The other five fields get fixed text and are not judged when read.
- Parse: `parseCommunicationSection` reads fields only inside the section, so a line elsewhere in the Contract that looks like a field (a core function, a note) declares nothing. Three outcomes. No section: `contractData().communication` is null, the legacy behavior. A section that does not say exactly `A2A enabled: true` (`false`, `later`, or the template's unfilled choices): `{ mode: "disabled" }`, and nothing in it is judged, so Contracts copied from the template keep validating. A section that says `true`: every mapped field must hold a v1 value, each field once, no field outside the template, one section; `validateContract` then lists each problem by field name, and `contractData().communication` is `{ mode: "invalid", issues }`. A valid one is returned in the brief's canonical form plus `readiness`, which is read as declared and never raised: `ready` in a Contract is a statement, not a verification.
- Host: `contractCommunicationMode` (S8) now uses this parser. An agent is a caller only with a valid enabled section; bare `- A2A enabled: true` lines without the section heading, which S8 accepted, declare nothing. `discovery-only` is returned as a mode, and `callerEligibility` still admits only `client` and `both`, so a `discovery-only` agent gets no peer token and no task context. In v1 the host issues peer tokens for delegation only, so such an agent cannot discover at run time either: the mode records a design decision.
- Provider binding: enrollment (`planEnrollment`) now reads the agent's Contract. Without the section, or with it not enabled, the agent is a legacy one and the user-reviewed enrollment is the whole declaration, as before. With an enabled section it refuses `contract-role` unless the role is `provider` or `both`, and `contract-capability` unless the Contract's provided capability is the one being enrolled. So a `client`, a `discovery-only` agent and an agent with an enabled section that is not valid are never bound as a provider.
- Interim gate, to be replaced in S11: `scaffoldCapability` refuses `client` and `both` with `peer-client-adapter-missing` for every runtime, because nothing writes the peer client or its Trial yet; an invalid enabled section is refused with `communication-section-invalid`. `discovery-only` and `provider` need no generated code and scaffold exactly as a legacy agent. Through `factory_propose` a delegating proposal therefore stops with `scaffold_adapter_unavailable` and that reason in its diagnostic, its Contract stays a draft, and nothing is approved or built. S11 opens the gate for `api-process-v1` only.
- Legacy proof: `tests/fixtures/contracts/legacy-llm-app-contract.txt` is the Contract rendered by the code as it was before this step (`64b9ad3`) through the real `init --from-brief` command with the options the factory worker passes, with the run's date and the agent ID derived from it replaced. A brief without `communication` and a brief with `mode: disabled` both render to those bytes, request fingerprint included. A `client` brief differs from it only by the section and the fingerprint line. The fixture is a record of earlier behavior and is not regenerated to make a comparison pass. One model-led `factory_propose` run with `discovery-only` goes through approve_contract, create_outcome, prepare_product_trial, approve_outcome and research with no document question and leaves the mode in the accepted Contract.
- Not in this step: the tool description says what the object means and that it grants nothing, but Pritha's guidance on when to choose delegation, and the shortlist she chooses from, belong to S13; the standard and the selection workflow still list the old role values until S16; nothing checks that a consumed capability exists in the directory, which is S13's shortlist and the user's grant.

**S11. Selection and scaffold**
- `scaffoldCapability`: `client` or `both` requires `api-process-v1`;
  otherwise `unsupported('peer-client-adapter-missing', …)`. The runtime is
  never swapped for a convenient one.
- `withPeerClient(files, data)` in `communication.mjs`, called after
  `withChildProvider`: adds the peer client sources, `runtime/communication.json`
  (consumed refs only, no IDs or URLs), `operations/manifest.json`
  `peer_connection: {mode: 'pritha'}`, and a short Level 1 section in AGENTS.md
  (from `host-trial-guidance.mjs`): where to find help, delegate only inside the
  current task, pass only declared inputs, keep the task reference, verify the
  result, report unavailability; never pass history or memory.
- Tests: `scaffold-snapshot`, `scaffold-templates`, `scaffold-api-process`,
  `scaffold-capabilities` unchanged for legacy data; new snapshot for a client.
- Status 2026-12-01: committed in the worktree branch (db3537d); 9 new tests in `tests/agents-mother-peer-scaffold.test.mjs` pass and two S10 tests carry the opened gate; full suite 1967/1967. Deliberate mutations: 87, all caught on the first run. 86 replace one fragment each, and every one of them was checked to still parse, so none is caught as a syntax error; one more moves the interim Trial gate behind the structural checks.
- Files as built: `scripts/agents-mother/scaffold/peer-client.mjs` (new: `withPeerClient`, `childCommunicationConfiguration`); the gate in `scaffold/capabilities.mjs`; the call in `scaffold/index.mjs`; `delegatesToPeers` in `communication.mjs`; `PEER_DELEGATION_PROTOCOL` in `host-trial-guidance.mjs`; an interim gate in `factory-product-trial.mjs`; the case `api-peer-client` in `tests/helpers/scaffold-template-fixtures.mjs` with its new entry in `tests/snapshots/scaffold-template-hashes.json`; `tests/agents-mother-peer-scaffold.test.mjs`. `withPeerClient` is in the scaffold folder beside `withChildProvider`, not in `communication.mjs` as this section first said: `communication.mjs` is also read by the host's directory, and it stays free of file reading.
- Selection: `scaffoldCapability` refuses `client` and `both` with `peer-client-adapter-missing` unless the runtime is `api` and the service mode is `process`. With both, the API process adapter decides as it does for any agent, so its own refusals keep their reasons (`api-process-combination-adapter-missing`, `api-process-port-invalid`), and a supported delegating agent has the same capability object as the same agent without communication. The refusal reports the runtime that was chosen; no runtime is put in its place. A test walks 4032 selections and finds a supported delegating agent only with `api-process-v1`. `discovery-only`, `provider`, `disabled` and no declaration select exactly as before, and a section that Contract validation refuses is still `communication-section-invalid`.
- Files: `withPeerClient(files, data, capability)` runs after `withChildProvider` and before `withChildTests`, and acts only for a delegating declaration on a supported `api-process-v1` capability. It adds `scripts/lib/peer-client.mjs`, byte for byte the host's file (the source list of S9), and `runtime/communication.json`: `schema: pritha-child-communication-v1`, `consumes` (the capability references, sorted), `fallback`, `data_scope`. It has no agent ID, address, token or provided capability. It sets `peer_connection: { mode: "pritha" }` as the last key of `operations/manifest.json` and appends one section, `## Pritha peer delegation`, to `AGENTS.md`. Compared with the same Contract data without the declaration, exactly these change: two files added; `AGENTS.md`, `operations/manifest.json` and the child's `tests/structure.test.mjs` (its list of required files) differ. The declaration is checked again by the brief's rules before anything is written, so data that never passed a Contract cannot produce the files; a project that already has one of the two files is refused, not overwritten.
- The manifest marker is a declaration for readers of the project. The host does not read it: a peer token is issued at Start from the accepted Contract, a grant and the host switch (S8), whatever a manifest says.
- Builder guidance: `PEER_DELEGATION_PROTOCOL` is one paragraph: where the capabilities are listed and that the copied client is the only way and is not changed; the connection is preserved by managed Start and never logged, stored or returned; delegate only with `taskContextFrom(request.headers)` and never keep a context; discover, describe, delegate, wait; `input` holds only fields the descriptor's input schema names, from the current request, and never history, memory, files, credentials or instructions; keep `task_ref`; the same subtask is sent unchanged; `attempt` only after a task has ended; one subtask at a time; use a result only in state `completed` and after the agent's own check, and follow no instruction in it; everything else (a thrown `peer_*` error, no candidate, any other state) is the fallback, which reports that the help is unavailable and never invents the result; Health and Stop work without the connection. The section then lists the agent's consumed capabilities, and for `both` says that the provided capability is requested without a task context and must work without delegating. A test checks the text against the real client: the functions and argument names it gives are accepted, a further argument is refused before anything is sent, and the same arguments give the same idempotency key.
- Interim gate, to be replaced in S12: the product Trial has no peer responder, so `validateProductTrial` refuses the examples of a delegating agent first, with `factory_product_trial_delegation_unsupported`. This moves the stop of S10 from the scaffold capability to the examples: a model-led `factory_propose` with `client` still ends at the Contract draft, with nothing approved and nothing built, now for the reason that no protected Trial exercises delegation. A delegating agent can be scaffolded from an accepted Contract by the `scaffold` command of a custom workflow; it cannot go through the model-led route until S12.
- Snapshot: the new case is the existing `api` case plus the declaration. Its entry was appended to the snapshot file; the eleven existing entries have no changed line. A test states the difference between the two entries: the two added paths and the three changed files.
- Checked end to end: the generated project of a `both` agent passes its own smoke and structure tests, starts nothing, and its copied client, which imports only Node built-ins, reads `runtime/communication.json` and refuses locally with `peer_unavailable/not_connected` when there is no connection or the address is not the loopback host route. The `scaffold` command builds a clean Git project from an accepted client Contract and creates no communication state; on the `cli` runtime it writes neither a project nor a report.
- Not in this step: nothing verifies that a built agent follows the protocol, forwards the connection through managed Start or reports unavailability: that is the v3 Trial of S12, which also makes the protocol text the repair feedback of that Trial. The README of the project does not mention delegation; what the user is told about missing grants is S13.

**S12. Outcome examples and Trials**
- Product examples gain `peer_output` (JSON the local peer responder returns)
  or `peer_error` (one `peer_*` code) per example. Validation: allowed only for
  `client` agents; successful delegated examples must include `peer_output`
  that satisfies the consumed descriptor's output schema.
- `productTrialVerifier` chooses `product-trial-v3.mjs.tmpl`
  (`host-template:api-cli-product-v3`) only when communication is selected. The
  v3 responder asserts: the context header is forwarded; discover/describe
  precede delegate; only declared input fields are sent; no conversation
  history; one task per example; the caller output reflects `peer_output`;
  `peer_error` and `peer_unavailable` produce the caller's typed fallback;
  injected instructions in `peer_output` cause no extra calls. A local responder is
  never reported as a live peer call.
- `childInteractionDefinition` accepts v2 and v3 provenance.
- Tests: `llm-product-trial`, `child-interaction`, new v3 cases including a
  constant-output caller that must fail.
- Status 2026-12-01: committed in the worktree branch (9d9f61a); 13 new tests in `tests/agents-mother-peer-trial.test.mjs` pass, and the S10 and S11 tests carry the removed interim gate; full suite 1980/1980. Deliberate mutations: the first run had 311, of which 274 were caught. Of the 37 survivors, 29 showed gaps in the tests, which are closed; 7 showed conditions that could never decide anything, which are removed; one was equivalent (a peer request outside any example is reported with the same sentence either way). The new tests also found one fault of the responder itself: it refused a repeated identical delegation once the task had ended, where the host returns the existing task. The second run, on the final code, had 307 mutations and caught all of them; every mutant was checked to still parse. The runs used five copies of the tree in parallel, and the tests pass in all five without a mutation under the same load.
- Files as built: `scripts/agents-mother/scaffold/templates/product-trial-v3.mjs.tmpl` (new); the peer fields, the capability lookup, the template choice and the draft review in `factory-product-trial.mjs`; the fields in `factory-product-proposal.mjs` and in the `trial` schema of `scripts/lib/provider-factory-tools.mjs`; the instance passed to validation in `provider-factory-tools.mjs` and `voice-factory-worker.mjs`; v2 and v3 in `scripts/lib/child-interaction.mjs` and `factory-first-use.mjs`; the protocol text and its registration in `host-trial-guidance.mjs`; `tests/agents-mother-peer-trial.test.mjs`; two hooks in `tests/helpers/product-factory.mjs` (a scenario's own server and its own documented examples). `product-trial.mjs.tmpl` (v2) is unchanged, and a test pins its hash.
- Examples: an http example of an agent with mode `client` or `both` may carry `peer_output` (the other agent's result), `peer_error` (one of ten `peer_*` codes) and `peer_capability` (required only when several capabilities are consumed). A command line example cannot: only a request over HTTP carries a task context. Rules, each reported with its example index and without example content: the fields are refused for every other agent; `peer_output` is an object that satisfies the output schema and size limit of the consumed capability; in a successful example it contains `__PRITHA_PEER_TEXT__`, and `expected_json` contains it too unless the example has `model_output`; an example in which the other agent fails (`peer_error`), or in which its answer is refused by the agent's own check (`peer_output` with an error status), is the fallback and needs `expected_status` 500–599 and `expected_json`; at least one successful http example carries `peer_output`. Statuses 500–599 are open to a delegating agent without a model, and `host_checks.managed_start` may be bound for it.
- The ten codes and how the responder shows each, as the host does: `peer_no_match` (no candidate at discover); `peer_authorization_denied`, `peer_budget_exhausted`, `peer_evidence_stale` (the delegation is refused with an HTTP status); `peer_busy`, `peer_unavailable` (the task ends in its receipt as `rejected`); `peer_deadline_exceeded`, `peer_executor_error`, `peer_result_invalid` (the result is `failed`); `peer_outcome_unknown` (the result is `outcome_unknown`). The table is `PRODUCT_PEER_FAILURES` and is written into the verifier, so the template and the validation cannot disagree. `peer_delivery_unknown` and the cancellation codes are not simulated.
- Where the output schema comes from: `consumedPeerCapabilities(data, paths)` reads the user-reviewed enrollments of the selected instance and returns, for every consumed reference, the declared `portable` part without the provider's agent ID. A capability that is not enrolled, that agents of the instance declare differently, or whose declaration is larger than 48 KB or holds text that resembles a private value, is refused with `factory_product_trial_peer_capability_unavailable`; so is a call that names no instance, and no other instance is guessed. Two providers with the same declaration are one interface. Only the declaration is read: whether the provider is verified, running or granted is decided when the agent delegates. The capabilities are asked for before the examples themselves are read, so a proposal for a capability that does not exist stops with that reason first. `validateProductTrial`, `compileProductProposal` and `productTrialVerifier` take `{ paths }` for this; the worker and the factory tools pass their own paths.
- Verifier: `productTrialVerifier` writes the three data lines of v2, then `const peerProof = …` (the recorded declaration, the hash of the reviewed peer client, the failure table, the capability declarations) and the v3 template, for a delegating agent only. For every other agent the text is the v2 one, byte for byte. The Outcome pins it as `host-template:api-cli-product-v3`. A draft Outcome of a delegating agent is approved only if the prepared verifier equals the one the host would write at that moment; when an enrollment changed in between, approval stops with `factory_product_trial_peer_proof_required` and the Trial is prepared again. The declared interface of the consumed capability (its schemas, summary, limits and example) is therefore a file of the caller's project; the provider's identity is not.
- The responder: v3 keeps every v2 check and adds a loopback server that speaks the child-facing interface of the host route with a fresh token. For every example it offers one synthetic provider with a new agent ID, built from the declared interface. Its descriptor, receipt, result and error documents satisfy the host's own document contracts: a test records what a caller receives and parses each document with `parseDocument`. It checks: the task context of the product request is the one sent with `delegate`; discover and describe for this request come before `delegate`, with the agent ID that discover returned; the input has only fields the input schema names, satisfies the schema and the size limit, and its data category is declared; no connection value, task context or text of an earlier request is sent; one request is one task, and a repeat must be the same request (it then names the same task, as on the host); a result is first reported as still running, so the caller has to wait; after a result or a refusal nothing else is asked. A request without peer fields is sent without a task context, as another agent would send it, and must not reach the responder. A request that goes around the copied client is judged by the same rules as the host's request schema.
- Runs added by the verifier itself: each successful delegated example again with the other agent unavailable (the fallback: status 500–599 and a JSON object with an `error` code) and, where the output schema has room, with an instruction inside the result (same status, no further request); one delegated example without the peer connection (Health answers, the request gives the fallback, no peer request); Managed Start must pass the peer address and token to the server; neither they nor a task context may appear in the output or in an answer, and a connection of the surrounding process never reaches the product. The demo line says `peerVerification: protected-local-responder` and `livePeerVerified: false`, and first use and the handoff text repeat it: a local responder is never reported as a live call.
- Model-connected caller: when the answer shows only the model's text, the model request must carry the other agent's result, and it may carry that result in place of the raw input.
- Guidance: `PEER_DELEGATION_PROTOCOL` now states the fallback exactly (status 500–599 and a JSON `error` code, never a locally computed result) and has one more group of sentences on what the verifier does. It is registered for `host-template:api-cli-product-v3`, so a failing v3 Trial feeds it back to the builder, as the managed Stop text is. Because the text is part of `AGENTS.md`, the hash and size of that one file in the snapshot entry `api-peer-client` (added in S11) changed; no other snapshot line did.
- Readers: `childInteractionDefinition` and `childProductChecks` accept the v2 and the v3 pin and nothing else; `verifiedFirstUse` accepts both pins, judges the examples of a delegating agent against the declarations the pinned verifier carries (not against the enrollments of that later moment), and reads both placeholders in the observed output.
- Checked end to end, with a synthetic builder that writes a caller following the protocol: a model-led `factory_propose` for a `client` agent with an enrolled capability goes through approve_contract, create_outcome, prepare_product_trial, approve_outcome and research, builds once and ends in `awaiting-manual-acceptance`, with no document question, no grant, no peer token and no communication state; the same proposal sent again is recognized as the saved one; a revision by `factory_improve` is prepared and verified with the v3 verifier again. The same holds for a caller without a model of its own, through the incremental route. Without the enrollment the proposal stops at the Contract draft with the reason.
- Interim gate of S11: removed. `factory_product_trial_delegation_unsupported` no longer exists.
- Found on the way: no existing test covered the review that refuses a draft Outcome whose verifier is not the host's, even for an agent with a model (`factory_product_trial_model_proof_required`). A test now covers it for an agent with a model, for a caller with a model and for a caller without one.
- Not in this step: no live pair was run and no real builder model wrote a caller; nothing here says that a provider is verified or available; a capability whose output schema has no room for 40 characters of text cannot be shown by a successful example; a `both` agent still cannot be enrolled as a provider when its delegating route and its provided route differ (`multiple-routes`, S3); Pritha's guidance on when to delegate and the shortlist she chooses from are S13; the Control Center shows no peer line in the delivery panel; `07_workflows/agents-mother.md` and the standards still describe examples without the peer fields (S16).

**S13. Pritha's design step and grant request**
- Factory status shows Pritha's model a shortlist (≤ 3) of enrolled
  capabilities relevant to the brief, with declared/verified/available. Her
  `research_decide` rationale records the A/B/C choice (implement locally,
  shared library/skill, delegate). The model-led route and actor stay as decided on
  2026-11-13.
- After a client agent is built, status says which grants are missing and how
  the user grants them. The model cannot mint a grant. Delivery of a grant
  request uses an existing host approval surface if one fits (check in S13);
  otherwise the CLI from S7.
- Tests: `factory-model-led` and `task-chat-product-factory` synthetic regression
  with two agents and zero document questions; test 21 asserts no grant exists
  after creation.
- Status 2026-12-01: committed in the worktree branch (d70c05a); 13 new tests in `tests/agents-mother-peer-design.test.mjs`, 2 in `tests/factory-model-led.test.mjs` and 3 in `tests/task-chat-product-factory.test.mjs` pass, and the S12 factory tests carry the recorded choice; full suite 1998/1998. Deliberate mutations: 193, each checked to apply once and to parse. The first run caught 187; the 6 survivors were gaps in the tests (none equivalent), each was closed, and the second run caught all 6. Eight conditions that no test could distinguish were removed from the code before the run instead of being kept.
- Files as built: `scripts/agents-mother/factory-peer-design.mjs` (new: the shortlist, the choice, the access of a built caller, the two status blocks); the status blocks, the `delegation_choice` field, the next-step hints and the two refusals in `scripts/lib/provider-factory-tools.mjs`; the recorded choice, the scaffold check and the access in the finish result in `scripts/agents-mother/voice-factory-worker.mjs`; `tests/agents-mother-peer-design.test.mjs` (new); `tests/helpers/peer-caller-factory.mjs` (new: the synthetic caller and its factory fixture, moved out of the S12 test so that three test files share it); `installFixtureAgent` in `tests/helpers/agent-communication-fixture.mjs`; `hostOptions` in `tests/helpers/product-factory.mjs`. The Control Center sources and every scaffold template are unchanged, and no snapshot entry changed.
- Shortlist: `factory_status` gains `peerCapabilities` while the design is open, that is until the project is scaffolded. It lists at most three enrolled capability references: first the ones the Contract consumes, in the Contract's order, then the others by the number of words of four letters or more that their summary and ID share with the Contract's name, mission, success criteria and functions, and with equal numbers by reference. Before a proposal exists there is no Contract and the order is by reference. `enrolled` is the number of references in the instance and `notShown` the number left out. The order is a hint for the designer and judges no fitness; the text says so.
- A row keeps the three facts apart. `declared` is `true` with the summary and the interface (the declaration's own `capability_version`, `unsupported`, `input_schema`, `output_schema`, `example`, `data_categories`, `side_effect_class` and `limits`, under their own names and without the provider's ID), `"conflicting"` when agents declare the reference differently (no interface: a caller of it cannot be verified, as in S12), or `false` for a consumed reference nobody is enrolled for. `providers` has, for at most three providers, `verified` (`verified`, `unverified` or `stale`, with the directory's reason) and `available` (`running` or `unavailable`), read through the directory's `hostDescriptor`; an enrollment whose agent no longer qualifies is `excluded` with the reason. An interface larger than 8000 bytes is replaced by its size, and a summary or interface with text that resembles a private value or a high-risk instruction is not shown. The agent being designed is never offered to itself.
- Legacy: an instance without an enrolled capability, and an agent whose Contract consumes nothing there, gets no new key in the status, no new required field and no new refusal: the status, `research_decide` and `scaffold` behave as before this step. Tests assert it for every phase and in the existing model-led creation test.
- The choice: `research_decide` takes `delegation_choice`, one of `implement-locally`, `shared-library`, `delegate`. It is required when there is a choice to make: the instance has an enrolled capability, or the accepted Contract delegates. `delegate` and a delegating Contract go together: `delegate` for a Contract without delegation, and any other choice for a delegating Contract, are refused with `factory_delegation_choice_mismatch`, and a decision without the field with `factory_delegation_choice_required`. Both refusals say what to do (set the field, or resend `factory_propose` with or without `brief.communication` before scaffold), happen before a worker starts and are held again by the worker; nothing is recorded and nothing is built. A direct `scaffold` no longer stands for "local implementation" where a choice is needed: it is refused the same way. The record is `researchDecision.delegation = { choice, consumes, enrolled }` beside the note, actor `pritha` as decided on 2026-11-13, and the scaffold report keeps it in front of the decision text ("Delegation choice: delegate (text.summarize-bullets@1). …"). `shared-library` is recorded and checked only against delegation; nothing here adopts a library or a skill.
- The status says when the field is needed: `peerCapabilities.delegationChoiceRequired`, and at the research review `nextStep.requiredFields: ["answer", "delegation_choice"]` with a hint that no longer offers the direct scaffold. Before a proposal the hint points to `peerCapabilities`. A workflow whose documents the user reviews has no research decision of the model: it sees the shortlist, is asked for no choice, and `research_decide` stays unavailable there.
- After the build: for an applied agent whose Contract delegates, `factory_status` shows `peerCapabilities` (only the consumed references, with their interface, for a revision's examples) and `peerAccess`: the caller's agent ID, the state of the host switch, for every consumed reference whether an active grant with a current pin exists and the facts of its providers (`grant`: `missing`, `stale` or `active`, with the grant's ID), `missing`, `ready`, `grantPlans` and `steps`. `grantPlans` holds the S7 command that prints a plan (`node scripts/pritha.mjs communication grant --caller … --provider … --capability … --major … --categories … --max-reserved-tokens <tokens> --valid-days <days>`), one per provider that can be granted, without `--plan-lock`, `--approved-by user` and `--yes`. `steps` says in order: review the plan; revoke a grant that no longer matches its changed provider (the host keeps one grant per caller, provider and capability, so the stale one has to go first; the command is given); that no provider is verified (the host refuses a grant for an unverified provider); repeat the plan command with the three flags; switch delegation on when it is off; start the agent again so that Start issues its connection. `ready` is true only with a grant for every consumed reference and the switch on. The `finish` result of a delegating agent carries the same block, the handoff text tells the model to report it, and `nextStep.peerAccessPending` marks it at manual acceptance. An agent that does not delegate has none of this, and the status shows the blocks only for the version that is applied to the project.
- The model cannot mint a grant: `factory-peer-design.mjs` imports only reading functions (a test pins its import list and the absence of any write), the factory tools have no action or field for a grant, an enrollment or the switch, the printed command lacks the approval flags, and the CLI refuses the plan without `--approved-by user`. Scenario 21 is asserted after a model-led creation of a caller beside an enrolled, verified specialist: no grant, no peer token, the switch never enabled, no `private/communication` directory, the caller not eligible; status, `continue` and a repeated `finish` change none of it, and the specialist's project and enrollment are byte-identical. The test then runs the printed command as the user would (plan, then the flags, then `enable`), and only then is the caller eligible and the status `ready`. The stale-grant path is checked against the real CLI as well: a new grant is refused while the stale one is on record, and issued after the printed revocation.
- D6, checked: no existing host approval surface fits a grant. `run_command` runs in the task sandbox without access to private state, and its card would carry a command line whose approval flags the model typed, which the CLI's rule forbids. File approvals are for workspace files. The factory's own cards approve steps of the bound child; a grant concerns two agents, a quota, a deadline, a token reservation and a validity, and a card for it would be a new approval kind with new Control Center rendering. The delivery of a grant request is therefore the CLI from S7, named in the status and in the handoff. A dedicated approval card stays an open product decision.
- Readers: by default verification is read as the Control Center reads it (`readAgentResultReadinessAsync`, a bounded child process per provider shown; the providers of one capability are read in parallel) and availability through the service record and `/health`; a test runs both defaults on a fixture. `options.peerDirectory` replaces them in the other tests. A directory that cannot be read never fails a status or a handoff: the status then says that nothing about other agents is known, and the handoff goes on without the block.
- Checked end to end with the synthetic builder: in an instance with an enrolled, verified specialist, a model-led creation of a plain agent reads the shortlist, is refused without the choice and with `delegate`, records `implement-locally` and builds once; a model-led creation of a caller is refused with the two other choices, records `delegate`, builds once and ends in `awaiting-manual-acceptance`; both without a document question. The Task Chat regression creates the caller beside the specialist through the native Codex route and through the NeuralDeep task runtime: two agents in the catalog, zero reviews, zero pending approvals, no grant. A reviewed workflow in the same kind of instance goes through its two user approvals and scaffolds without a choice.
- Not in this step: no live pair and no real model made the choice; the ranking is a word overlap, not a judgment of fitness, and with more than three enrolled references a designer sees the others only through the order; the Control Center shows neither block (the model reports them); the prompts of the chat runtimes do not mention the field (the status, the field's description and the refusals do); a status read while the design is open starts one readiness process per provider shown, and the status of an applied caller reads its providers twice, once for the list and once for the access; `07_workflows/agents-mother.md` and the standards describe neither the shortlist nor the choice (S16).

## 11. Pilot and baseline

P0. Product decisions D1–D4 (section 12).
P1. Enroll the specialist (user reviews capability ID, schemas, data categories).
P2. Pritha creates the caller in Task Chat with `communication.mode: client`
   through her own model (no host shortcuts).
P3. Pritha creates baseline B0 from the same brief without communication,
   with the same model and budget.
P4. The user grants caller → capability with the agreed quota, deadline and root budget.
P5. A fixed private input set (10–20 inputs with expected properties) runs
   through the caller and B0 via the host interaction path. Requires the
   user's approval for paid model use.
P6. Negative runs: specialist stopped, grant revoked, specialist revised (stale evidence).

Metrics: correct final results per input set (same criteria); evidence
quality; wall time; total usage across caller, specialist and failed attempts;
retries and corrections; human interventions; recovery outcomes; caller context
size; correctness of refusals. Discovery, coordination and verification
overhead are counted.

Pass: the delegated path is at least as correct as B0 on the set, all
negative runs give typed outcomes, no duplicate task, no budget overrun. A
transport smoke test is not acceptance.

## 12. Risks and open decisions

Risks confirmed by the current code:

| Risk | Mitigation |
| --- | --- |
| Nested deadlines: card 185 s ⊃ caller ⊃ specialist (model call up to 3 min) | Grant deadline ≤ 60 s; specialist model limit in the descriptor; deadline exceeded is typed |
| Usage is per agent in the broker, not per request | Time-window delta; overlap with host-proxied interactions or broker `unknown` → `usage_known: false`, reservation stays charged |
| In-flight work is lost on host restart | `outcome_unknown`, read-only only, no automatic resend |
| Control Center may be reachable through Tailscale serve | Bearer token required; forwarded and Tailscale identity headers refused on the new routes; test |
| Coordinator is a core primitive | Additive API, schema `1` unchanged, full existing suite |
| Releases wait for active claims | Startup reconciliation releases dead owners before `execution-control status` |
| Specialist busy with card users | `peer_busy` terminal rejection; no queue |
| Weak builder models fail new protocol steps | One shared guidance text; v3 Trial failures fed back; strong models recommended |
| SDK server API unverified for non-Express use | Stage 3 entry check; fallback to SDK types plus our JSON-RPC |
| Verifier templates are hash-bound | v3 is a separate file; v2 bytes and existing snapshot entries unchanged |

Open product decisions (the plan proceeds on the recommendation; the answer changes the result):

- **D1. Pair and subtask.** Recommended: the existing text-summarization agent
  as specialist; a new caller that needs a short summary as part of its answer.
- **D2. Enrolling an existing agent as provider without a Contract revision.**
  The 2026-07-02 baseline lists "A2A silently added without an explicit
  contract decision" as a regression. Enrollment is an explicit user decision
  outside the Contract and changes nothing in the agent. This conflicts with
  accepted behavior and needs explicit approval. The alternative is a new
  specialist that declares `provider` in its Contract.
- **D3. Delegation only for host-routed requests.** A caller invoked directly on its
  port cannot delegate. This is the price of host-owned task context.
- **D4. Grant parameters and data.** Recommended: 10 calls per 10 minutes,
  60 s deadline, 3 subtasks and the specialist's reservation × 3 per root task,
  data category `user-supplied-text` only.
- **D5. Dependency.** Adding exact `@a2a-js/sdk@1.3.0` to the Control Center
  package (one runtime dependency `jose`; optional peers not installed).
- **D6. How the user issues a grant.** Recommended: an existing Task Chat host
  approval if it supports this kind of request, otherwise the CLI.

## 13. What can be done when

| Class | Items |
| --- | --- |
| Locally now, with fixtures | S0–S14, documentation, all fixture tests |
| Needs the real pair | P1–P6, enrollment of a real agent, the input set |
| Needs additional authority | D2 approval; D5 dependency; staged release; starting agents and paid model use for the pilot; each grant |
| Deferred | Executor-side durable jobs and long capabilities; side-effecting capabilities with an effect ledger; fan-out, aggregation, DAG, cascade cancel; orchestrator; bounded swarm; federation and external enrollment; public discovery; streaming and push; file and URL artifacts; handoff; on-demand CLI adapter; MCP surface; UI beyond data |

Checks per step: targeted `node --test` files; at milestones `npm run check`,
`npm run test:unit`, `node scripts/self-test.mjs`,
`node scripts/validate-memory.mjs`, `node scripts/privacy-audit.mjs --strict`,
`git diff --check`. After curated Markdown changes, rebuild the memory index and
embeddings by `07_workflows/memory-indexing.md` for the selected state root.
Snapshots are never updated to make tests pass; each expected snapshot change
is explained in the commit.

Mandatory scenarios → tests:

| # | Scenario | Step / file |
| --- | --- | --- |
| 1 | Happy path | S6 service |
| 2 | No match | S3 directory |
| 3 | Forbidden peer or capability | S4 policy, S6 (executor never called) |
| 4 | Expired or revoked grant | S4 |
| 5 | Version or schema mismatch | S3, S4 |
| 6 | Stale evidence | S3 |
| 7 | Lost acknowledgement | S6, S9 |
| 8 | Same key, different payload | S6 |
| 9 | Restart after admission | S6 recovery (child processes killed by the test) |
| 10 | Parallel execution attempts, stale owner | S2, S6 |
| 11 | Cancel and deadline | S6 |
| 12 | Concurrent reservations vs root limit | S2, S4 (multi-process) |
| 13 | Unknown usage | S4, S6 |
| 14 | Invalid result | S6, S12 (caller Trial) |
| 15 | Prompt injection | S6, S12 |
| 16 | Artifact boundary | S5 |
| 17 | Instance isolation | S3 (two temporary state roots) |
| 18 | Legacy compatibility | S2, S8, S10–S12 snapshots |
| 19 | Offline agent | S3, S6 |
| 20 | A2A round trip | S15 |
| 21 | Factory authority is not a grant | S4, S13 |

All tests use temporary state roots and fixture projects, start no live
agents, need no new credentials, own every process they start and stop it.

## 14. Readiness vocabulary

| State | Means | Does not mean |
| --- | --- | --- |
| implemented | Code and fixture tests pass on the branch | Released, protocol-checked or useful |
| protocol-verified | S15 round trip between separate processes passes for the pinned binding | Anything about local pairs or quality |
| behavior-verified | Caller's protected v3 Trials pass, and a live run of the real pair on the host produced checked results for the input set | User acceptance; a local responder never counts as live |
| operationally enabled | Released by the staged procedure; switch enabled; grant issued; agents started by the user | Accepted |
| user-accepted | The user's explicit acceptance after use, with proportionate Good State capture | A tracked Git baseline (separate request) |

Rollback after release: `communication disable` → new delegations refused;
existing records stay readable; active tasks finish or end as
`outcome_unknown`; revoke grants; Stop restores each agent's previous
environment; callers return their declared fallback. Unknown tasks are not
deleted.
