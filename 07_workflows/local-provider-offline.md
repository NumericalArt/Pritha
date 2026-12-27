---
id: local-provider-offline
type: workflow
status: active
created: 2026-11-01
updated: 2026-12-22
topics: [provider-runtime, local-inference, offline, isolation]
tools: [Pritha, Codex, Seatbelt, Ollama, LM Studio, MLX, oMLX]
sources:
  - https://docs.ollama.com/api/openai-compatibility
  - https://docs.ollama.com/faq
  - https://lmstudio.ai/docs/developer/core/headless
  - https://github.com/jundot/omlx/releases/tag/v0.8.8
  - https://huggingface.co/mlx-community/Qwen4-35B-A3B-oQ4e-mtp/tree/b2ba2a33a33b9885ec2795ad418bcf54735499d1
related:
  workflows: [07_workflows/2026-11-01-pritha-provider-convergence-roadmap.md]
supersedes: []
superseded_by: []
subject: {kind: pritha, id: pritha}
privacy: public
retention: durable
review_status: verified-automated
confidence: medium
---

# Local offline provider

Local uses an operator-selected installed model server in a temporary owned
process. It has an empty credential environment, read-only model/runtime files,
private scratch, one exact loopback port and no other network access. CLI and
host commands have their own narrower sandboxes. No cloud voice, search, model
download, fallback provider, login, daemon installation or existing-service
restart occurs. A real model inference acceptance remains installation-specific.

## Choose the Task Chat transport

Selecting **Local** in a new Task Chat selects **Lightweight agent · Files and
commands** for a tool-capable model unless a saved Task Chat assignment applies.
This harness streams Chat Completions to the owned model server. It sends compact
schemas for listing and reading files, creating and editing them in a writable
workspace, running commands and reading command output. File changes and commands
use the usual Pritha approval cards. The model receives the actual result before
its next step. Read-only workspaces allow reads and approved read-only commands.
A turn can make up to eight tool calls. Each model request allows up to 1,024
output tokens within the selected model's limits.

**Lightweight chat · Text only** sends a single message on the first turn.
Both modes include up to eight recent completed exchanges within the input
budget. The full conversation stays in local history. OpenRouter offers the
same choices on an explicitly selected connection. Choose **Codex CLI · Agent
tools** for Codex sessions, file attachments or agent creation.

When a Task Chat returns to a saved Local lightweight agent, the model receives
its completed exchanges as reference, the context selected in the switch review,
and the current request. A request to run a command needs a fresh tool call,
approval and result. A question about an earlier run can use the saved answer.
If the model's first reply is text only, Pritha holds the draft while the same
Local model checks whether the current request explicitly requires a fresh
command. This check receives only the current request. If execution is needed,
the model must propose a command for approval before Pritha can publish an answer.
If the model writes command arguments as ordinary JSON text during this check,
Pritha discards them and asks once for a structured decision using the original
request. Only a genuine tool call can reach the approval card. A second invalid
reply ends the turn without running a command.
If space is tight, the harness drops the oldest complete exchanges first.

The transport is pinned at creation. Save a preference in **Settings →
Providers → Default route for new Task Chats**.

## Configure an installed server

Prepare a private JSON manifest outside tracked knowledge. This example is a
shape, not an executable installer; replace placeholders with installed paths
and the server's actual supported model/Responses/tool capabilities:

```json
{
  "schema": 1,
  "endpoint": "http://127.0.0.1:1234/v1",
  "command": "<ABSOLUTE_INSTALLED_SERVER_BINARY>",
  "args": ["--host", "127.0.0.1", "--port", "{port}", "--model", "<ABSOLUTE_MODEL_PATH>"],
  "readRoots": ["<MODEL_DIRECTORY>", "<SERVER_RUNTIME_DEPENDENCIES>"],
  "model": {
    "id": "<EXACT_MODEL_ID>",
    "tools": true,
    "responses": true,
    "contextTokens": 32768,
    "outputTokens": 4096,
    "efforts": ["default"]
  }
}
```

