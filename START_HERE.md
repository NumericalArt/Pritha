---
id: pritha-start-here
type: workflow
status: active
created: 2026-11-01
updated: 2026-12-17
topics: [pritha, setup, providers, distribution]
tools: [Pritha, Node.js, Python, Codex, Claude Code, OpenRouter, Local, DeepSeek, Google, Cursor / Grok Build, NeuralDeep]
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

One checkout supports Codex, Claude Code, OpenRouter, Local, DeepSeek, Google, Cursor / Grok Build, and NeuralDeep.
The Local connector runs an offline model process managed by this installation. The default route applies to new chats. In an open Task Chat, choose **Switch executor** to review the destination provider, transport, model and permitted context. The same link opens the combined history after the switch.

## Open the desktop Control Center

Open Pritha to start in the offline setup guide. Choose **Assistant provider**, enter your API key and click **Activate assistant** to use **Help** on every screen. You can ask the guide a question before connecting a provider. Use **Browse Knowledge offline** to search the local library. The installer includes Node.js. [Download Pritha](README.md#download-the-desktop-app) · [Desktop guide](docs/desktop.md)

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
requires macOS. Claude uses a compatible Claude Code CLI. NeuralDeep uses a compatible Codex CLI. OpenRouter and Local can also stream Chat Completions directly. Choose **Lightweight agent** for workspace tools or **Lightweight chat** for text. Settings checks the runtime before
admitting tool-enabled tasks.

From the repository root, inspect the plan for the profile you want before preparing it. For example, to prepare the Control Center, run

```sh
node scripts/bootstrap.mjs plan --profile control-center --json
node scripts/bootstrap.mjs prepare --profile control-center
```

| Profile | Purpose |
| --- | --- |
| `minimal` | Setup metadata and SQLite index; embeddings deferred |
| `local` | Existing native Codex installation with semantic memory |
| `control-center` | Native installation plus Control Center |
| `control-center-tailscale` | Same with read-only private-access checks |
| `claude`, `openrouter` | Provider-specific Control Center setup |
| `local-model` | Control Center for an offline Local model |
| `neuraldeep` | Provider-specific Control Center setup with the reviewed Brief Desk example |

`--provider-profile codex|claude|openrouter|local|neuraldeep` selects a connector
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

Choose a provider and supported model in **Settings** for this installation.

- **Codex** uses its native account and history.
- **Claude Code** accepts an Anthropic API key or a native Claude CLI session. For account sign-in, save **Local CLI session**, copy the complete terminal command and finish the browser flow. Wait for `authenticated: true`, refresh the status, and start a task. The Claude CLI handles authentication in its own private configuration. The factory’s budgeted API requests require a separately configured key. [Connect Claude](docs/claude-connection.md)
- **OpenRouter** uses your OpenRouter key and an exact model ID.
- **Local** uses an installed model in a process owned by Pritha. Discovering an Ollama or LM Studio listener is only the first step. Offline tasks require verified process isolation and disable cloud speech and Search. [Local offline setup](07_workflows/local-provider-offline.md)
- **DeepSeek** uses the DeepSeek API key and a model selected in Settings.
- **Google** uses the Antigravity CLI and the Google account in its isolated executor.
- **NeuralDeep** uses its own API key and a supported model selected in Settings.

For online providers, choose Voice Auto or configure a voice engine in Settings.
`plan` and `status` do not initiate login. A listed model still needs account
access. A missing key, exhausted budget or unverified runtime stops the task on
its selected provider. Try a real task to verify the configured account.

Start a new Task Chat with a direct request such as “Build an agent that compares
release notes.” To supply the project name yourself, select **Create new agent**
and enter a short name. Voice can also route a confirmed brief through the
selected task provider. In v0.2.0 the factory prepares
private Contract and Outcome drafts for two separate reviews, then runs the
canonical research, scaffold, isolated build and protected Trials. Normal task
tools keep the Pritha checkout read-only. When the approved Outcome permits
local application, the factory can fast-forward the unchanged child project to
the verified commit. Try that version before final acceptance. Publication,
deployment and service activation each require a separate decision. An uncertain stopped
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
