# Publishing Pritha to GitHub

Users can download a desktop installer, download the source ZIP or clone the default branch. The
installation walkthrough is in the [English README](../README.md) and
[Russian README](../README.ru.md).

## Publish a change

Work on a branch based on the public `main`. Stage the shared source, Markdown
and tests for the change. Review the actual Git index before creating a commit.

```sh
git diff --cached --stat
node scripts/check-public-distribution.mjs
node scripts/privacy-audit.mjs --strict
node scripts/validate-memory.mjs
npm test --silent
node scripts/quality-gate.mjs
node scripts/golden-checks.mjs --with-embeddings
node scripts/pre-push-audit.mjs --strict
```

After committing, fetch the destination branch and check every outgoing commit.
The check also catches a project added in a commit and removed in a later one.

```sh
git fetch origin main
node scripts/check-public-distribution.mjs --outgoing HEAD origin/main
git push --set-upstream origin HEAD
```

Open a pull request against `main`. Review the archive checks, the first search
on macOS and Linux, and the project's Quality Gate before merging. The
[optional Git hooks](../.githooks/README.md) run local checks at commit and push.
GitHub Actions check a branch after it has been sent to GitHub.

Use your configured SSH or HTTPS credentials to push a branch. Creating a
public download or searching a fresh copy requires no GitHub credentials.

## Public contents

The public checkout carries Pritha, shared authored knowledge and the reviewed
Brief Desk bundle. Its contents are checked against the
[adoption inventory](../03_reviews/2026-11-01-brief-desk-adoption.json).
A user starts with an empty agent directory. Each installation owns its agent
projects, contracts, registry, reports and session history. SQLite, full-text
indexes and embeddings can be rebuilt locally. [Memory contract](memory.md)

## Check the download

Download the ZIP for the revision being reviewed on GitHub. Extract it,
open the directory containing `package.json`, and run the first search.

```sh
npm start
npm run search -- bootstrap
```

The results include paths to matching Markdown documents. On GitHub, the
Public download workflow also runs this check on both macOS and Linux
with only Node.js on the executable search path.

## Releases

A merge and a release are separate operations. When an operator approves a
release, follow the version, tag, verification and release notes workflow.
[Release checklist](release.md)

For a Desktop release, use the same reviewed `main` commit for all four installers.
Take the Linux Debian package from its successful **Desktop installers** run.
Run **Signed desktop installers** for that commit in the `desktop-release`
environment to produce both notarized macOS disk images and the publisher-signed
Windows installer. Each workflow opens its packages on the target OS. Record a
SHA-256 for each final installer and attach the four files and `SHA256SUMS.txt`
to the release. Verify that the anonymous download links in both READMEs return
those same files.
[Desktop packaging](desktop.md)
