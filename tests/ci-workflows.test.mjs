import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const workflows = ".github/workflows";
const read = (file) => readFileSync(file, "utf8");

test("the quality gate workflow checks the Control Center and runs on working branches", () => {
  const text = read(path.join(workflows, "quality-gate.yml"));
  assert.match(text, /run: node scripts\/quality-gate\.mjs/);
  // The gate itself does not typecheck or build the Control Center; CI must.
  assert.match(text, /run: npm --prefix interfaces\/control-center run typecheck/);
  assert.match(text, /run: npm --prefix interfaces\/control-center run build/);
  assert.match(text, /^  pull_request:$/m);
  assert.match(text, /^  workflow_dispatch:$/m);
  for (const branch of ["main", '"codex/**"', '"claude/**"']) assert.ok(text.includes(`      - ${branch}\n`), `push trigger for ${branch}`);
});

test("every workflow action is pinned to a commit", () => {
  const files = readdirSync(workflows).filter((name) => /\.ya?ml$/.test(name));
  assert.ok(files.length >= 3);
  for (const file of files) {
    const uses = read(path.join(workflows, file)).split("\n").filter((line) => /^\s*-?\s*uses:/.test(line));
    assert.ok(uses.length > 0, `${file} uses at least one action`);
    for (const line of uses) assert.match(line, /uses: [\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+(\.\d+){0,2}$/, `${file}: ${line.trim()}`);
  }
});

test("the release workflow notarizes and verifies the disk image before uploading it", () => {
  const workflow = read(path.join(workflows, "signed-desktop.yml"));
  const steps = [
    "--config.dmg.sign=true",
    'xcrun notarytool submit "$image"',
    'test "$status" = "Accepted"',
    'xcrun stapler staple "$image"',
    'codesign --verify --strict "$image"',
    'xcrun stapler validate "$image"',
    'spctl --assess --type open --context context:primary-signature --verbose "$image"',
    'node interfaces/desktop/smoke.mjs "$volume/Pritha.app/Contents/MacOS/Pritha"',
    "uses: actions/upload-artifact@",
  ];
  let previous = -1;
  for (const step of steps) {
    const position = workflow.indexOf(step);
    assert.ok(position > previous, `missing or out-of-order disk image release check: ${step}`);
    previous = position;
  }
});

test("workflows use a Node.js version that the Control Center supports", () => {
  const minimum = /"node": ">=(\d+)/.exec(read("interfaces/control-center/package.json"));
  assert.ok(minimum);
  for (const file of readdirSync(workflows).filter((name) => /\.ya?ml$/.test(name))) {
    const text = read(path.join(workflows, file));
    const versions = [...text.matchAll(/node-version:\s*["']?(\d+)/g), ...text.matchAll(/^\s+- (\d+)$/gm)].map((match) => Number(match[1]));
    assert.ok(versions.length > 0, `${file} selects a Node.js version`);
    for (const version of versions) assert.ok(version >= Number(minimum[1]), `${file} uses Node.js ${version}`);
  }
});

test("Dependabot watches the directory that holds the runtime dependencies", () => {
  const text = read(".github/dependabot.yml");
  const entries = text.split(/\n(?=  - package-ecosystem:)/).slice(1).map((entry) => ({
    ecosystem: /package-ecosystem: (\S+)/.exec(entry)?.[1],
    directory: /directory: (\S+)/.exec(entry)?.[1],
  }));
  assert.ok(entries.some((entry) => entry.ecosystem === "npm" && entry.directory === "/interfaces/control-center"));
  assert.ok(entries.some((entry) => entry.ecosystem === "npm" && entry.directory === "/interfaces/desktop"));
  assert.ok(entries.some((entry) => entry.ecosystem === "github-actions"));
  assert.ok(entries.some((entry) => entry.ecosystem === "pip"));
  // The lockfile that Dependabot must see exists where the entry points.
  assert.match(read("interfaces/control-center/package-lock.json"), /"node_modules\/next"/);
});
