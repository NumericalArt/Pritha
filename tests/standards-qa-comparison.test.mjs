import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const qwen = "03_reviews/2026-12-17-public-standards-qa-results.json";
const astra = "03_reviews/2026-12-17-public-standards-qa-astra-codex-results.json";

function compare(...args) {
  return spawnSync("python3", ["-B", "scripts/experiments/standards-qa/compare-results.py", ...args], {
    encoding: "utf8", timeout: 10_000,
  });
}

test("equal totals retain the gained and lost question IDs", () => {
  const result = compare(qwen, qwen, "--candidate-arm", "B");
  assert.equal(result.status, 0, result.stderr);
  const scores = JSON.parse(result.stdout);
  assert.equal(scores.baseline.strict_passes, 8);
  assert.equal(scores.candidate.strict_passes, 8);
  assert.deepEqual(scores.gained, ["Q06"]);
  assert.deepEqual(scores.lost, ["Q07"]);
  const lost = scores.cases.find(row => row.id === "Q07");
  assert.equal(lost.candidate.status, "insufficient");
  assert.equal(lost.candidate.text_correct, false);
});

test("baseline A compares supported answers and readable abstentions across transports", () => {
  const result = compare(qwen, astra);
  assert.equal(result.status, 0, result.stderr);
  const scores = JSON.parse(result.stdout);
  assert.equal(scores.cases.length, 14);
  assert.equal(scores.candidate.arm, "A");
  assert.equal(scores.candidate.supported_answers, 8);
  assert.equal(scores.candidate.readable_abstentions, 6);
  assert.deepEqual(scores.gained, ["Q03", "Q04", "Q06", "Q08", "Q11", "Q12"]);
  assert.deepEqual(scores.lost, []);
});

test("reports pair by ID and reject incomplete or incompatible evidence", t => {
  const dir = mkdtempSync(path.join(tmpdir(), "qa-comparison-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const file = path.join(dir, "results.json");
  const original = readFileSync(astra, "utf8");
  const compareEdited = change => {
    const data = JSON.parse(original);
    change(data);
    writeFileSync(file, JSON.stringify(data));
    return compare(astra, file);
  };
  const shuffled = compareEdited(data => data.questions.reverse());
  assert.equal(shuffled.status, 0, shuffled.stderr);
  assert.deepEqual(JSON.parse(shuffled.stdout).lost, []);
  for (const change of [
    data => data.questions.pop(),
    data => { data.questions[1].id = data.questions[0].id; },
    data => { data.questions[0].user_message_sha256 = "0".repeat(64); },
    data => { data.questions[0].rubric = "Another grading rule"; },
    data => data.conventions.push("A different abstention convention"),
    data => { data.questions[0].versions.A.joint_pass = false; },
  ]) {
    const result = compareEdited(change);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Cannot compare saved results/);
    assert.equal(result.stdout, "");
  }
});