The command is an absolute executable, arguments are an array, and `{port}` is
substituted without a shell. Python/MLX installations also need their interpreter
and installed library directories among `readRoots`; only include files needed
by the model server. Read roots do not grant write access. Only the explicit
model/cache configuration variables accepted by the CLI may be supplied via
`environment`. Secrets and arbitrary environment variables are rejected.

```sh
node scripts/local-provider.mjs configure --file <PRIVATE_MANIFEST_JSON>
node scripts/local-provider.mjs probe --base-url http://127.0.0.1:1234/v1 --model <EXACT_MODEL_ID> --transport chat-completions
```

A text-only server can declare `tools: false` and `responses: false`. Use
`--transport chat-completions-tools` to probe the lightweight agent and
`--transport codex-cli` to probe the Codex agent.

Configure stores a mode-0600 manifest with the executable SHA-256 in this
instance's private `local-runtime/server.json`. It starts nothing. Probe creates
a bounded metadata-only server, verifies listener process ownership, reads the
model catalog, and confirms the whole process tree exited. Then choose Local,
the same model source URL, exact model and supported effort in Settings. The
source URL identifies the reviewed configuration; tasks run its private copy
on an ephemeral port. Model/provider/config identity stays pinned on resume.
An executable change requires an explicit configure action again.

Factory delivery uses the same runner with `--executor local --model
<EXACT_MODEL_ID> --base-url http://127.0.0.1:1234/v1 --effort default` on the
existing `agents-mother deliver` command. Contract/research/Trials/worktree and
token-budget gates remain mandatory. Its source URL is pinned in the private
attempt receipt alongside the model; an unrelated loopback server cannot replace
the configured owned process.

## Existing Ollama, LM Studio and custom servers

Discovery reads available models and native capability metadata from explicitly
selected loopback endpoints. A reachable listener alone remains
`provider_offline_unverified`: its parent process can still access the network.
Do not retrofit isolation by restarting somebody else's service or by accepting
an `offline: true` field in server metadata.

The owned-process path supports a server that can run under the exact-port
policy. An engine requiring additional dynamic listener ports or a pre-existing
daemon is refused until a separately verified adapter exists. In particular,
LM Studio's daemon start command is not a substitute for a process owned by this
task. Ollama cloud models are rejected even when advertised on localhost.
This boundary is a deliberate revision of the original loopback-only proposal.

Primary documentation checked **2026-11-01**: Ollama documents stateless
Responses support; LM Studio documents its separate daemon and on-demand model
loading. Those protocol statements do not prove network isolation. The tested
runtime boundary is macOS Seatbelt, sandbox-runtime **0.0.81**, Codex **0.153.0**.

## A second Local model for Task Chat

The primary registration lives in `server.json`. Additional model IDs use a
private `alternatives.json` in the same instance. Each task pins its exact
model and registration. The two registrations share a single inference slot.
An idle registration takes disk space. Task completion and Stop release the
model process and its scratch directory after the host verifies exit.

The reviewed oMLX 0.8.8 bundle for macOS 26/27 runs
`Qwen4-35B-A3B-oQ4e-mtp` from the installed snapshot. Registration verifies
the signed app and hashes the snapshot contents. Launch checks the signature,
model code and tokenizer, and rehashes weight files with changed filesystem
identity or timestamps. Metal device access is confined to the model process.
The host runs the workspace tools. The tested preset uses MTP, Balanced memory
guard, one request, a 32,768-token context and up to 1,024 output tokens per
request. Select **Local → Lightweight agent · Files and commands → Qwen4**
in a new Task Chat on a build containing the adapter. The registration advertises
Chat Completions tool support. Codex CLI requires separate Responses verification.

```sh
node scripts/local-provider.mjs add-omlx --app "$OMLX_APP" --model-dir "$QWEN4_DIR" --manifest "$QWEN4_MANIFEST"
node scripts/local-provider.mjs list
node scripts/local-provider.mjs probe --model Qwen4-35B-A3B-oQ4e-mtp --transport chat-completions-tools
PRITHA_TEST_INSTALLED_OMLX=1 node --test tests/acceptance/local-omlx.fixture.mjs
```

Set the three paths to the installed signed app, exact snapshot directory and
reviewed download manifest. The test uses the instance's registrations and a
separate private task history, verifies a tool result, a resumed turn, Stop
and the Metal sandbox. A running Control Center needs a managed release
before its compiled catalog can present a newly implemented adapter.

