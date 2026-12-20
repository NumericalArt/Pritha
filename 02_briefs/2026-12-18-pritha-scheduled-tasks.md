---
id: 2026-12-18-pritha-scheduled-tasks
type: brief
status: draft
created: 2026-12-18
updated: 2026-12-18
topics: [pritha, control-center, proactivity, scheduling, agent-communication]
tools: [Pritha, Control Center, Task Chat]
agent_platforms: [Pritha, Pritha child agents]
model_context: Model-independent scheduling and admission
runtime_environment: [local]
config_surfaces: [Control Center, agent contracts, private instance state]
portability: adapter-needed
sources:
  - docs/ui-design/2026-06-04-control-center-appendix-a-unimplemented-surfaces.txt
  - 04_standards/agent-proactivity-scheduling.md
  - interfaces/control-center/src/lib/control-center/server.ts
  - scripts/lib/maintenance-contract.mjs
  - scripts/agent-communication/policy.mjs
related:
  decisions:
    - 05_decisions/2026-09-08-task-chat-execution-coordination.md
  workflows:
    - 07_workflows/2026-11-15-agent-family-communication-coding-plan.md
    - 07_workflows/control-center-staged-release.md
  standards:
    - 04_standards/agent-proactivity-scheduling.md
supersedes: []
superseded_by: []
freshness_status: current
source_published: 2026-06-02
source_updated: 2026-12-17
source_version: "Control Center spec v0.4, scheduling standard v2, Pritha checkout 08efbe1"
retrieved: 2026-12-18
verified: 2026-12-18
valid_for: Product discussion and implementation planning for the local Control Center
temporal_status: version-bound
memory_domain: pritha-self
memory_domains: [pritha-self, governance, agent-building-knowledge]
subject:
  kind: brief
  id: pritha-scheduled-tasks
privacy: public
retention: durable
review_status: draft
confidence: medium
---

# Scheduled Tasks in Pritha Control Center

Give the owner one place to tell Pritha what to do, when to do it, and which results deserve attention. Keep **Proactivity** as the module name. Call the owner-facing view **Scheduled Tasks**. Use **cron** in advanced scheduling and adapter settings.

The current Control Center reports `manual_only` and `cronAdapter: not_installed`. Its fleet audit already produces a result per agent and writes audit entries. The existing `Run Now` card action for a scheduled agent maps to a check. These are starting points for the first release. [Control Center implementation](../interfaces/control-center/src/lib/control-center/server.ts) · [Scheduling specification, section A.3](../docs/ui-design/2026-06-04-control-center-appendix-a-unimplemented-surfaces.txt)

## What the owner sees

An example instruction is “For the next two weeks, check these two agents at 09:00 on weekdays. Tell me when a new problem appears.” The owner can enter it in a form. A later Task Chat entry point can fill the same draft from a conversation. Both show the selected agents, time zone, next three occurrences, stop date, and an example of the report before activation.

| Owner's decision | Control Center behavior |
| --- | --- |
| What should happen? | Select a named action, its expected result, and Pritha or a specific verified agent as executor. Show the agents being checked separately from the executor. |
| When and for how long? | Offer one-time, calendar and interval schedules, with an optional end date or run count. Show the time zone beside each preview. Advanced users can enter a cron expression. |
| When should Pritha speak? | Keep each report in Control Center. Offer a digest, a notification on a new problem or recovery, or a request for a decision. Show the recipient, delivery surface, and quiet hours. External delivery requires approval for that destination. |
| What needs attention now? | List the next run, last outcome, and reason for a skip or block. Open the run to see who requested what, which agents answered, and where the result is. A link on the agent card opens its filtered history. |
| How do I intervene? | Preview the action, its permissions and limits. Run it once to see the actual result. An instance-wide schedule pause holds queued and future scheduled starts. Show in-flight work separately and offer cancellation where the executor supports it. |

Open **Scheduled Tasks** from **Settings → Proactivity**, alongside default budgets, permitted destinations and adapter health. The owner can edit or pause a single task from its row. A task inherits the instance limits and can narrow them. Widening an active task's scope, destinations or spend within those limits requires the owner to approve the revised task.

## Execution and authority

