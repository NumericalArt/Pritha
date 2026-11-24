---
id: release
type: artifact
status: processed
created: 2026-06-01
updated: 2026-06-01
topics:
  - privacy-preserving-intake
tools:[]
sources:
  - source-92168d05-af8a-4189-9fa8-66a3a266490c
related:
  workflows:
    - 07_workflows/privacy-preserving-intake.md
source_type: image
source_class: image
ingested_at: 2026-06-01
processed_at: 2026-06-01T21:03:38.468Z
retention_status: source-purged
usefulness: medium
evidence_quality: medium
anonymous_source_id: source-92168d05-af8a-4189-9fa8-66a3a266490c
---

# Artifact: source-92168d05-af8a-4189-9fa8-66a3a266490c

Date: 2026-06-01
Status: processed
Source class: image
Retention: source-purged

This document describes the safe publication path for Pritha.

## Current Release Target

- Repository name: `pritha`
- Default branch: `main`
- Initial tag: `v0.1.0`
- Visibility flow: create private, verify, then flip public manually.

Repository owner, machine notes and private publication details belong in the
sibling `secure-handoffs/` directory, outside this repository.

## Before First Push

Run:

```sh
node scripts/validate-memory.mjs
node scripts/privacy-audit.mjs --strict
npm test --silent
node scripts/quality-gate.mjs
node scripts/golden-checks.mjs --with-embeddings
node scripts/pre-push-audit.mjs --strict
node scripts/secret-scan.mjs
```

`secret-scan.mjs` runs gitleaks over the whole history with the default rules.
It first proves that the scanner reports a planted credential with this
repository's `.gitleaks.toml`; a configuration without
`[extend] useDefault = true` loads no rules and would report any repository as
clean. The pre-push audit runs the same check when gitleaks is installed, and
the `Secret Scan` workflow runs it in CI with a pinned, checksum-verified
gitleaks release. A reviewed false positive goes into `.gitleaksignore` with
its reason; a new synthetic value in a test gets an inline `gitleaks:allow`
comment.

Then perform a manual review of:

- `.env.example` contains no real secrets.
- Shared Markdown, `.memory/schema.sql` and `.memory/README.md` are tracked.
- Run `node scripts/check-public-distribution.mjs` on the staged checkout.
  Brief Desk is the only bundled agent project. Generated databases, child
  lifecycle records, voice sessions and private runtime data stay local.
- No local absolute paths or private identifiers remain in the public snapshot.
- `LICENSE`, `README.md`, `CONTRIBUTING.md`, `SECURITY.md` and `CHANGELOG.md`
  are present.

Optional one-time local scanners:

```sh
trufflehog filesystem .
```

TruffleHog stays a local tool: do not add it as a project dependency. gitleaks
is not a project dependency either; CI downloads one pinned release for the
scan job.

On this Mac mini, release helper tools were installed into `~/.local/bin`:
`gh`, `gitleaks`, `trufflehog`, `rg` and an `ffmpeg` wrapper backed by
`imageio-ffmpeg`. `gh auth login` is still required before using GitHub CLI
operations unless SSH/deploy-key authentication is configured separately.

## Release Status Gate

Use the release status script before and after configuring the GitHub remote:

```sh
npm run release-status
node scripts/github-release-status.mjs --json
node scripts/github-release-status.mjs --online --strict
```

The default mode is safe and non-mutating. It reports local readiness plus the
remaining external proof: origin remote, remote `main`, tag `v0.1.0`, live CI,
branch protection, GitHub Release and fresh public clone. `--strict` exits
non-zero until every required external proof is present.

## GitHub Repository Setup

For the durable checklist used by Pritha/Codex after v0.1, see
`docs/github-publish-and-push.md`.

1. Create the repo as private.
2. Add the remote:
   ```sh
   git remote add origin git@github.com:<owner>/pritha.git
   ```
3. Authenticate:
   ```sh
   gh auth login
   ssh -T git@github.com
   ```
   Either route is acceptable as long as it can push to the repository.
4. Push `main`.
5. Confirm GitHub Actions are green.
6. Configure branch protection or ruleset for `main`:
   - require pull request before merge;
   - require at least one approval;
   - require status checks from `Quality Gate`;
   - require branches to be up to date before merge;
   - block force pushes and deletions.
7. Keep path-filtered workflows such as `Memory Validate` and
   `Setup Wizard Smoke` as useful checks, but do not make them the only required
   status check unless GitHub rules are configured to avoid pending skipped
   checks.
8. Flip public only after a clean clone from GitHub passes the getting-started
   flow.

## CI

The repository ships:

- `.github/workflows/quality-gate.yml`
- `.github/workflows/memory-validate.yml`
- `.github/workflows/setup-wizard-smoke.yml`
- `.github/dependabot.yml`

Action versions were checked against upstream GitHub repositories on
2026-05-28. The workflows use `actions/checkout@v6`, `actions/setup-node@v6`
and `actions/setup-python@v6`. Recheck action versions before major release
work because GitHub Actions evolves quickly.

Primary references checked on 2026-05-28:

Linux CI installs portable Python dependencies only. `mlx-whisper` is treated
as a macOS local transcription helper and is not required for Ubuntu CI.

## Versioning

Use semantic versioning:

- Patch: docs, tests, small compatibility fixes.
- Minor: new Pritha workflow/module that remains backward compatible.
- Major: breaking scaffold/runtime contract changes.

## Tagging

After the release candidate is green:

```sh
git tag -a v0.1.0 -m "Pritha v0.1.0"
git push origin main
git push origin v0.1.0
```

Create a GitHub Release from the tag and copy the relevant entries from
`CHANGELOG.md`.

## Rollback

If the first public release exposes an issue:

1. Make the repository private again if privacy/security is affected.
2. Revoke any exposed token immediately.
3. Delete or replace the GitHub release if the artifact is unsafe.
4. Create a fix branch and document the incident in `SECURITY.md`/`CHANGELOG.md`
   if applicable.
