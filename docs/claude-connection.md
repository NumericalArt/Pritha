---
id: pritha-claude-connection
type: workflow
status: active
created: 2026-11-02
updated: 2026-12-17
topics: [pritha, onboarding, claude, authentication]
tools: [Pritha, Claude Code, macOS Keychain]
sources:
  - https://code.claude.com/docs/en/setup
  - https://code.claude.com/docs/en/authentication
  - https://platform.claude.com/docs/en/api/overview
  - https://platform.claude.com/docs/en/build-with-claude/vision
  - https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls
related:
  workflows: [START_HERE.md, 07_workflows/first-run-setup.md, 07_workflows/2026-11-01-pritha-provider-convergence-roadmap.md]
supersedes: []
superseded_by: []
source_version: Claude Code 2.1.296; Pritha provider convergence
retrieved: 2026-11-02
verified: 2026-11-03
subject: {kind: pritha, id: pritha}
privacy: public
retention: durable
review_status: reviewed-source
confidence: medium
---

# Connect Claude

## Send a desktop message

1. Open **Connect & chat** and choose **Claude · Anthropic API**.
2. Enter a workspace-scoped Developer API key from an Anthropic account with API billing enabled. **Get an API key** opens the key page in your browser.
3. Click **Find models**, select a model, type your message and press **Send**.

The desktop app calls Anthropic directly. The key stays in the form for this visit. [Anthropic API overview](https://platform.claude.com/docs/en/api/overview)

## Use Claude Code for agent tasks

Task Chat and agent builds use an installed Claude Code CLI. If it is missing, follow the
[official installation guide](https://code.claude.com/docs/en/setup) and check
`claude --version`. Pritha checks the installed CLI and required sandbox features
before allowing a task. The reviewed external runtime currently supports macOS.

Open **Settings → Providers → Claude Code** and choose one connection mode:

| Mode | What you provide | Where it is used |
| --- | --- | --- |
| API key | An Anthropic API key entered in Settings | Task Chat and builds with a reserved token budget |
| Local CLI session | Browser sign-in to your eligible Claude account | Personal Task Chat through the official CLI |

These connections are independent. Choosing a native session does not configure
API billing, and a build that needs an API key cannot silently switch to it.
Account eligibility is defined by
[Claude Code authentication](https://code.claude.com/docs/en/authentication).

## Sign in with a Claude account

1. Select **Local CLI session**, choose a model and save the preset.
2. Press **Copy sign-in command** and paste the complete command into Terminal.
   It already selects this Pritha installation and its private state; you do
   not need to edit paths or environment variables.
3. Complete the browser sign-in. If Claude asks for a browser code, paste it
   into that terminal prompt. Wait for the command to finish with
   `"authenticated":true`.
4. Refresh the provider status in Settings, choose **Set default for tasks + Voice**, and
   send a short task in a new Task Chat. The first successful task also confirms
   that this account can use the selected model.

The command can run from any directory. A successful sign-in is retained for
this installation; ordinary later tasks do not require repeating it. An expired
or revoked session can require another sign-in. Existing chats retain their
original provider and model.

Pritha gives the unmodified Claude CLI a private configuration directory and
lets it manage its own login. The host does not extract OAuth tokens. On macOS,
the trusted CLI uses the user's Keychain; model tools run separately and do not
receive that filesystem access. Other Pritha installations and an ordinary
standalone Claude session are not automatically imported.

## Connect an API key

Select **API key**, enter the key in the provider password field and save it.
Choose a model from the available catalog, save the preset and refresh status.
Then select **Set default for tasks + Voice** and send a short task. This mode uses API
billing. Never put a key into a chat message or a tracked repository file.

## If sign-in does not finish

| Message or symptom | Next action |
| --- | --- |
| Claude CLI is unavailable or its version is unverified | Check the CLI installation and version using the official guide; retry the readiness check. |
| macOS confirms that the login Keychain is locked | Unlock it using macOS Keychain Access, then retry the copied sign-in command once. Enter the password only in the local macOS prompt. |
| Saving the login or API key fails although Keychain is unlocked; access is denied | Stop repeated key entry or sign-in attempts. An unlocked Keychain does not prove that a particular credential can be read or saved. Preserve the diagnostic code and refresh readiness after the macOS access problem is resolved. |
| Saving times out or cannot be confirmed | Refresh provider status before trying again. The write may have finished even when its response was lost; an error alone does not prove that the key was not saved. |
| The key is saved, but the connection is not ready | Refresh provider status and address its reported authentication, model or runtime issue. Do not resave the key just because readiness failed. |
| Browser sign-in finished, but `authenticated` is false | Use this instance's complete copied command and finish its terminal prompt. A browser page alone does not confirm that credentials were saved. |
| Sign-in is ready, but the first task reports model access or billing failure | Check that the selected account and model are available in the chosen connection mode. |
| Claude Code asks you to sign in again, or Anthropic reports an expired OAuth session | Repeat the instance's copied sign-in command, then continue the chat. A local `authenticated` status confirms stored sign-in, while the first task checks whether Anthropic still accepts it. |
| Native session cannot be verified after an interrupted command | Preserve the private state and report the diagnostic code. Do not delete locks or credentials to force another run. |

Keys, browser login URLs, authorization codes and Keychain contents should never
be sent to Pritha chat or included in a bug report. The diagnostic status and
CLI version are enough to begin troubleshooting.

The release roadmap records automated checks separately from real account,
fresh-installation and first-task acceptance. Installation instructions alone
do not constitute a completed live acceptance test.

## Pictures in Task Chat

The verified Claude Code 2.1.296 transport supports PNG, JPEG, GIF and WebP when
the selected model supports images. Pritha currently permits 5 MiB per image
and 15 MiB of images in a request; its original attachments stay unchanged.
The model reads an attached picture through the chat's `read_file` capability.
An attachment from another chat cannot be read by its ID or filesystem path.
Earlier pictures remain available when the conversation continues.

Claude Code can downscale an image internally. In API-key mode Pritha restores
the verified original before request token counting and dispatch, including
on resume. The local CLI session uses the official CLI's own image handling
over opaque TLS; Pritha does not inspect that connection or extract OAuth.
An unsupported CLI or a model without confirmed image input keeps the image
blocker and preserves the draft. Model or sign-in failures do not select a
different provider automatically.
