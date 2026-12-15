# Pritha desktop

[Download an installer](../README.md#download-the-desktop-app) and open Pritha. The first window opens the Agents catalog. Choose **Knowledge**, search for a word such as `bootstrap`, then open a title to read the indexed passages. This works offline with a fresh installation. The public edition includes one optional Brief Desk example. The agent directory starts empty.

**OpenRouter chat** sends the conversation you type to the OpenRouter model you choose. Paste your OpenRouter model ID and personal API key, then click **Send**. Sending a message uses your provider account. The conversation is saved on this computer. **Clear conversation** removes the saved exchange. Leaving the page clears the key from the form. OpenRouter chat has no access to workspace files, tools or agent permissions.

**Task Chat**, **Voice**, **Agents**, **Settings** and **Dev** open the same screens as the source edition. A live voice session needs compatible audio hardware and a configured voice provider. Agentic task providers retain their existing executor, authentication and sandbox requirements. Select the relevant provider in Settings to see its readiness. [Provider setup](../START_HERE.md)

## Files and updates

**File → Open workspace folder** opens the writable Markdown and project files. Private application data lives under your operating system's Pritha data folder. `Workspace`, `State` and `Agents` are siblings. Quit Pritha before copying the whole data folder for a backup. Closing the last window stops the desktop server. Each launch binds to loopback and accepts requests from its own window.

Install a new desktop version over the application using the same OS account. The program refreshes unchanged bundled files, keeps edited documents and private agents, and rebuilds the search index when the bundled revision changes. To return to an earlier application version, quit Pritha and reinstall that version. Restore your corresponding data backup when reverting changes to your own data.

## First launch on macOS and Windows

The v0.2.0 downloads have no Apple Developer ID notarization or Windows publisher signature. The OS may ask for confirmation or block launch, depending on local security policy. On a managed computer your administrator controls which applications may run. [Apple Gatekeeper](https://support.apple.com/en-us/102445) · [Microsoft SmartScreen](https://learn.microsoft.com/en-us/windows/security/operating-system-security/virus-and-threat-protection/microsoft-defender-smartscreen/)

## Building a release

From a clean checkout of the reviewed commit, use Node.js 24 and run the following maintainer commands on the target OS.

```sh
npm --prefix interfaces/desktop ci --ignore-scripts
npm --prefix interfaces/control-center ci --ignore-scripts
npm --prefix interfaces/desktop run prepare:bundle
npm --prefix interfaces/desktop run package
```

Preparation audits the Git commit, extracts its files into a temporary directory, builds the Control Center with locked dependencies and verifies the official Node.js download against its pinned SHA-256. It never uses the working copy's agent directories or generated indexes. The desktop workflow opens each installer on its target OS and tests a new, disposable profile. Use the resulting installers from the reviewed main commit when publishing a release. [Release checklist](release.md) · [Node.js release checksums](https://nodejs.org/dist/v24.24.0/SHASUMS256.txt)
