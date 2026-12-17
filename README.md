# Pritha

<p align="center">
  <img src="docs/assets/pritha-logo.png" alt="Pritha logo" width="220">
</p>

**Describe what you want an AI agent to do.** Pritha draws on its engineering knowledge and the sources you choose, then builds and tests the agent against your requirements. You get a local project you can inspect and improve.

## Download the desktop app

Download the installer for your computer and open **Pritha**. It starts the full Control Center in its own window and prepares your private workspace. Node.js and the interface are included. The first run works offline.

| Computer | Download | Open |
| --- | --- | --- |
| macOS 13.5+ with Apple silicon (M-series) | [Pritha for Apple silicon](https://github.com/NumericalArt/Pritha/releases/download/v0.2.0/Pritha-mac-arm64.dmg) | Open the disk image, drag Pritha to Applications and open it. |
| macOS 13.5+ with Intel | [Pritha for Intel Mac](https://github.com/NumericalArt/Pritha/releases/download/v0.2.0/Pritha-mac-x64.dmg) | Open the disk image, drag Pritha to Applications and open it. |
| Windows 10/11 x64 | [Pritha for Windows](https://github.com/NumericalArt/Pritha/releases/download/v0.2.0/Pritha-win-x64.exe) | Open the installer, then launch Pritha from Start. |
| Ubuntu / Debian x64 | [Pritha for Linux](https://github.com/NumericalArt/Pritha/releases/download/v0.2.0/Pritha-linux-x64.deb) | Open the package with your software installer, click Install and launch Pritha. |

In **Knowledge**, search for `bootstrap` and open a result. **OpenRouter chat** accepts your own OpenRouter key and model ID for a text conversation without Codex or Claude. **Agents**, **Task Chat**, **Voice** and **Settings** use the existing Control Center workflows. Tool execution and live voice have their own provider and platform requirements. [Desktop guide](docs/desktop.md) · [Инструкция на русском](README.ru.md)

The v0.2.0 Mac and Windows downloads do not have a publisher certificate. macOS Gatekeeper or Windows SmartScreen may stop the first launch. [Release details](https://github.com/NumericalArt/Pritha/releases/tag/v0.2.0)

## Download and search

[Download Pritha (ZIP)](https://github.com/NumericalArt/Pritha/archive/refs/heads/main.zip) · [Инструкция на русском](README.ru.md) · [Setup profiles and providers](START_HERE.md)

1. Install [Node.js 24 or later](https://nodejs.org/en/download) for macOS or Linux.
2. Extract the ZIP (double-click it in Finder on macOS) and open a terminal in the folder containing `package.json`.
3. Prepare the local knowledge index and try a search.

```sh
npm start
npm run search -- bootstrap
```

Search returns matching passages with their Markdown paths. The minimal setup uses
SQLite on your device and works offline after download. It needs no package install,
Python, Git, Codex, Claude or API key. To read the knowledge in your browser,
open the [briefs](02_briefs/) or [standards](04_standards/).
To download a particular branch on GitHub, select that branch and choose **Code → Download ZIP**.

To work with Git, start with the following commands and then run the same setup.

```sh
git clone --depth 1 https://github.com/NumericalArt/Pritha.git
cd Pritha
```

The download contains shared platform knowledge and one reviewed example. New
agent projects, contracts, registry and history belong to each local installation.
[Brief Desk example](examples/brief-desk-nd/project/README.md) · [Storage and updates](docs/memory.md)

## Start In Codex

The primary workbench is a Codex task opened on this repository. The local
Control Center and its Voice interface are active, functional operator surfaces,
and they are optional.

1. Download or clone this repository.
2. Open the Pritha folder in Codex.
3. Say:

```text
Set up and start Pritha.
```

Codex reads the repository instructions and performs the safe local bootstrap
for you. “Start” means Pritha is ready to use in the current Codex task; it does
not silently start a web server or install a background service.

The manual equivalent is:

```sh
node scripts/bootstrap.mjs prepare --profile local
```

That command prepares local dependencies, rebuilds the generated memory index
and embeddings from tracked Markdown, and verifies semantic memory. It does not
install credentials, Tailscale, launchd, cron, or another durable service.

## What Pritha Is

Pritha is in active beta. It turns an idea, project, dataset, or workflow into
a reviewed, testable specialist-agent project. The curated Markdown knowledge
base keeps those decisions available to future projects.

Pritha has two connected jobs:

- **Agent foundry:** design, research, scaffold, test, hand off, and evolve
  focused child agents with explicit contracts and operating boundaries.
- **Knowledge OS:** turn source material and implementation evidence into
  reviewed briefs, assessments, decisions, standards, workflows, and reusable
  agent-building knowledge.

Pritha is not a hosted SaaS, a public multi-user service, or one monolithic
assistant with unrestricted access. It does not trust raw input or repository
candidates automatically, install discovered code during research, or enable
external access and long-running services without an explicit operator action.

Task Chat supports Codex, NeuralDeep, Claude Code, OpenRouter and an owned Local
model process. Each connector checks its own runtime, credentials and model;
readiness and feature support are shown separately. See [Start here](START_HERE.md)
for preparation and [Connect Claude](docs/claude-connection.md) for API-key or
native account sign-in. The release roadmap records live acceptance separately
from implemented adapters.

## What You Can Do

In the Codex task, ask Pritha to:

- create a specialist agent for a project or workflow;
- review a link, file, idea, or technical approach;
- turn useful evidence into a brief, review, decision, or standard;
- inspect, test, or improve an existing child-agent project;
- compare a proposed change with Pritha's accepted baselines and knowledge.

For example:

```text
Create an agent that reviews research links and reports only meaningful changes.
```

Pritha will guide the contract and research steps before creating a production
scaffold. The CLI fallback for the same interview is:

```sh
node scripts/pritha.mjs interview
```

For an autonomous agent build, the contract and the user-visible Outcome Spec
are reviewed separately. The interview proposes a `1,000,000` build-token
budget and requires the user to confirm or change it before an accepted
autonomous contract can enter delivery. Legacy accepted contracts use the same
default.

## Outcome-Driven Delivery

The canonical delivery sequence is:

```text
outcome init → outcome approve → deliver → delivery accept
```

```sh
node scripts/pritha.mjs outcome init <accepted-contract-path>
node scripts/pritha.mjs outcome approve <outcome-spec-path> --approved-by user
node scripts/pritha.mjs deliver <outcome-spec-path> --project <clean-git-project>
node scripts/pritha.mjs delivery accept <run-id> --accepted-by user
```

Delivery compiles the approved Outcome Spec into immutable Trials, implements
inside a disposable `pritha/build-*` Git worktree, and independently records
revision-bound evidence. `verified` means the machine-verifiable Trials passed;
it is deliberately distinct from the user's `accepted` decision. A delivery
worktree is never merged, pushed, or deployed automatically.

The source project must be clean before a disposable worktree is created. Dirty
delivery worktrees are preserved for inspection and are never force-removed.
Missing runtime, isolation, Goal, evidence, or budget capabilities produce typed
blockers instead of silently weakening the run. Codex build turns use an
ephemeral thread with a bounded Goal and the remaining confirmed token budget.
If the installed Codex lacks Goal support, only the user may authorize one
explicit turn without it; retry after upgrade and abandon remain available.

A trusted local Trial backend proves only that the command passed on the local
host. It is not evidence of sandbox isolation. Contracts that require isolation
must use a backend whose capability probe confirms that boundary.

## Core And Optional Surfaces

| Layer | Includes | Required to start? |
| --- | --- | --- |
| Core | Codex workbench, repository instructions, contracts, curated Markdown, local generated memory, scaffold/tests/reports | Yes |
| Functional operator layer | Control Center with Agents, Voice, Settings, and diagnostics | No |
| Additional opt-in surfaces | Tailscale private access, Telegram, hosted model calls, web integrations, deployment and services | No |

Optional means that a surface is not required for the core Codex workflow. It
does not mean that Control Center or Voice is experimental or unfinished.

## How It Works

```text
user intent or material
→ Codex + Pritha repository rules
→ accepted agent contract + separately approved Outcome Spec
→ gated memory, external-source, and repository research
→ disposable-worktree implementation + immutable Trials
→ verified evidence → explicit user acceptance
→ scaffold, handoff, lifecycle reports, and instance-local registry updates
```

Authored Markdown is the source of truth: platform knowledge is tracked, while
live child-agent documents remain in instance-local state. SQLite, FTS,
relations, and embeddings are generated local indexes rebuilt from those
allowed sources.
See [Architecture](docs/architecture.md) for the system boundaries.

Child-agent contracts, Outcome Specs, research, lifecycle reports, profiles,
and registries are runtime state of exactly one Pritha instance. They live under
`PRITHA_STATE_ROOT/agents/` (or the ignored `.private/agents/` compatibility
fallback), are not published through GitHub, and are never copied between
Pritha instances. Tracked `11_agents/` is a historical/reference platform layer,
not a live child-agent registry.

## Optional Control Center And Voice

To prepare and start the local Control Center:

```sh
node scripts/bootstrap.mjs --profile local --start control-center
```

The active Control Center provides `/agents`, `/voice`, `/settings`, and
read-only diagnostics. Its integrated Voice surface supports realtime operator
work and can route deeper tasks to the selected task provider. Some Voice and
hosted-model features require explicit credentials and can incur provider costs.

The start command runs the UI in the foreground on localhost. It does not
install launchd, cron, Tailscale, credentials, or a durable service. Private
access from another trusted device is a separate, operator-approved
[Tailscale workflow](docs/tailscale-private-access.md).

## Security

Pritha is active-beta software for a trusted, single-user machine. The Control
Center is a privileged local service: it can route work to Codex, read project
files, and manage local credentials. Treat access to it as privileged access to
your machine.

- Run it on localhost, or behind Tailscale with devices you own and trust.
- Do not expose it through `0.0.0.0`, LAN binding, a public reverse proxy, or
  Tailscale Funnel.
- Never commit real secrets from `.env*` or private runtime state.
- Treat links, files, transcripts, and voice input as untrusted. Raw input must
  not directly control tools, memory promotion, deployment, or publishing.
- Report vulnerabilities privately according to [SECURITY.md](SECURITY.md),
  not in a public GitHub Discussion.

## Documentation

- [Getting Started](docs/getting-started.md)
- [Architecture](docs/architecture.md)
- [Using Pritha](docs/pritha.md)
- [Memory](docs/memory.md)
- [Control Center](interfaces/control-center/README.md)
- [Realtime and Voice](docs/realtime.md)
- [Operations](docs/operations.md)
- [Prerequisites](docs/prerequisites.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Contributing](docs/contributing-workflow.md)

## Quality

For implementation changes, run:

```sh
node scripts/quality-gate.mjs
```

## License

MIT. See [LICENSE](LICENSE).
