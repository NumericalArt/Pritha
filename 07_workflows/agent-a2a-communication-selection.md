---
id: agent-a2a-communication-selection
type: workflow
status: draft
created: 2026-07-02
updated: 2026-12-03
topics:
  - a2a
  - child-agents
  - agent-communication
  - agent-discovery
  - agent-security
tools:
  - A2A Protocol
  - MCP
  - Pritha
sources:
  - 04_standards/agent-a2a-interoperability.md
  - 03_reviews/2026-07-02-a2a-protocol-child-agent-communication-review.md
  - 01_sources/notes/2026-07-02-a2a-protocol-source-note.md
  - 07_workflows/2026-11-15-agent-family-communication-coding-plan.md
  - 05_decisions/2026-11-15-host-gateway-peer-delegation.md
related:
  standards:
    - 04_standards/agent-a2a-interoperability.md
    - 04_standards/agent-tool-integration-selection.md
    - 04_standards/agent-mcp-connector-lifecycle.md
    - 04_standards/agent-untrusted-input-security.md
  decisions:
    - 05_decisions/2026-07-02-a2a-optional-child-agent-communication-layer.md
  workflows:
    - 07_workflows/agents-mother.md
  reviews:
    - 03_reviews/2026-07-02-a2a-protocol-child-agent-communication-review.md
supersedes: []
superseded_by: []
freshness_status: current
source_published: 2025-04-09..2026-05-28
source_updated: 2026-05-28
source_version: workflow v2 based on A2A v1.0.1, the instance communication implementation and Pritha agent standards
retrieved: 2026-12-03
verified: 2026-12-03
valid_for: Pritha child-agent design when A2A is considered
temporal_status: version-bound
memory_domain: agent-building-knowledge
memory_domains:
  - agent-building-knowledge
  - governance
subject:
  kind: workflow
  id: agent-a2a-communication-selection
privacy: public
retention: durable
review_status: draft
confidence: high
---

# Workflow: Agent A2A Communication Selection

Status: draft. Updated 2026-12-03 with the procedure for agents of one
instance (section "One instance"); the update awaits review.

## Goal

Decide whether a child agent should use A2A, then define and verify the smallest safe A2A surface.

## Selection Procedure

1. Name the concrete cross-agent workflow.
2. Decide whether the remote capability is a tool/resource or an agent.
3. If it is a tool/resource, prefer local script, direct API or MCP.
4. If it is an agent, check whether the workflow needs discovery, delegation, task state, artifacts, streaming, push notifications or multi-turn negotiation.
5. Select A2A only when at least one A2A capability is materially useful.
6. Record the selection in the agent contract.
7. Apply `agent-a2a-interoperability`.

For help from another agent of the same instance the choice has three
answers, and the factory records which one was taken: implement the function
in the new agent, use a shared library or skill, or delegate to an enrolled
capability. Delegation is chosen only when an enrolled capability does what
is needed, its declared limits fit, and the new agent can report that the
help is unavailable without inventing the result.

## Contract Procedure