- **Observe.** Pritha can report the latest evidence available for explicitly selected agents in its own registry. Date each observation and mark missing or stale evidence. The first pilot writes a private report and audit entries. It can cover an offline agent without starting it.
- **Delegate.** A child can receive scheduled work when its accepted contract permits that behavior. Each work order names one capability, its input, expected result and deadline. Check the contract, verified capability, readiness, applicable grants and remaining budget at dispatch. Record the scheduler as the initiator and the owner's authorization separately. Peer delegation uses the existing host policy. A request to change an agent becomes a proposal for the owner. [Communication policy](../scripts/agent-communication/policy.mjs) · [Scheduling standard](../04_standards/agent-proactivity-scheduling.md)
- **Admit and recover.** Dispatch only registered actions with validated inputs. Apply instance admission and capacity limits, a per-run time and spend limit, and one active run per task by default. Persist one identifier per intended occurrence before dispatch and bind retries to it. When delivery is uncertain, reconcile against the executor's receipt before retrying. Surface capacity waits with a deadline.
- **Store results.** Keep revisions, authorizations, run records and redacted report references in the selected instance's private state using the shared resolvers. Treat external material and agent replies as data scoped to the run. Promotion to shared memory follows the contract and review policy.
- **Keep time explicit.** The same schedule calculation powers preview and execution. Proposed calendar defaults skip a nonexistent local time, run once at a repeated time and record missed occurrences after sleep. An owner may select one bounded catch-up when the result would still be useful.

## Delivery plan

| Stage | Deliverable | Acceptance example |
| --- | --- | --- |
| 1. Manual pilot | A task editor, persistent drafts, time preview, manual run and private history. Reuse the per-agent check behind the fleet audit for a weekday readiness report. | Save the example for two agents, reopen the page and run it once. The result names both agents, dates the evidence, and explains any unavailable status. The next three times are labeled as a preview. |
| 2. Scheduling and recovery | Exercise the adapter with a simulated clock. Add durable dispatch, deadlines, pause and recovery. Then pilot one host adapter with one explicitly activated schedule. | Test sleep, restart, duplicate ticks, both clock changes, pause during a capacity wait and isolation between two instances. Closing the browser has no effect on a scheduled run. An uncertain delivery cannot silently produce a second request. |
| 3. Agent work orders and reporting | Add one contract-selected agent capability, a linked result, notification preferences and a Task Chat draft entry point. | A permitted request yields a result attached to the run. A revoked grant or expired deadline yields a visible reason. A proposed change waits for the owner's decision. Repeated observations of one problem produce one alert and a later recovery update. |

The first implementation slice ends when the owner can review an actual manual report and compare it with the saved instruction. Enabling a real schedule follows a successful manual trial and a separate explicit owner decision. Any production lifecycle change follows the staged release workflow with strict page and JavaScript chunk checks including `/codex`, operational health, task admission verification and a reviewed rollback path. [Staged release workflow](../07_workflows/control-center-staged-release.md)

## Manual pilot in the working tree

Open **Settings → Proactivity → Scheduled Tasks**. Choose **New task**, select agents, set weekdays and a local time, and review the next three dates. **Save draft** keeps the calendar for review. **Run once** checks the selected agents and opens their report. Each agent card links to its readiness history. Previously recorded reports keep their task revision, calendar and observations when the owner edits a draft. [Task editor](../interfaces/control-center/src/components/settings/ScheduledTaskEditor.tsx) · [Browser acceptance tests](../interfaces/control-center/tests/e2e/scheduled-tasks.spec.ts)

The pilot writes its own database at `proactivity/tasks.sqlite` under the instance's resolved private directory. A staged rollback restores the previous Control Center build and retains this database for the next compatible build. Each revision can be activated by its owner after a manual report. [Private storage](../interfaces/control-center/src/lib/proactivity/store.ts)

## Automatic readiness reports

The managed Control Center owns the timer for its instance. In **Scheduled Tasks**, use **Enable scheduling**, save a calendar, review **Run once**, then choose **Activate schedule**. Closing the browser leaves the timer running. **Pause schedule** holds one task. **Pause all schedules** holds the instance, and resuming starts at the next future date. Saving an edit pauses that revision for another trial. The task completes after its last scheduled date.

Each occurrence reads local readiness evidence, uses one admitted task slot and writes its private report together with the next due time. It uses no model tokens or external delivery. A restart can repeat an interrupted read while preserving a single report for each intended date. Pritha waits up to five minutes for admission or capacity. After a longer interruption it records a missed window, skips expired dates and can still handle an occurrence inside its deadline. The calendar uses the time zone in the draft, skips nonexistent local minutes and runs only once at a repeated minute. Reports are available in **Run history**. [Calendar dispatch](../interfaces/control-center/src/lib/proactivity/dispatch.ts)
