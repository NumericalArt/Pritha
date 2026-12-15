---
id: pritha-start-here
type: workflow
status: active
created: 2026-11-01
updated: 2026-12-15
topics: [pritha, setup, providers, distribution]
tools: [Pritha, Node.js, Python, Codex, NeuralDeep, Claude Code, OpenRouter]
sources:
  - https://github.com/NumericalArt/Pritha-NeuralDeep/blob/2ab22aeff5f1c167c86e925ec30311942b76023b/START_HERE.md
related:
  workflows: [07_workflows/first-run-setup.md, 07_workflows/local-provider-offline.md]
supersedes: []
superseded_by: []
subject: {kind: pritha, id: pritha}
privacy: public
retention: durable
review_status: verified-automated
confidence: medium
---

# Start Pritha

One checkout supports Codex, NeuralDeep, Claude Code, OpenRouter and an owned
offline Local model process. Provider selection does not move existing task
history or change the provider/model of an existing conversation.

## Open the desktop Control Center

Choose the installer for your computer, open Pritha, then select **Knowledge** to search the local library. For a text conversation, choose **OpenRouter chat** and enter your OpenRouter model and key. The installer includes Node.js. [Download Pritha](README.md#download-the-desktop-app) · [Desktop guide](docs/desktop.md)

## First search

Download the ZIP, extract it, and open the extracted folder in a terminal.
Install Node.js 24+ with npm. On macOS and Linux, the minimal profile can use
Node’s built-in SQLite. It builds the local keyword index from shared Markdown.

```sh
npm start
npm run search -- bootstrap
```

The equivalent setup command is `node scripts/bootstrap.mjs prepare --profile minimal`.
A fresh instance starts with an empty agent directory. The sole bundled example is
available for import. [Download ZIP](https://github.com/NumericalArt/Pritha/archive/refs/heads/main.zip) · [Brief Desk](examples/brief-desk-nd/project/README.md)

## Prepare a model or the Control Center

For the larger profiles, install Node.js 24+, Git, the SQLite CLI and Python
3.10+ (`PRITHA_PYTHON` can select an interpreter). The reviewed external CLI isolation currently
requires macOS. NeuralDeep/OpenRouter/Local need the compatible installed Codex
CLI; Claude requires the compatible Claude Code CLI. Readiness reports an
unsupported version instead of executing with weaker isolation.

From the repository root, inspect a plan and select one preparation profile:

```sh
node scripts/bootstrap.mjs plan --profile neuraldeep --json
node scripts/bootstrap.mjs prepare --profile neuraldeep
```

| Profile | Purpose |
| --- | --- |
| `minimal` | Setup metadata and SQLite index; embeddings deferred |
| `local` | Existing native Codex installation with semantic memory |
| `control-center` | Native installation plus Control Center |
| `control-center-tailscale` | Same with read-only private-access checks |
| `neuraldeep`, `claude`, `openrouter` | Provider-specific Control Center setup |
| `local-model` | Control Center for strict offline Local execution |

`--provider-profile codex|neuraldeep|claude|openrouter|local` selects a connector
independently of the installation size. The established `local` installation
profile keeps its meaning. Profiles that use semantic memory create an instance-local Python venv,
install declared dependencies, rebuild local indexes and verify the chosen
components. It stops after a required failure; fix the cause and repeat.

Fresh instances keep state and sibling agents outside the checkout. The private,
gitignored `.pritha-instance.json` binds those locations to this code root. A
copied pointer cannot silently select another installation's state. Explicit
environment settings keep their established precedence. An occupied legacy
checkout retains its existing data layout; migration is a separate operation.

Preparation does not initialize Git, commit the directory, copy runtime data,
provision credentials, install a background service or expose a network endpoint.

## Brief Desk example

The `neuraldeep` profile imports the reviewed Brief Desk into this instance’s
agent parent. Other profiles can inspect/import it explicitly:

```sh
node scripts/install-brief-desk.mjs --plan
node scripts/install-brief-desk.mjs --install
```

The import has no dependencies to install and starts no server. Contract,
outcome and profile drafts live in private agent memory; they do not count as
factory acceptance or authorization to publish. Run its `npm test`, then start
it manually and use **Open demo** for a synthetic offline brief. For live work,
enter its own NeuralDeep/Telegram credentials in its Settings. Parent keys are
never inherited. Every publication requires explicit confirmation.

A second import preserves edits, credentials and history. An existing unrelated
directory, changed identity or interrupted import stops with a recovery error.
Inspect the private `agents/imports/brief-desk-nd.json` journal and any retained
staging directory before deciding which local files to keep; never delete a
user project or rerun by clearing the receipt blindly. No automatic upgrade,
Git initialization, credential provisioning or service activation is performed.
Dependency/model downloads needed for semantic memory require connectivity;
Local inference itself remains offline. ZIP users who need Git-based delivery
should review the directory and initialize their own repository explicitly.

## Connect the selected provider

Use Settings to save this instance's API key and choose an exact supported model.
NeuralDeep and OpenRouter use their own credentials. Claude supports either an
Anthropic API key or this instance's native Claude Code session. For the latter,
save **Local CLI session** in Settings, copy its complete terminal sign-in
command and finish the browser flow. Wait for `authenticated: true`, refresh
status and try a new task. The copied command already pins this instance's
paths. See [Connect Claude](docs/claude-connection.md) for both modes and login
troubleshooting. Only the unmodified Claude CLI
handles authentication in a dedicated private configuration; Pritha does not
extract OAuth tokens. `plan` and `status` do not initiate login. The reviewed
model catalog does not guarantee account entitlement; the first real task is
part of manual acceptance. Native Task Chat reports observed usage; the factory's
hard token-reservation lane still uses its separately configured API key.
Codex keeps its native account/history. A missing key, exhausted budget,
unverified runtime or model does not fall back to another provider.

Local needs an installed model and the private process configuration described
in [Local offline setup](07_workflows/local-provider-offline.md). An existing
Ollama/LM Studio listener can be discovered without being declared offline.
Cloud speech and Search are disabled for Local. For online connectors, choose
Voice Auto or an explicitly configured voice engine in Settings.

Voice can create a new child through the selected external task provider. Confirm
the complete product brief and choose a stable child slug. The factory prepares
private Contract and Outcome drafts for two separate reviews, then runs the
canonical research, scaffold, isolated build and protected Trials. Normal task
tools keep the Pritha checkout read-only. Review each host action in Task Chat;
successful Trials still require a live card check, demonstration and manual
acceptance. No step publishes, deploys or starts services. An uncertain stopped
step retains its evidence and must be reconciled before it can run again.

## Run and check

For an explicitly requested standalone development instance, `bootstrap start`
runs the Control Center in the foreground. Stop it with Ctrl+C. Keep occupied
ports intact. Production and private-access instances use the staged runtime
workflow in `07_workflows/control-center-staged-release.md`, including its
separate activation approval and rollback. Do not start a second development
server over an existing managed instance.

Run `node scripts/bootstrap.mjs verify --profile <PROFILE>` for checks and
`node scripts/self-test.mjs` for operational verification. `prepare` restores
generated memory from authored Markdown; it never supplies private user data
from another checkout. A fresh setup does not prove a real provider call, audio
session or child-agent outcome has passed its manual acceptance.

Keep `.pritha-instance.json`, state directories, keys and child data out of
distributions. On upgrade, preserve the existing private roots and recovery
point. If a pointer, model process or migration has ambiguous ownership, use
the reported recovery path instead of deleting state or killing a listener.
Tailscale, Telegram, background startup and publication remain explicit opt-ins.
