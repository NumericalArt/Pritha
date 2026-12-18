# Pritha desktop

[Download an installer](../README.md#download-the-desktop-app) and open Pritha. On the first visit, **Connect & chat** opens the offline setup guide. Use **Connection** to choose a provider when you are ready for a model conversation. Pritha starts in Dark and remembers your chosen appearance and last section.

- **OpenAI · API**, **Claude · Anthropic API**, **OpenRouter · API** and **NeuralDeep · API** send the text you enter to your provider. Enter a key issued by the selected service, click **Find models**, choose a model and send a message. You can also enter an exact model ID. API usage is billed by the chosen provider. Each connection keeps its own conversation on this device. Leaving the form clears its key. [Claude API authentication](https://platform.claude.com/docs/en/api/overview)
- **Codex · App Server** uses an installed Codex app or compatible CLI. Click **Sign in with ChatGPT**, then **Continue in browser** to authorize this Pritha profile. Return to Pritha, click **Check connection**, then **Write to Codex**. The resulting Task Chat uses Codex, regardless of the default for other tasks. An installed runtime can still need sign-in or model access. [Codex App Server](https://developers.openai.com/codex/app-server/)
- **Browse Knowledge offline** opens the local library. Search for `bootstrap` and open a result. The public edition includes one optional Brief Desk example. The agent directory starts empty.

**Task Chat**, **Voice**, **Agents**, **Settings** and **Dev** open the same screens as the source edition. A live voice session needs compatible audio hardware and a configured voice provider. Agentic task providers retain their existing executor, authentication and sandbox requirements. Select the relevant provider in Settings to see its readiness. [Provider setup](../START_HERE.md)

## Starting with the offline setup guide

On a fresh profile, **Connect & chat** opens the offline setup guide. The desktop interface and the guide use English regardless of the device language. Ask how to connect an account, use files or find a Control Center feature. Choose **Ask the setup guide** to return to it later. Connected models default to English replies. You can explicitly request another language in your message.

- **A first free model.** Ask about OpenRouter and open its connection. Use **Get an API key** to sign in or register with OpenRouter and create your own key. Enter it in the password field. Enable **Only free models**, click **Find models**, choose a specific model ending in `:free` and send a message. The available free models and request limits depend on the provider. [OpenRouter free models](https://openrouter.ai/collections/free-models)
- **An existing key.** Select **OpenAI · API**, **Claude · Anthropic API** or the service that issued your key. Enter it in the key field and use **Find models**. API usage is billed to that provider account. OpenAI API keys use text Chat Completions. **Codex · App Server** uses the installed runtime and its own sign-in. [OpenAI Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) · [Anthropic API](https://platform.claude.com/docs/en/api/overview)
- **Files and tools.** After a reply, choose **Continue in Task Chat**. The speakers, conversation and any unsent follow-up appear in an editable draft. Choose a ready task provider and workspace, then send. If setup is needed, visit **Settings → Providers** and return to Task Chat in the same window. For a conversation over the message limit, select or edit the context to carry forward.

## Continuing work in Task Chat

If a text send loses its confirmation, select **Check history** to look up that
specific message. When a turn is running, **Queue** holds the next message.
Providers that support **Steer now** can also receive a clarification during
the current turn.

When creating a local API agent in a Local factory chat, send a line such as
`HTTP port: 3179`. A later explicit port selection updates your choice for that
child. The factory checks ports declared by sibling agents and the Control
Center's own port before it writes the Contract.

To share a task between local agents, review the provider's capability
enrollment and grant it to the caller, then enable delegation for the
instance. Open the caller's card and use **Try this agent**. The caller
sends the task fields named by its grant and reports an unavailable
specialist. [Agent communication workflow](../07_workflows/agent-a2a-communication-selection.md)

## Files and updates

**File → Open workspace folder** opens the writable Markdown and project files. Private application data lives under your operating system's Pritha data folder. `Workspace`, `State` and `Agents` are siblings. Quit Pritha before copying the whole data folder for a backup. Closing the last window stops the desktop server. Each launch binds to loopback. The app window has its own access token. A managed child with an approved dictionary connection can use its scoped token on the dictionary endpoint.

From v0.3.0, opening Control Center checks the public GitHub release feed up to once every 24 hours. An open window checks again when due. **Review update** shows the publisher’s notes and the installer for the running application. **Remind me tomorrow** saves a 24-hour reminder for that version across relaunches. **Settings → General → Pritha updates → Check for updates** also opens a postponed release. The check works without a GitHub account. If GitHub is unavailable, you can continue working and retry in Settings. [GitHub release feed](https://docs.github.com/en/rest/releases/releases#get-the-latest-release)

Download the installer, finish your current tasks and quit Pritha. On macOS open the DMG and replace Pritha in Applications. On Windows run the downloaded installer. On Debian or Ubuntu open the package in the software installer. Launch Pritha again under the same OS account. The application refreshes unchanged bundled files, keeps edited documents and private agents, and rebuilds the search index when the bundled revision changes. To return to an earlier application version, quit Pritha and reinstall that version. Restore your corresponding data backup when reverting changes to your own data.

In the source edition, the notification offers the tagged source ZIP and a link to desktop installers for a terminal-free setup. A first desktop installation starts with its own workspace. Keep your existing folder, instance pointer and personal files when applying source changes. Managed installations use the staged update and rollback procedure. Git checkout maintenance remains in **Settings → Maintenance**. [Source installation storage](memory.md) · [Managed updates](../07_workflows/control-center-staged-release.md)

## First launch on macOS and Windows

The v0.3.0 downloads have no Apple Developer ID notarization or Windows publisher signature. The OS may ask for confirmation or block launch, depending on local security policy. On a managed computer your administrator controls which applications may run. [Apple Gatekeeper](https://support.apple.com/en-us/102445) · [Microsoft SmartScreen](https://learn.microsoft.com/en-us/windows/security/operating-system-security/virus-and-threat-protection/microsoft-defender-smartscreen/)

## Building a release

From a clean checkout of the reviewed commit, use Node.js 24 and run the following maintainer commands on the target OS.

```sh
npm --prefix interfaces/desktop ci --ignore-scripts
npm --prefix interfaces/control-center ci --ignore-scripts
npm --prefix interfaces/desktop run prepare:bundle
npm --prefix interfaces/desktop run package
```

Preparation audits the Git commit, extracts its files into a temporary directory, builds the Control Center with locked dependencies and verifies the official Node.js download against its pinned SHA-256. It never uses the working copy's agent directories or generated indexes. The desktop workflow opens each installer on its target OS and tests a new, disposable profile. Use the resulting installers from the reviewed main commit when publishing a release. [Release checklist](release.md) · [Node.js release checksums](https://nodejs.org/dist/v24.24.0/SHASUMS256.txt)
