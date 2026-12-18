import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ExecutionCoordinator } from "../scripts/lib/execution-coordinator.mjs";
import { canonicalJson, sha256Hex } from "../scripts/agent-communication/contracts.mjs";
import {
  PAYLOAD_KINDS, applyPayloadPrune, contentAddress, payloadAddress, payloadDirectory, planPayloadPrune, readPayload, writePayload,
} from "../scripts/agent-communication/artifacts.mjs";

const DAY = 86400000;
const NOW = Date.now();
const at = offsetMs => new Date(NOW + offsetMs).toISOString();
const part = (data, extra = {}) => ({ media_type: "application/json", data_category: "user-supplied-text", data, ...extra });
const rejected = reason => ({ code: "peer_artifact_rejected", reason });
const storeError = code => ({ name: "PayloadStoreError", code });
const LIMIT_INPUT = PAYLOAD_KINDS.input.maxBytes;

function store(t) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "pritha-payloads-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const root = path.join(parent, "root"), stateRoot = path.join(parent, "state");
  for (const directory of [root, stateRoot]) fs.mkdirSync(directory, { recursive: true });
  const coordinator = new ExecutionCoordinator({ stateRoot });
  t.after(() => coordinator.close());
  const options = { root, stateRoot, coordinator };
  /** A peer-task intent owning `inputs` (and optionally a result) in `state`. */
  const task = (name, { inputs = [], result, state = "admitted" } = {}) => {
    const reserved = coordinator.reserveIntent(`peer:test:${name}`, `hash-${name}`, {
      kind: "peer-task", caller_agent_id: "caller", envelope: { input_refs: inputs.map(sha256 => ({ sha256 })) },
    });
    if (state === "reserved" && result === undefined) return reserved.intent;
    return coordinator.updateIntent(`peer:test:${name}`, { state, ...(result ? { result_sha256: result } : {}) }, reserved.intent.revision);
  };
  return { parent, root, stateRoot, coordinator, options, task };
}

test("payloads are stored privately under their canonical content address", t => {
  const { stateRoot, options } = store(t);
  const data = { text: "Zebra then apple.", options: { max: 3, style: "short" } };
  const written = writePayload("input", part(data), options);
  assert.deepEqual(written, { sha256: payloadAddress(data), bytes: Buffer.byteLength(canonicalJson(data)), created: true });

  const directory = payloadDirectory("input", options);
  assert.equal(directory, path.join(stateRoot, "private", "communication", "payloads", "inputs"));
  const file = path.join(directory, `${written.sha256}.json`);
  assert.equal(fs.readFileSync(file, "utf8"), canonicalJson(data));
  assert.equal(sha256Hex(fs.readFileSync(file, "utf8")), written.sha256);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(directory).mode & 0o777, 0o700);
  assert.deepEqual(fs.readdirSync(directory), [`${written.sha256}.json`], "no lock or temporary file is left behind");

  // Same content in another key order: same address, nothing rewritten.
  const again = writePayload("input", part({ options: { style: "short", max: 3 }, text: "Zebra then apple." }), options);
  assert.deepEqual(again, { ...written, created: false });
  assert.deepEqual(readPayload("input", written.sha256, options), { sha256: written.sha256, media_type: "application/json", bytes: written.bytes, data });

  // Kinds are separate namespaces with their own limits and retention.
  assert.throws(() => readPayload("result", written.sha256, options), storeError("payload_missing"));
  assert.equal(PAYLOAD_KINDS.input.retentionMs, 7 * DAY);
  assert.equal(PAYLOAD_KINDS.result.retentionMs, 14 * DAY);
  assert.throws(() => writePayload("prompt", part(data), options), storeError("kind_invalid"));
});