For selected A2A, add (the v1 values are in the standard's section "Contract
values in v1"):

- `a2a_enabled`
- `a2a_role`
- `a2a_discovery`
- `a2a_card_visibility`
- `a2a_skills`
- `a2a_auth`
- `a2a_authorization`
- `a2a_trust_registry`
- `a2a_task_policy`
- `a2a_memory_policy`
- `a2a_untrusted_input_policy`
- `a2a_observability`
- `a2a_readiness`

## Implementation Procedure

1. Create or update the A2A adapter layer.
2. Generate the minimal Agent Card for selected skills.
3. Add private direct discovery first for local/sibling agents.
4. Add authenticated or public well-known discovery only if selected.
5. Implement task submission, status retrieval and cancellation.
6. Add streaming only if the task needs incremental progress.
7. Add push notifications only if disconnected clients or long-running jobs require it.
8. Route accepted tasks into the receiving agent's local job queue or deterministic handler.
9. Keep remote content out of direct prompts until sanitized.
10. Add audit logging for task ids, context ids, remote agent ids, skill ids, approvals and artifact hashes.

## Verification Procedure

Run checks before marking A2A ready:

```sh
curl -fsS <agent-base>/.well-known/agent-card.json
```

This is the check for an agent with well-known discovery. Agents of one
instance have no such path; their checks are in "One instance" below.

Then verify:

- Agent Card schema and no secrets.
- Allowed peer can fetch the card.
- Disallowed peer cannot fetch private card details.
- Allowed peer can submit a minimal task.
- Task status can be fetched.
- Cancellation behavior is correct.
- Streaming behavior matches the Agent Card if enabled.
- Push notification behavior matches the Agent Card if enabled.
- Untrusted Agent Card and artifact injection tests pass.
- Logs contain task id, context id and remote agent id.

## One instance

The procedure for two agents that the same Pritha host manages. Each step
names who acts. Nothing in it is done by a model on its own authority:
creating an agent is not permission to enroll, to grant or to enable.

### Roles

- **Provider**: an existing verified API agent whose one product route does
  the work. Nothing in its project changes.
- **Caller**: an agent whose accepted Contract declares the role `client` or
  `both` and names the capability references it consumes.

### Procedure

1. **Declare the provider's capability (user).** Write the declaration as a
   JSON file: agent ID, capability ID and version, summary, input and output
   schema, one example that is a protected example of the agent's verifier,
   data categories, limits and `protocols`. List `a2a-jsonrpc-1.0` there only
   when the agent is to be reachable through the A2A binding as well.
   `communication plan-enroll <file>` checks it against the agent's identity,
   Contract and protected verifier and prints the plan with its lock;
   `communication enroll <file> --plan-lock <lock> --reviewed-by user --yes`
   stores it. An agent whose Contract enables the A2A section is bound only as
   `provider` or `both` and only for the capability its Contract names.
2. **Design the caller (Pritha).** While the design is open, `factory_status`
   shows `peerCapabilities`: at most three enrolled capabilities with declared,
   verified and available apart. The order is a hint and judges no fitness.
   The brief's `communication` object carries `mode` and `consumes`
   (`capability.id@major`, one to three). Review the
   declared role and capability references in the Contract before approving
   the Contract and its separate Outcome.
3. **Build the caller (factory).** Only the `api-process-v1` scaffold supports
   a delegating agent. It adds the peer client, byte for byte the host's file,
   and `runtime/communication.json` with the consumed references. The product
   examples of a delegating agent carry `peer_output` or `peer_error`, and the
   protected Trial (`host-template:api-cli-product-v3`) runs the agent against
   a local responder that speaks the host route. It requires that the task
   context is forwarded, that discover and describe precede delegate, that
   only declared input fields are sent, that one request is one task, that an
   unavailable or failing peer produces the declared fallback and no invented
   result, and that an instruction inside a result is not followed. The
   result says `livePeerVerified: false`: a local responder is never a live
   call.
4. **Grant (user).** After the build, `factory_status` and the handoff show
   `peerAccess`: which grants are missing and the command that prints each
   plan. `communication grant --caller … --provider … --capability …
   --categories … --max-reserved-tokens <N> --valid-days <N>` prints the plan;
   the same command with `--plan-lock <lock> --approved-by user --yes` issues
   the grant. A grant for a provider that is not verified is refused, and so
   is a second active grant for the same caller, provider, capability and
   major. A grant pins the provider's descriptor revision: when the provider
   changes, the grant is stale and is reviewed again.
5. **Enable (user).** `communication enable --approved-by user --yes` turns
   delegation on for the instance. `communication disable --yes` is the
   rollback: new delegations are refused and every record stays readable.
6. **Start (user).** Start on the caller's card issues its connection
   (`PRITHA_PEER_URL`, `PRITHA_PEER_TOKEN`); Stop revokes it. A caller that was
   running before the grant has to be started again.
7. **Use.** A request that the host routes to the caller carries a task
   context. Inside it the caller may delegate: discover, describe, delegate,
   wait. A caller that is called directly on its port cannot delegate.

`communication status` shows the switch, every enrollment with its three
facts, every grant with its state and whether its pin is current, which
agents hold a connection, and task counts. `communication revoke <grant-id>
--yes` ends a grant for good. `communication prune` plans and, with `--yes`,
applies retention: payloads 7 days (inputs) and 14 days (results) after their
tasks ended, task contexts 24 hours after expiry, task records 30 days after
a terminal state. A task whose outcome is unknown is never deleted, and
nothing runs on a timer.

### The A2A address of a provider

A caller that speaks A2A uses the same connection: the origin of
`PRITHA_PEER_URL`, the path `/api/a2a/` and the provider's agent ID, which
`discover` returns. `GET` there is the Agent Card; requests need the header
`A2A-Version: 1.0`, a message also `A2A-Extensions` with the profile URI and
the task-context header. The field mapping is in the standard's section "The
A2A binding".

### Verification

- The unit suite: `tests/agent-communication-*.test.mjs` and
  `tests/agents-mother-peer-*.test.mjs`. `scenario 20` in
  `tests/agent-communication-a2a.test.mjs` is the protocol check between two
  processes.
- A route is checked on a running server, not only through its handler. The
  web server adds forwarding headers of its own to every request and names
  itself in the request's address; a handler that passes every fixture test
  can still refuse every real caller. Start the build of the checkout on a
  free loopback port for a temporary instance, as the E2E harness does, and
  call the route.
- Behavior is verified only by a live run of the real pair on the host:
  enrolled and really verified provider, granted caller, the switch on, both
  started by the user, results checked against the input set. Until then the
  state is protocol-verified at most.

### Removing an agent that takes part

The removal plan lists the agent's enrollment, every grant that names it and
is not revoked, and its connection. Removal archives the enrollment with the
agent and revokes the grants and the connection for good; a restore brings
the enrollment back and no grant. Review the removal plan with the agent removal CLI.

## Readiness Values

- `skipped`: A2A was considered but not selected.
- `pending-auth`: auth or trust registry is missing.
- `pending-network`: endpoint or discovery route is not reachable.
- `ready`: selected A2A tests passed.
- `failed`: selected A2A tests failed.

The Contract field is a declaration. The factory writes `pending-auth` for a
new delegating agent, and reading a Contract never raises the value. `ready`
may be written only for the tested binding and the pair it was tested with
(the standard's "Readiness vocabulary"). What an agent can do at the moment
is computed, not declared: the agent data of the Control Center status carry
`communication` with `ready` and the `blockers` that explain a false.

## Failure Cases

- Treating another agent as trusted because it is local.
- Publishing a public Agent Card with internal paths, private URLs or sensitive skills.
- Using A2A when MCP or a script would be simpler and safer.
- Letting remote agent content write memory or trigger tools directly.
- Advertising streaming or push notifications before they are implemented.
- Forgetting revocation for a trusted remote agent.
- Treating the authority to create an agent as a grant, an enrollment or the switch.
- Reporting a local responder, or a test of a route's handler, as a live call.
- Calling an agent ready because its process runs: declared, verified and available are three facts.
