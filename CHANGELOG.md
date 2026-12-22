# Changelog

All notable changes to this project will be documented in this file.

The format follows Keep a Changelog, and this project uses semantic versioning for public releases.

## 0.6.0 — Task Chat providers and lightweight agents

- Choose a lightweight agent or text-only transport for Local and OpenRouter. Both stream Chat Completions directly. File edits and shell commands use Pritha’s workspace approvals.
- Reopen Task Chat after an interrupted local model check. Pritha can start the model again once it verifies that the previous process has exited.
- Set a default route for new Task Chats or choose the provider, model and transport for a single conversation. Existing chats keep their bindings.
- Connect DeepSeek or Google in Settings. Review the proposed context and workspace before continuing a supported conversation with another provider.
- Register a second local model for testing on Apple Silicon. The optional oMLX adapter checks the selected installation and model files. The existing primary model stays selected until the operator changes it. [Local models and rollback](07_workflows/local-provider-offline.md)
- Compare saved readiness reports in Proactivity, see which decisions need attention and start a technology review on demand.
- Run independent Voice Control analyses and retry an upload using its existing confirmation. NeuralDeep speech playback validates the returned WAV data when the server labels it as MPEG.

## 0.5.0 — Offline startup and Help on every screen

- Open Pritha directly in the English offline setup guide on every launch, including after an upgrade.
- Choose OpenRouter, OpenAI, Anthropic or NeuralDeep, then activate a persistent Pritha assistant with your key or a connection from Settings. OpenRouter selects a free model by default.
- Open **Help** from desktop or mobile navigation to ask about the current page and return to your work. The assistant remembers the conversation across screens and launches.
- Use **Continue in Task Chat** to carry the conversation and your next request into an editable draft for files and tools. One-time desktop connections remain available under **Other chat connections**.

## 0.4.1 — Desktop child model connections