test("scenario 16: the artifact boundary admits inline JSON and content addresses only", t => {
  const { parent, stateRoot, options } = store(t);
  // References are content addresses; nothing that names a location is resolved.
  for (const [reference, reason] of [
    ["https://example.invalid/payload.json", "reference_is_uri"],
    ["file:///etc/passwd", "reference_is_uri"],
    ["data:application/json,{}", "reference_is_uri"],
    ["C:\\payloads\\a.json", "reference_is_uri"],
    ["/etc/passwd", "reference_is_path"],
    ["../../agents/secret.json", "reference_is_path"],
    ["inputs/abc.json", "reference_is_path"],
    ["~/.ssh/id_ed25519", "reference_is_path"],
    ["A".repeat(64), "reference_invalid"],
    ["abc", "reference_invalid"],
  ]) {
    assert.throws(() => contentAddress(reference), rejected(reason), reference);
    assert.throws(() => readPayload("input", reference, options), rejected(reason), reference);
  }
  assert.throws(() => contentAddress(42), rejected("reference_invalid"));

  // Only an inline JSON object is stored; file, URL and byte parts are not.
  const data = { text: "hello" };
  assert.throws(() => writePayload("input", part(data, { uri: "file:///etc/passwd" }), options), rejected("part_not_inline"));
  assert.throws(() => writePayload("input", part(data, { file: { bytes: "aGk=" } }), options), rejected("part_not_inline"));
  assert.throws(() => writePayload("input", { ...part(data), media_type: "text/plain" }, options), rejected("media_type"));
  assert.throws(() => writePayload("input", part(["text"]), options), rejected("data_not_object"));
  assert.throws(() => writePayload("input", part(null), options), rejected("data_not_object"));
  assert.throws(() => writePayload("input", "file:///etc/passwd", options), rejected("part_invalid"));
  assert.throws(() => writePayload("input", part({ when: new Date(0) }), options), rejected("data_not_json"));
  assert.throws(() => writePayload("input", part({ ratio: Number.NaN }), options), rejected("data_not_json"));

  // Size: the kind's limit, and a lower per-capability limit when given.
  const big = { text: "x".repeat(LIMIT_INPUT) };
  assert.throws(() => writePayload("input", part(big), options), rejected("too_large"));
  assert.equal(writePayload("result", part(big), options).created, true, "results have the larger output limit");
  assert.throws(() => writePayload("input", part({ text: "x".repeat(100) }), { ...options, maxBytes: 64 }), rejected("too_large"));

  // A location inside a payload is plain data: it is stored and returned, never followed.
  const pointer = writePayload("input", part({ text: "file:///etc/passwd ../../state" }), options);
  assert.deepEqual(readPayload("input", pointer.sha256, options).data, { text: "file:///etc/passwd ../../state" });

  // Symlinks and hard links in the store are refused, for files and directories.
  const directory = payloadDirectory("input", options);
  const outside = path.join(parent, "outside.json");
  fs.writeFileSync(outside, canonicalJson({ secret: true }));
  const outsideAddress = sha256Hex(fs.readFileSync(outside, "utf8"));
  fs.symlinkSync(outside, path.join(directory, `${outsideAddress}.json`));
  assert.throws(() => readPayload("input", outsideAddress, options), storeError("payload_unsafe"));
  assert.throws(() => writePayload("input", part({ secret: true }), options), storeError("payload_unsafe"));
  fs.unlinkSync(path.join(directory, `${outsideAddress}.json`));
  fs.linkSync(outside, path.join(directory, `${outsideAddress}.json`));
  assert.throws(() => readPayload("input", outsideAddress, options), storeError("payload_unsafe"));

  const results = payloadDirectory("result", options);
  fs.rmSync(results, { recursive: true });
  fs.mkdirSync(path.join(parent, "elsewhere"));
  fs.symlinkSync(path.join(parent, "elsewhere"), results);
  assert.throws(() => writePayload("result", part(data), options), storeError("payload_unsafe"));
  assert.deepEqual(fs.readdirSync(path.join(parent, "elsewhere")), [], "nothing was written through the link");
  assert.ok(fs.existsSync(path.join(stateRoot, "private", "communication", "payloads", "inputs")));
});
test("a read proves the stored bytes; a mismatch is an error and is never repaired silently", t => {
  const { options } = store(t);
  const data = { text: "original" };
  const { sha256 } = writePayload("input", part(data), options);
  const file = path.join(payloadDirectory("input", options), `${sha256}.json`);

  fs.writeFileSync(file, canonicalJson({ text: "tampered" }));
  assert.throws(() => readPayload("input", sha256, options), storeError("payload_hash_mismatch"));
  assert.throws(() => writePayload("input", part(data), options), storeError("payload_hash_mismatch"));
  assert.equal(fs.readFileSync(file, "utf8"), canonicalJson({ text: "tampered" }), "the evidence is kept as found");

  // Bytes that hash to their name but are not the canonical form.
  const loose = '{ "b": 1, "a": 2 }';
  const looseAddress = sha256Hex(loose);
  fs.writeFileSync(path.join(payloadDirectory("input", options), `${looseAddress}.json`), loose, { mode: 0o600 });
  assert.throws(() => readPayload("input", looseAddress, options), storeError("payload_not_canonical"));

  // Bytes that hash to their name but are not JSON.
  const broken = "{not json";
  fs.writeFileSync(path.join(payloadDirectory("input", options), `${sha256Hex(broken)}.json`), broken, { mode: 0o600 });
  assert.throws(() => readPayload("input", sha256Hex(broken), options), storeError("payload_hash_mismatch"));

  // A file above the kind's limit is refused before it is parsed.
  const huge = canonicalJson({ text: "y".repeat(LIMIT_INPUT + 10) });
  fs.writeFileSync(path.join(payloadDirectory("input", options), `${sha256Hex(huge)}.json`), huge, { mode: 0o600 });
  assert.throws(() => readPayload("input", sha256Hex(huge), options), storeError("payload_too_large"));
  assert.throws(() => readPayload("input", "0".repeat(64), options), storeError("payload_missing"));
});

