import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkPrithaRelease, deferPrithaRelease } from "../scripts/lib/pritha-releases.mjs";

const day = 86400000;
const repository = "https://github.com/NumericalArt/Pritha";
const names = ["Pritha-mac-arm64.dmg", "Pritha-mac-x64.dmg", "Pritha-win-x64.exe", "Pritha-linux-x64.deb"];
function published(tag = "v0.2.10") {
  return { tag_name: tag, html_url: repository + "/releases/tag/" + tag, draft: false, prerelease: false,
    published_at: "2026-12-17T00:00:00Z", body: "## Changes\n- **Offline** [guide](https://example.invalid/)",
    assets: names.map(name => ({ name, state: "uploaded", browser_download_url: repository + "/releases/download/" + tag + "/" + name })) };
}
function fixture(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "pritha-release-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return { directory, installedVersion: "v0.2.9", now: Date.UTC(2026, 11, 17), desktop: true,
    fetchImpl: async (url, init) => {
      assert.equal(url, "https://api.github.com/repos/NumericalArt/Pritha/releases/latest");
      assert.deepEqual(Object.keys(init.headers).sort(), ["accept", "user-agent"]);
      assert.equal(init.redirect, "error");
      return Response.json(published());
    } };
}

test("a stable numbered release selects each shipped installer and the tagged source archive", async t => {
  const options = fixture(t);
  for (const [platform, arch, index] of [["darwin", "arm64", 0], ["darwin", "x64", 1], ["win32", "x64", 2], ["linux", "x64", 3]]) {
    const { release, failed } = await checkPrithaRelease({ ...options, platform, arch });
    assert.equal(failed, false);
    assert.equal(release.url, repository + "/releases/download/v0.2.10/" + names[index]);
    assert.equal(release.notes, "Changes\n• Offline guide");
  }
  assert.equal((await checkPrithaRelease({ ...options, platform: "win32", arch: "arm64" })).release.kind, "release");
  assert.equal((await checkPrithaRelease({ ...options, desktop: false })).release.url, repository + "/archive/refs/tags/v0.2.10.zip");
  for (const installedVersion of ["v0.2.10", "v0.3.0", "v1.0.0"]) {
    assert.equal((await checkPrithaRelease({ ...options, installedVersion })).release, null);
  }
  assert.equal((await checkPrithaRelease({ ...options, installedVersion: "unknown" })).failed, true);
});

test("incomplete or foreign assets fall back to the real release page", async t => {
  const options = fixture(t);
  for (const change of [{ state: "open" }, { browser_download_url: "https://example.invalid/download" }, { name: "Pritha-other.dmg" }]) {
    const data = published();
    Object.assign(data.assets[0], change);
    const { release } = await checkPrithaRelease({ ...options, platform: "darwin", arch: "arm64", manual: true, fetchImpl: async () => Response.json(data) });
    assert.equal(release.kind, "release");
    assert.equal(release.url, data.html_url);
  }
});

test("unpublished, preview and invalid release data are never offered", async t => {
  const options = fixture(t);
  for (const data of [{ ...published(), draft: true }, { ...published(), prerelease: true }, published("v0.3.0-rc.1"),
    published("v1.0.0/elsewhere"), { ...published(), published_at: null }, { ...published(), html_url: "https://example.invalid/" }]) {
    const result = await checkPrithaRelease({ ...options, manual: true, fetchImpl: async () => Response.json(data) });
    assert.equal(result.failed, true);
    assert.equal(result.release, null);
  }
});

test("automatic requests coalesce and persist across checks, manual refresh bypasses the day", async t => {
  const options = fixture(t);
  let calls = 0;
  let tag = "v0.2.10";
  options.fetchImpl = async () => { calls++; return Response.json(published(tag)); };
  await Promise.all([checkPrithaRelease(options), checkPrithaRelease(options)]);
  assert.equal(calls, 1);
  tag = "v0.3.1";
  assert.equal((await checkPrithaRelease({ ...options, now: options.now + day - 1 })).release.tag, "v0.2.10");
  assert.equal((await checkPrithaRelease({ ...options, manual: true })).release.tag, tag);
  await checkPrithaRelease({ ...options, now: options.now + day });
  assert.equal(calls, 3);
});

test("snooze survives reopening, expires and only suppresses its own release", async t => {
  const options = fixture(t);
  await checkPrithaRelease(options);
  assert.equal(deferPrithaRelease({ ...options, tag: "v1.0.0" }), null);
  const until = deferPrithaRelease({ ...options, tag: "v0.2.10" });
  assert.equal(until, options.now + day);
  assert.equal((await checkPrithaRelease({ ...options, now: options.now + 1 })).snoozedUntil, until);
  assert.equal((await checkPrithaRelease({ ...options, now: until })).snoozedUntil, null);
  const next = await checkPrithaRelease({ ...options, manual: true, fetchImpl: async () => Response.json(published("v0.2.11")) });
  assert.equal(next.snoozedUntil, null);
  assert.equal(deferPrithaRelease({ ...options, tag: "v0.2.10" }), null);
});

test("offline and rate-limited checks retry manually and preserve any last known release", async t => {
  const options = fixture(t);
  let calls = 0;
  const offline = async () => { calls++; throw new Error("offline"); };
  const failed = await checkPrithaRelease({ ...options, fetchImpl: offline });
  assert.equal(failed.failed, true);
  assert.equal(failed.release, null);
  await checkPrithaRelease({ ...options, fetchImpl: offline });
  assert.equal(calls, 1);
  assert.equal((await checkPrithaRelease({ ...options, manual: true })).failed, false);
  const limited = await checkPrithaRelease({ ...options, manual: true, fetchImpl: async () => new Response(null, { status: 429 }) });
  assert.equal(limited.failed, true);
  assert.equal(limited.release.tag, "v0.2.10");
});

test("damaged cache is recoverable and a cached release cannot supply an external installer URL", async t => {
  const options = fixture(t);
  const forged = { checkedAt: options.now, failed: false, release: { tag: "../oops", notes: "", assets: [] } };
  writeFileSync(path.join(options.directory, "check.json"), JSON.stringify(forged));
  assert.equal((await checkPrithaRelease(options)).release.tag, "v0.2.10");
  writeFileSync(path.join(options.directory, "reminder.json"), "{");
  assert.equal((await checkPrithaRelease(options)).snoozedUntil, null);
});