- Installed agents can send authenticated model requests through Desktop. The broker recognizes the dated OpenAI model IDs for contracts pinned to `gpt-4.1` or `gpt-4.1-nano` and rejects a different model in the response.
- OpenAI shut down API access to GPT-4.1 nano on October 23, 2026. GPT-4.1, GPT-4.1 mini, GPT-4o and GPT-4o mini reach their API shutdown on January 14, 2027. Migrate agents that use these models. [OpenAI API deprecations](https://developers.openai.com/api/docs/deprecations)
- File edits preserve executable permissions under a restrictive umask. Concurrent access to SQLite tolerates temporary journal files disappearing between checks.
- Control Center validates the HTTP Host header and prevents embedding its pages in a frame. Release builds support publisher signing on Windows and signing and notarization on macOS.

## 0.4.0 — Agent delegation and Task Chat recovery

- Give one local agent permission to delegate a specific task to another. The operator reviews the capability, grants access and enables delegation for the instance. A caller reports when its specialist is unavailable.
- Use **Check history** after an interrupted Task Chat send to see whether Pritha recorded that message. The check is read-only and matches the original message ID.
- See what **Queue** and **Steer now** will do in a new Task Chat. The hint follows the selected provider and model.
- Set an agent's HTTP port in a Local factory chat. Pritha remembers the latest explicit selection when you resume and reports a conflict before creating the Contract.

## 0.3.0 — Desktop updates, chat setup and agent dictionaries

- See new stable GitHub releases inside Control Center and read the changes before downloading. Desktop offers the matching installer and the source edition offers the tagged ZIP.
- Postpone a version for 24 hours or check again from Settings. Downloads start only when requested. Existing agent projects have a separate lifecycle.
- On a fresh installation, the built-in setup guide answers questions in English before a provider key or internet connection is available.
- Connect an existing OpenAI or Anthropic API key, or follow the guide to create a personal OpenRouter key. **Only free models** filters the OpenRouter catalog to specific `:free` models.
- Choose **Continue in Task Chat** when a conversation needs files or tools. Review the conversation and your next message in an editable draft, choose a task provider and workspace, then send. Existing drafts and the original conversation stay available.
- The desktop interface and Windows installer use English. Direct chat requests English replies by default, and the handoff preserves the original language of your messages.
- Give selected child agents a shared metric dictionary. Review each connection and choose whether the agent can read or also publish definitions.
- Recover a completed Codex build after an empty, interrupted automatic Goal turn when its archive and measured usage agree.
- Compare saved document-grounded answers against the same evidence and review which questions each version gained or lost.
- Run up to three isolated test files at a time during the self-test, with a check that all nested test files are scheduled exactly once.

## 0.2.1 — First desktop conversation

- Start in Dark with a choice of a browser sign-in for an installed Codex runtime or direct text chat with Claude, OpenRouter or NeuralDeep. Discover models using a personal API key and send the first message from the same screen.
- Check the Codex account inside the desktop profile before admitting a new turn. Show recovery steps for authentication, model access, limits and connection errors.
- Report a working knowledge library as ready with an empty agent catalog. Preserve saved themes, conversations and workspace files on update.

## 0.2.0 — Desktop Control Center

- Added native installers with the full Control Center and bundled Node.js for Apple silicon, Intel Mac, Windows x64 and Debian/Ubuntu x64.
- Added first-run local knowledge search and a direct text chat using the operator’s OpenRouter account. Desktop workspaces retain personal edits, history and agents across application updates.

## 2026-09-07 — Cleanup completion

- Restored all 33 configured Playwright cases in an isolated instance, with no skipped tests; retained live services and private settings.
- Invalid delivery discovery now leaves chat usable; long paths wrap within mobile status cards.
- Optional absent legacy launchd jobs no longer report root drift; required, broken and foreign-root jobs remain visible.
- Extracted all 41 scaffold templates with byte-equal output across 11 scenarios and 456 files; documented NeuralDeep transfer requirements in roadmap revision 10.

## 2026-09-07 — Scoped cleanup

- Contract-selected child modules now agree across generated files, commands, documentation and smoke checks.
- Child projects include engineering tests; handoff records revision-bound results as advisory evidence. API process lifecycle tests cover owned process safety.
- Bounded JS probes use SIGKILL; identical helpers are shared and unused exports are removed after checking all consumers.
- Staged releases retry temporary HTTP/network failures once within bounded request and overall deadlines, retaining strict build, page and JavaScript checks and verified rollback.
- Task Chat renders local paths safely, normalizes file-operation labels, filters placeholder agent identity and offers explicit Start/Serve decision cards.
- Updated Russian guidance, commit-subject warnings, archived UI specifications under docs/ui-design and the separate NeuralDeep roadmap revision 9.

## 2026-09-06 — Pilot preparation

- Follow-up API process adapter preserves explicit ephemeral memory and keeps server/lifecycle implementation pending until delivery.
- Native Goal activation is bound before dispatch; archived usage and repair continuation retain prior spend and guidance.
- Serial unit tests use a 900-second deadline; the enclosing self-test quality process uses 1200 seconds.

- Persisted Goal and delivery budgets continue the same task/run, including iteration and time extensions; host verification remains available independently.
- Separate parent, build and Trial usage, retaining unknown usage and observed overshoot.
- Stable instance identity, versioned agent kinds, revision-bound verification, separate acceptance and applicable runtime controls.
- Headless CLI scaffold, reviewed argv probes, independent protected verifier inputs and explicit Trial waivers.
- Authored profiles and repeatable handoff, asynchronous bounded diagnostics, cache invalidation, durable cleanup diagnostics and research redaction before content locks.
- Strict managed page/chunk releases, Russian CLI guide, synthetic end-to-end example and a separate Codex CLI/provider roadmap for NeuralDeep.
- Manual pilots, empirical budget calibration and active-Goal mid-turn enforcement remain explicitly unvalidated.

## 2026-09-05 — Task Chat and fleet reliability

- Verified native history restoration across Codex upgrades, local archive, full response copy and original attachment delivery.
- Preserved numeric Settings drafts and loaded instance environment in memory entrypoints.
- Verified managed shutdown before rollback and recorded staged fleet release evidence.

## 2026-08-28 — Managed runtime baseline

- Established manager-owned Control Center lifecycle and strict page/chunk checks with isolated instance identities.
- Preserved native Codex history, Voice/music behavior and private runtime state during fleet updates.

## [0.1.0] - 2026-05-28

### Added

- Pritha alias-first CLI (`scripts/pritha.mjs`).
- Agents Mother compatibility shim.
- Modular Agents Mother lifecycle modules.
- Quality gate, golden checks and self-test pulse.
- English open-source documentation pack.

### Changed

- Public product identity is now Pritha.
- Markdown remains the source of truth; generated memory indexes remain rebuildable.