test("prune keeps every payload of a non-terminal or unknown task and deletes only expired terminal ones", t => {
  const { options, task } = store(t);
  const address = data => writePayload("input", part(data), options).sha256;
  const result = data => writePayload("result", part(data), options).sha256;
  const active = address({ text: "active" });
  const shared = address({ text: "shared" });
  const done = address({ text: "done" });
  const lost = address({ text: "lost" });
  const doneResult = result({ bullets: ["done"] });
  const lostResult = result({ bullets: ["lost"] });
  task("reserved", { inputs: [address({ text: "reserved" })], state: "reserved" });
  task("active", { inputs: [active, shared], state: "dispatching" });
  task("done", { inputs: [done, shared], result: doneResult, state: "completed" });
  task("lost", { inputs: [lost], result: lostResult, state: "outcome_unknown" });
  task("refused", { inputs: [address({ text: "refused" })], state: "rejected" });
  const unknownFile = path.join(payloadDirectory("input", options), "notes.txt");
  fs.writeFileSync(unknownFile, "operator notes");

  const fresh = planPayloadPrune({ ...options, now: at(DAY) });
  assert.deepEqual(fresh.delete, []);
  assert.deepEqual(fresh.keep, { task_not_terminal: 3, within_retention: 3, outcome_unknown: 2 });
  assert.deepEqual(fresh.skipped, [{ kind: "input", reason: "unknown_file" }]);
  assert.equal(JSON.stringify(fresh).includes("active"), false, "a plan carries addresses and sizes, never content");

  // After the input retention: terminal inputs go, results stay, shared and unknown stay.
  const week = planPayloadPrune({ ...options, now: at(8 * DAY) });
  const named = plan => plan.delete.map(entry => `${entry.kind}:${entry.sha256}`).sort();
  const refused = payloadAddress({ text: "refused" });
  assert.deepEqual(named(week), [`input:${done}`, `input:${refused}`].sort());
  assert.deepEqual(week.keep, { task_not_terminal: 3, outcome_unknown: 2, within_retention: 1 });

  assert.throws(() => applyPayloadPrune(week, { ...options, now: at(8 * DAY) }), storeError("confirmation_required"));
  assert.throws(() => applyPayloadPrune({ ...week, delete: [...week.delete, { kind: "input", sha256: active, bytes: 1 }] }, { ...options, yes: true }), storeError("plan_invalid"));

  // A task that starts using a planned payload before apply keeps it.
  task("late", { inputs: [refused], state: "admitted" });
  const applied = applyPayloadPrune(week, { ...options, now: at(8 * DAY), yes: true });
  assert.deepEqual(applied.deleted.map(entry => entry.sha256), [done]);
  assert.deepEqual(applied.kept, [{ kind: "input", sha256: refused, reason: "task_not_terminal" }]);
  assert.throws(() => readPayload("input", done, options), storeError("payload_missing"));
  assert.equal(readPayload("input", refused, options).data.text, "refused");
  assert.ok(fs.existsSync(unknownFile), "a file the store does not own is never deleted");

  // Applying the same plan again deletes nothing more.
  assert.deepEqual(applyPayloadPrune(week, { ...options, now: at(8 * DAY), yes: true }).deleted, []);

  // Long after every retention, unknown and active tasks still keep theirs.
  const year = planPayloadPrune({ ...options, now: at(365 * DAY) });
  assert.deepEqual(named(year), [`result:${doneResult}`]);
  applyPayloadPrune(year, { ...options, now: at(365 * DAY), yes: true });
  for (const kept of [active, shared, lost]) assert.ok(readPayload("input", kept, options));
  assert.ok(readPayload("result", lostResult, options));
  assert.ok(fs.existsSync(unknownFile));
});

test("an orphan payload expires by age, and an unbounded task listing refuses to plan", t => {
  const { parent, options } = store(t);
  const orphan = writePayload("input", part({ text: "orphan" }), options).sha256;
  assert.deepEqual(planPayloadPrune({ ...options, now: at(DAY) }).keep, { orphan_within_retention: 1 });
  const later = planPayloadPrune({ ...options, now: at(8 * DAY) });
  assert.deepEqual(later.delete, [{ kind: "input", sha256: orphan, bytes: Buffer.byteLength(canonicalJson({ text: "orphan" })), owned: false }]);
  assert.equal(applyPayloadPrune(later, { ...options, now: at(8 * DAY), yes: true }).deleted.length, 1);

  // An empty instance plans nothing and needs no store directory.
  assert.deepEqual(planPayloadPrune({ ...options, now: at(0) }).delete, []);

  // A listing at the bound could hide an owner, so the plan is refused.
  const full = { listIntents: () => Array.from({ length: 1000 }, () => ({ kind: "peer-task", state: "completed" })) };
  assert.throws(() => planPayloadPrune({ ...options, coordinator: full }), storeError("too_many_tasks"));
  assert.throws(() => planPayloadPrune({ ...options, coordinator: undefined }), storeError("coordinator_required"));

  // A link in the store is reported and left alone.
  const target = path.join(parent, "target.json");
  fs.writeFileSync(target, "{}");
  const link = path.join(payloadDirectory("input", options), `${"b".repeat(64)}.json`);
  fs.symlinkSync(target, link);
  const linked = planPayloadPrune({ ...options, now: at(30 * DAY) });
  assert.deepEqual(linked.skipped, [{ kind: "input", sha256: "b".repeat(64), reason: "not_regular_file" }]);
  assert.deepEqual(linked.delete, []);
  assert.ok(fs.lstatSync(link).isSymbolicLink());
});
