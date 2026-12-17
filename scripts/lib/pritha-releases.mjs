import path from "node:path";
import { atomicWriteFile } from "./atomic-file.mjs";
import { providerJson } from "./provider-http.mjs";
import { resolvePrithaStateRoot, resolvePrithaStatePath } from "./paths.mjs";
import { privateStateDirectory } from "./private-state-path.mjs";
import { readBoundedRegularFile } from "./safe-file-read.mjs";

const repository = "https://github.com/NumericalArt/Pritha";
const latestApi = "https://api.github.com/repos/NumericalArt/Pritha/releases/latest";
const day = 24 * 60 * 60 * 1000;
const stableTag = /^v(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})$/;
const installers = new Map([
  ["darwin-arm64", ["mac", "Pritha-mac-arm64.dmg"]],
  ["darwin-x64", ["mac", "Pritha-mac-x64.dmg"]],
  ["win32-x64", ["windows", "Pritha-win-x64.exe"]],
  ["linux-x64", ["linux", "Pritha-linux-x64.deb"]],
]);
const pending = new Map();

export function prithaReleaseDirectory() {
  return privateStateDirectory(resolvePrithaStateRoot(), resolvePrithaStatePath("private", "pritha-updates"));
}

function isNewer(latest, installed) {
  if (!stableTag.test(latest) || !stableTag.test(installed)) return false;
  const left = latest.slice(1).split(".").map(Number);
  const right = installed.slice(1).split(".").map(Number);
  const difference = left.findIndex((part, i) => part !== right[i]);
  return difference !== -1 && left[difference] > right[difference];
}

// Render release notes as inert text. Download destinations come from the release inventory.
function plainNotes(body) {
  if (typeof body !== "string") return "";
  return body.slice(0, 12000).replace(/\r/g, "").split("\n").map(line => {
    const text = line.replace(/!?\[([^\]\n]{0,300})\]\([^\s)]{1,2048}\)/g, "$1")
      .replace(/^\s*#{1,6}\s+/, "").replace(/\*\*|__/g, "").replace(/^\s*[-*]\s+/, "• ");
    if (text.startsWith("|")) {
      if (/^[\s|:-]+$/.test(text)) return "";
      return text.split("|").map(cell => cell.trim()).filter(Boolean).join(" · ");
    }
    return text;
  }).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function publicRelease(raw) {
  const tag = raw?.tag_name;
  if (typeof tag !== "string" || !stableTag.test(tag) || raw.draft !== false || raw.prerelease !== false ||
      !Number.isFinite(Date.parse(raw.published_at)) || raw.html_url !== repository + "/releases/tag/" + tag ||
      !Array.isArray(raw.assets)) throw new Error("Invalid published release");
  const names = [...installers.values()].map(([, name]) => name);
  return {
    tag, notes: plainNotes(raw.body),
    assets: names.filter(name => raw.assets.some(asset => asset?.state === "uploaded" && asset.name === name &&
      asset.browser_download_url === repository + "/releases/download/" + tag + "/" + name)),
  };
}

function readRecord(directory, filename) {
  try {
    return JSON.parse(readBoundedRegularFile(path.join(directory, filename), { maxBytes: 96000 }).text);
  } catch {
    return null;
  }
}

function readCheck(directory) {
  const cache = readRecord(directory, "check.json");
  if (!(Number.isSafeInteger(cache?.checkedAt) && cache.checkedAt > 0) || typeof cache.failed !== "boolean") return null;
  const release = cache.release;
  if (release === null && cache.failed) return cache;
  if (typeof release?.tag !== "string" || !stableTag.test(release.tag) ||
      typeof release.notes !== "string" || !Array.isArray(release.assets)) return null;
  return cache;
}

async function latestCheck(directory, { manual, fetchImpl, now }) {
  const previous = readCheck(directory);
  const age = now - (previous?.checkedAt ?? 0);
  if (!manual && previous && age >= 0 && age < day) return previous;
  if (pending.has(directory)) return pending.get(directory);
  const request = (async () => {
    let release = previous?.release ?? null;
    let failed = false;
    try {
      const raw = await providerJson(latestApi, { fetchImpl, timeoutMs: 6000, maxBytes: 256 * 1024,
        headers: { accept: "application/vnd.github+json", "user-agent": "Pritha-release-check" } });
      release = publicRelease(raw);
    } catch {
      failed = true;
    }
    const result = { checkedAt: now, failed, release };
    atomicWriteFile(path.join(directory, "check.json"), JSON.stringify(result));
    return result;
  })();
  pending.set(directory, request);
  try { return await request; } finally { pending.delete(directory); }
}

export async function checkPrithaRelease({ directory, installedVersion, desktop, manual = false,
  platform = process.platform, arch = process.arch, now = Date.now(), fetchImpl = globalThis.fetch }) {
  const check = await latestCheck(directory, { manual, now, fetchImpl });
  const result = { installedVersion, checkedAt: check.checkedAt, nextCheckAt: check.checkedAt + day,
    failed: check.failed, release: null, snoozedUntil: null };
  if (!stableTag.test(installedVersion)) return { ...result, failed: true };
  const latest = check.release;
  if (!latest || !isNewer(latest.tag, installedVersion)) return result;

  const page = repository + "/releases/tag/" + latest.tag;
  const installer = installers.get(platform + "-" + arch);
  let kind = "release", url = page;
  if (!desktop) {
    kind = "source";
    url = repository + "/archive/refs/tags/" + latest.tag + ".zip";
  } else if (installer && latest.assets.includes(installer[1])) {
    kind = installer[0];
    url = repository + "/releases/download/" + latest.tag + "/" + installer[1];
  }
  const reminder = readRecord(directory, "reminder.json");
  const until = reminder?.until;
  const snoozedUntil = reminder?.tag === latest.tag && Number.isSafeInteger(until) && until > now && until <= now + day ? until : null;
  return { ...result, release: { tag: latest.tag, notes: latest.notes, page, kind, url }, snoozedUntil };
}

export function deferPrithaRelease({ directory, installedVersion, tag, now = Date.now() }) {
  if (!isNewer(tag, installedVersion) || readCheck(directory)?.release?.tag !== tag) return null;
  const until = now + day;
  atomicWriteFile(path.join(directory, "reminder.json"), JSON.stringify({ tag, until }));
  return until;
}
