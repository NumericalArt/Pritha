# Pritha

<p align="center">
  <img src="docs/assets/pritha-logo.png" alt="Pritha logo" width="220">
</p>

**Describe what you want an AI agent to do.** Pritha draws on its engineering knowledge and the sources you choose, then builds and tests the agent against your requirements. You get a local project you can inspect and improve.

## Download the desktop app

Open the installer for your computer. Pritha includes Node.js, opens the local Control Center, and prepares a private workspace on first launch.

| Computer | Download | Open |
| --- | --- | --- |
| macOS 13.5+ with Apple silicon (M-series) | [Pritha for Apple silicon](https://github.com/NumericalArt/Pritha/releases/latest/download/Pritha-mac-arm64.dmg) | Open the disk image, drag Pritha to Applications and open it. |
| macOS 13.5+ with Intel | [Pritha for Intel Mac](https://github.com/NumericalArt/Pritha/releases/latest/download/Pritha-mac-x64.dmg) | Open the disk image, drag Pritha to Applications and open it. |
| Windows 10/11 x64 | [Pritha for Windows](https://github.com/NumericalArt/Pritha/releases/latest/download/Pritha-win-x64.exe) | Open the installer, then launch Pritha from Start. |
| Ubuntu / Debian x64 | [Pritha for Linux](https://github.com/NumericalArt/Pritha/releases/latest/download/Pritha-linux-x64.deb) | Open the package with your software installer, click Install and launch Pritha. |

Pritha opens **Connect & chat** on every launch. The English setup guide works offline. To activate your assistant, choose OpenRouter, OpenAI, Anthropic or NeuralDeep, enter an API key and click **Activate assistant**. You can also use a compatible key from **Settings**. OpenRouter defaults to free models. Open **Help** on any screen to ask about its controls. When you need files or tools, use **Continue in Task Chat** and review the draft before sending. [Desktop guide](docs/desktop.md) · [Инструкция на русском](README.ru.md)

In the desktop app, **Knowledge** searches your local library offline. Try searching for `bootstrap`. To sign in to an installed Codex runtime, expand **Other chat connections** in Connect & chat.

Pritha announces new stable releases in Control Center. Choose **Review update** for the changes and your installer, or **Remind me tomorrow**. You can also use **Settings → General → Pritha updates**. For v0.2.1 or earlier, download the new installer once using the table above.

The Mac and Windows downloads currently lack a publisher certificate. Gatekeeper or SmartScreen may stop the first launch. [Release details](https://github.com/NumericalArt/Pritha/releases/latest)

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

## Build your first agent

1. In **Settings**, choose a ready provider that supports agent creation. Start a new **Task Chat** and ask it to build an agent. To set the project name yourself, select **Create new agent** and enter a name such as `release-notes`.
2. Describe what goes in and what should come out. For example, “Build an agent that reads two release notes and lists the changes that require me to update my configuration. Return an empty list if no change is required.”
3. Review the **Contract** for the agent’s tools, permissions and build budget. Then review the **Outcome Spec** for the result and the examples that will count as success. The factory follows the approval policy saved for that agent.
4. Try the checked version yourself. For API agents with protected HTTP and CLI examples, the delivery panel shows the project or build directory, the verified commit, a command to run and the output Pritha observed. You decide whether to accept the result.

### Choose the provider for Pritha and the model for the agent

**Task Chat** supports Codex, Claude Code, OpenRouter, Local, DeepSeek, Google, Cursor / Grok Build, and NeuralDeep. Choose the provider you prefer for new chats. To change an existing chat, choose **Switch executor** and review the context to share. Its link and history stay available. Settings shows the runtime, credentials and capabilities available for each. Local and OpenRouter also offer direct streaming chat and a lightweight agent with workspace files and approved commands. Offline knowledge search and the desktop text chat have different requirements. [Provider setup](START_HERE.md) · [Connect Claude](docs/claude-connection.md)

Choose the model for the finished agent according to its job. A deterministic agent can run without a model. If the agent needs the built-in API client, specify the exact Anthropic, OpenRouter, or NeuralDeep model in its contract. The agent uses its own credentials, independently of the model that built it. [Child model setup](07_workflows/child-provider-setup.md)

### Give Pritha knowledge for this build or the next one

For one agent, include a reference in the brief and say how the agent should use it. Pritha searches reviewed engineering knowledge and, when the task calls for current information and network access is available, checks primary sources. Its research report records the evidence for that project. [Agent research](07_workflows/agents-mother-host-research.md)

For future builds, give Pritha a document or link and ask it to review the material for the shared library. For example, “Review this API migration guide and save the compatibility rules for future agents.” Reviewed lessons become Markdown briefs, standards or workflows. The local search index can be rebuilt from them. Live contracts and reports are private to the installation under `PRITHA_STATE_ROOT/agents/` when an external state root is configured. [Knowledge and updates](docs/memory.md)

## How Pritha checks the result

Pritha builds in a separate Git worktree. The approved examples become protected tests called **Trials**. The builder can change the product while Pritha checks the same criteria against the exact revision it will hand over. For example, an agent can start correctly and still return the wrong answer. Its product Trials check what it returns.

A `verified` result has passed its automated Trials. For supported factory builds, the approved Outcome can also authorize Pritha to fast-forward a clean, unchanged local agent project to that commit after its product and stop checks pass. Otherwise the verified version stays in the build directory for review. Final acceptance is yours. Publishing, deploying and starting a service are separate actions. [Delivery architecture](docs/architecture.md#outcome-delivery-boundary)

For an existing agent you can ask Pritha to inspect the project, rerun its tests, or compare a proposed change with its accepted baseline. Its handoff guide records how to try the agent and which checks have run.

The command-line workflow is available for an accepted contract and a clean Git project. Review the Outcome and its test inputs before approval, then try the result before recording acceptance.

```sh
node scripts/pritha.mjs outcome init <accepted-contract-path>
node scripts/pritha.mjs outcome preflight <outcome-spec-path> --project <clean-git-project>
node scripts/pritha.mjs outcome approve <outcome-spec-path> --approved-by user --project <clean-git-project>
node scripts/pritha.mjs deliver <outcome-spec-path> --project <clean-git-project>
node scripts/pritha.mjs delivery status <run-id>
node scripts/pritha.mjs delivery accept <run-id> --accepted-by user
```

If a run pauses, inspect its status and recorded blocker. After resolving it, `node scripts/pritha.mjs delivery resume <run-id>` continues the same run. A contract requiring sandbox isolation needs a verified sandbox backend.

The standalone interview proposes a build budget of 1,000,000 tokens. The Task Chat factory tracks preparation and build usage together, with a default ceiling of 10,000,000 tokens and two hours of active work. A smaller approved build budget still applies. [Budgets and usage](07_workflows/delivery-usage-accounting.md)

## Start in Codex

To work directly in the repository, open the downloaded or cloned Pritha folder in Codex and enter this request.

```text
Set up and start Pritha.
```

Codex follows the repository instructions to prepare local dependencies, rebuild semantic memory and verify it. This path works without the desktop app or Voice. To prepare it from the shell, run

```sh
node scripts/bootstrap.mjs prepare --profile local
```

Then describe an agent in the Codex task, or run `node scripts/pritha.mjs interview` for the standalone contract interview. [Getting started](docs/getting-started.md)

## Run Control Center from source

From a source checkout, this command opens the local web interface.

```sh
node scripts/bootstrap.mjs --profile local --start control-center
```

This profile also starts the local SearXNG search backend. Control Center runs in the foreground on localhost. Installing a persistent service or enabling private network access requires separate setup. Use **Agents** for project cards and actions, **Task Chat** for ongoing work, **Voice** to discuss a task and send it to the selected provider, and **Settings** to configure providers. **Dev** shows diagnostics. Live Voice needs a microphone and a configured voice service. [Control Center](interfaces/control-center/README.md) · [Private access](docs/tailscale-private-access.md)

## Security

Pritha is active-beta software for a trusted, single-user machine. The Control
Center is a privileged local service: it can send tasks to the selected provider, read project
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

### Official desktop signing

Release maintainers can run **Signed desktop installers** on the protected main branch. Configure the GitHub environment `desktop-release` with required reviewers. For both macOS architectures, the workflow signs and notarizes the application and the finished disk image. Gatekeeper and the stapled tickets are checked before the packaged smoke test. Windows verifies the installer and the installed executable against the configured publisher. The workflow retains tested artifacts for manual release.

The macOS job reads environment secrets `MAC_CERTIFICATE`, `MAC_CERTIFICATE_PASSWORD`, `APPLE_ID` and `APPLE_APP_SPECIFIC_PASSWORD`, with environment variables `MAC_CERTIFICATE_NAME` and `APPLE_TEAM_ID`. Windows reads `WINDOWS_CERTIFICATE` and `WINDOWS_CERTIFICATE_PASSWORD`, and compares the Authenticode certificate subject with `WINDOWS_SIGNER_SUBJECT`. Configure the signing mechanism supported by your certificate issuer before running the job.

For macOS, supply the Developer ID Application identity and private key as a password-protected, base64-encoded P12. Set `MAC_CERTIFICATE_NAME` to the part of its name after `Developer ID Application:`. The Windows job accepts a base64-encoded PFX when the issuer supports this use. A hardware-backed or cloud-managed Windows key needs the issuer's signing integration. [Apple Developer ID certificates](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/) · [electron-builder code signing](https://www.electron.build/docs/features/code-signing/)
