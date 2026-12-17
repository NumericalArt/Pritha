import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { PROVIDER_LABELS } from "../scripts/lib/provider-profile.mjs";

function text(filePath) {
  return readFileSync(filePath, "utf8");
}

test("public install docs use bootstrap as the fresh-clone entrypoint", () => {
  const publicDocs = [
    "README.md",
    "docs/getting-started.md",
    "docs/prerequisites.md",
    "docs/troubleshooting.md",
    "interfaces/control-center/README.md",
  ];
  for (const file of publicDocs) {
    const body = text(file);
    assert.match(body, /bootstrap\.mjs/, `${file} should mention bootstrap`);
  }

  const freshCloneDocs = [
    "README.md",
    "docs/getting-started.md",
    "docs/github-publish-and-push.md",
  ];
  for (const file of freshCloneDocs) {
    const body = text(file);
    assert.doesNotMatch(body, /cp \.env\.example \.env/, `${file} should not require copying .env for fresh clone`);
    assert.doesNotMatch(body, /setup\.mjs --non-interactive/, `${file} should not use setup.mjs as the fresh-clone path`);
  }
});

test("both READMEs lead to the same downloadable ZIP and working search commands", () => {
  for (const name of ["README.md", "README.ru.md"]) {
    const body = text(name);
    assert.ok(body.includes("https://github.com/NumericalArt/Pritha/archive/refs/heads/main.zip"));
    assert.match(body, /npm start\s+npm run search -- bootstrap/);
    assert.match(body, /brief-desk-nd\/project\/README\.md/);
  }
  assert.equal(JSON.parse(text("package.json")).scripts.start, "node scripts/bootstrap.mjs prepare --profile minimal");
});