### Roll back the model choice

1. Finish or Stop the Qwen4 turn and wait for confirmed process exit.
2. Open a new Task Chat. Select Local, Lightweight agent and the primary
   Qwen3 model. Existing chats retain their pinned model and history.
3. Use `list` and `probe --model <PRIMARY_ID> --transport chat-completions-tools`
   to verify the primary. A build rollback, if needed after deployment,
   uses the [managed release procedure](control-center-staged-release.md).

### Disable or re-enable Qwen4

1. With Local idle, run `node scripts/local-provider.mjs disable --model Qwen4-35B-A3B-oQ4e-mtp`.
2. Run `list`. Qwen4 should show `enabled: false`. Pinned Qwen4 chats can
   continue after `enable --model Qwen4-35B-A3B-oQ4e-mtp` and a successful probe.
3. Preserve the active lease if the operator command returns `provider_local_busy`.
   Retry after the owning task exits. Independent standalone oMLX processes
   must be closed through their own launcher.

### Remove Qwen4 and oMLX

1. Disable Qwen4. Copy any wanted comparison reports and recovery information
   outside the installation. Verify the copy opens before proceeding.
2. Run `node scripts/local-provider.mjs forget --model Qwen4-35B-A3B-oQ4e-mtp`.
   Verify that only the intended model disappeared from `list`.
3. Quit standalone oMLX and its foreground launcher. Remove the exact weights.
   When the app and data root are exclusive to this installation, remove the
   app, installer, launcher, settings and caches in that root. Check the
   user-specific base-path pointer and generated interpreter shim for a match
   to this installation. Keep locally shared apps, models and caches.
4. Empty only the removed items from Trash, check free disk, then probe Qwen3.
   Reinstallation requires the reviewed release, snapshot and manifest.

### Retire Qwen3 while keeping Qwen4

1. Probe Qwen4, select it for future Local work and settle older Qwen3 tasks.
   Preserve the source revision, digest and private registration for recovery.
2. Run `node scripts/local-provider.mjs retire-primary --model <PRIMARY_ID>`.
   This moves the primary manifest to the instance's private `retired-primary.json`.
   While its assets are present, `restore-primary --model <PRIMARY_ID>`
   restores the original registration. Both operations require an idle Local slot.
3. Remove the exact Qwen3 GGUF requested. Other Qwen3 sizes and the shared
   llama.cpp binary are separate decisions. Keep any asset used by another
   model or instance. Measure allocated disk blocks for the selected files,
   then verify Qwen4 with a fresh probe. Restoring deleted weights requires
   the original verified GGUF as well as the saved registration.

## File attachments

Local supports the shared file attachment transport with verified Codex 0.153.0:
UTF-8 reads, immutable originals and read-only binary snapshots for an approved
sandboxed command. Images remain unavailable. Initial and resumed turns were
checked against the installed CLI; no attachment or key went to a remote API.
This capability does not relax the owned model process or offline requirement.

## Recovery and checks

Stop/timeout closes inference, CLI and host-command trees. Unknown exit keeps the
private active receipt and blocks a replacement process. Never delete that
receipt to bypass process proof. A confirmed exited orphan can be reconciled
only when its original owner is also gone. Queue and resume use the common
provider runtime and original model/session binding.

```sh
node --test tests/direct-task-chat.test.mjs tests/owned-local-server.test.mjs tests/compatible-owned-runner.test.mjs tests/compatible-provider-service.test.mjs tests/provider-connector-presets.test.mjs
node --test tests/acceptance/local-stock-cli.fixture.mjs
node --test --test-name-pattern="^local:" tests/acceptance/provider-file-attachments.fixture.mjs
```

The synthetic acceptance uses the installed CLI and real OS isolation. It checks
initial/resumed tool calls, exact session/model, measured usage, no provider key,
remote and foreign-loopback denial, private-file denial, cancellation, unknown
exit fencing and full-tree shutdown. No paid inference or downloaded model is
used. Before accepting an installed model, repeat a real text/tool task and Stop
on that installation; metadata readiness is not a completed user acceptance.