test("README introduces the agent builder and explains how to start in Codex", () => {
  const body = text("README.md");
  const introduction = body.split(/^## /m, 1)[0];

  assert.match(introduction, /AI agent/i);
  assert.match(introduction, /sources/i);
  assert.match(introduction, /requirements/i);
  assert.match(introduction, /local project/i);
  assert.doesNotMatch(introduction, /Codex-native/i);
  assert.match(body, /Create new agent/);
  assert.match(body, /Set up and start Pritha\./);
  assert.match(body, /bootstrap\.mjs prepare --profile local/);
  assert.match(body, /without the desktop app or Voice/i);
  assert.doesNotMatch(body, /local-first, voice-first Control Center/i);
});

test("public docs distinguish desktop search, provider tasks and optional Voice from the Codex setup", () => {
  const readme = text("README.md");
  const gettingStarted = text("docs/getting-started.md");
  const architecture = text("docs/architecture.md");

  assert.match(readme, /Knowledge.{0,150}offline/is);
  assert.match(readme, /Connect & chat/);
  assert.match(readme, /Voice.{0,80}microphone/is);
  assert.match(readme, /foreground.{0,50}localhost/i);
  assert.match(readme, /persistent service.{0,80}separate setup/i);
  assert.match(gettingStarted, /Task Chat.{0,90}Create new agent/is);
  assert.match(architecture, /Voice.{0,90}selected task provider/is);
});

test("public guides list all Task Chat providers with NeuralDeep last", () => {
  const labels = Object.values(PROVIDER_LABELS);
  for (const file of ["README.md", "README.ru.md", "START_HERE.md", "docs/architecture.md", "docs/pritha.md"]) {
    const body = text(file).replace(/^---\n[\s\S]*?\n---\n/, "");
    const lists = body.split(/(?<=[.!?])\s+|\n\s*\n/).filter(sentence => labels.every(label => sentence.includes(label)));
    assert.ok(lists.length, `${file} should name all supported task providers together`);
    for (const list of lists) {
      for (const label of labels.filter(label => label !== "NeuralDeep")) {
        assert.ok(list.indexOf(label) < list.indexOf("NeuralDeep"), `${file} should list ${label} before NeuralDeep`);
      }
    }
  }
});

test("interface manifests distinguish current Control Center and integrated Voice from legacy Voice", () => {
  const interfaces = JSON.parse(text("interfaces/manifest.json"));
  const controlCenterManifest = JSON.parse(text("interfaces/control-center/manifest.json"));
  const controlCenter = interfaces.adapters.find((adapter) => adapter.name === "pritha-control-center");
  const legacyVoice = interfaces.adapters.find((adapter) => adapter.name === "pritha-voice-control");

  assert.equal(interfaces.primary_interface, "Codex project");
  assert.equal(controlCenter?.status, "active");
  assert.equal(controlCenterManifest.status, "active");
  assert.equal(legacyVoice?.status, "deprecated");
  assert.equal(legacyVoice?.replaced_by, "pritha-control-center");
  assert.equal(legacyVoice?.replacement_url, "http://127.0.0.1:3420/voice");
});

test("README.ru points to the canonical public README instead of duplicating stale claims", () => {
  const body = text("README.ru.md");
  assert.match(body, /\[канонический README\]\(README\.md\)/);
  assert.doesNotMatch(body, /^---$/m);
  assert.doesNotMatch(body, /# Artifact:/);
  assert.doesNotMatch(body, /agents-mother\.mjs/);
});

test("canonical public docs explain outcome delivery, Goals, cleanup and instance isolation", () => {
  const readme = text("README.md");
  const gettingStarted = text("docs/getting-started.md");
  const architecture = text("docs/architecture.md");
  const canonical = `${readme}\n${gettingStarted}\n${architecture}`;

  const deliveryCommands = [...readme.matchAll(/^node scripts\/pritha\.mjs (outcome \w+|delivery \w+|deliver)\b/gm)];
  assert.deepEqual(deliveryCommands.map(match => match[1]), [
    "outcome init", "outcome preflight", "outcome approve", "deliver", "delivery status", "delivery accept",
  ]);
  assert.match(canonical, /separately approved Outcome Spec/i);
  assert.match(gettingStarted, /`verified` means automated Trials passed/i);
  assert.match(gettingStarted, /delivery accept --accepted-by user` records `accepted`/i);
  assert.match(readme, /fast-forward.{0,90}local agent project/i);
  assert.match(canonical, /disposable.*worktree/is);
  assert.match(canonical, /typed blocker/i);
  assert.match(canonical, /1,000,000/);
  assert.match(canonical, /Goal/i);
  assert.match(canonical, /local Trial backend.*not.*sandbox/is);
  assert.match(canonical, /instance-local/i);
  assert.match(gettingStarted, /copied between Pritha\s+instances/i);
  assert.match(gettingStarted, /delivery cleanup <run-id> --apply --yes/);
});

test("local Markdown links in the public packaging files resolve", () => {
  const files = ["README.md", "README.ru.md", "START_HERE.md", "docs/getting-started.md", "docs/architecture.md"];
  const markdownLink = /(?<!!)\[[^\]]+\]\(([^)]+)\)/g;

  for (const file of files) {
    const body = text(file);
    for (const match of body.matchAll(markdownLink)) {
      const target = match[1].trim();
      if (/^(?:https?:|mailto:|#)/i.test(target)) continue;
      const pathOnly = target.split("#", 1)[0].split("?", 1)[0];
      const resolved = path.resolve(path.dirname(file), decodeURIComponent(pathOnly));
      assert.ok(existsSync(resolved), `${file} links to missing local target ${target}`);
    }
  }
});

test("both desktop guides follow the four installers in the latest published release", () => {
  const { version } = JSON.parse(text("interfaces/desktop/package.json"));
  assert.equal(JSON.parse(text("interfaces/control-center/package.json")).version, version, "source and desktop report the same Pritha release");
  const prefix = "https://github.com/NumericalArt/Pritha/releases/latest/download/";
  for (const file of ["README.md", "README.ru.md"]) {
    for (const asset of ["Pritha-mac-arm64.dmg", "Pritha-mac-x64.dmg", "Pritha-win-x64.exe", "Pritha-linux-x64.deb"]) {
      assert.ok(text(file).includes("(" + prefix + asset + ")"), file + " should link to " + asset);
    }
  }
});
