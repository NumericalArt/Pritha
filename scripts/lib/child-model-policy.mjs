import fs from "node:fs";
import path from "node:path";
import { atomicWriteFile, withFileLock } from "./atomic-file.mjs";
import { privateStateFile } from "./private-state-path.mjs";
import { readBoundedRegularFile } from "./safe-file-read.mjs";

import { resolvePrithaStatePathFrom } from "./paths.mjs";

const defaults = Object.freeze({ maxConcurrent: 1, stream: false, idleMs: 30000, totalMs: 175000, reasoningEffort: null, output: "complete" });
const integer = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
const invalid = () => Object.assign(new Error("Invalid child model policy."), { code: "pritha_connection_configuration" });

function location(root, stateRoot, agentId, create) {
  if (!/^agent-[a-f0-9]{24}$/.test(agentId)) throw invalid();
  return privateStateFile(stateRoot, resolvePrithaStatePathFrom({root, stateRoot}, "private", "child-model-policy", agentId + ".json"), { createDirectory: create });
}
function validate(value) {
  if (!value || Array.isArray(value) || typeof value !== "object" || Object.keys(value).some(k => !Object.hasOwn(defaults, k))) throw invalid();
  const p = { ...defaults, ...value };
  if (!integer(p.maxConcurrent, 1, 8) || typeof p.stream !== "boolean" || !integer(p.idleMs, 1000, 175000)
    || !integer(p.totalMs, p.idleMs, 175000) || ![null, "low", "medium", "high"].includes(p.reasoningEffort)
    || !["complete", "text", "json"].includes(p.output)) throw invalid();
  return p;
}
export function readChildModelPolicy({root, stateRoot, agentId}) {
  const file = location(root, stateRoot, agentId, false);
  if (!file || !fs.existsSync(file)) return { ...defaults };
  return validate(JSON.parse(readBoundedRegularFile(file, { allowedRoots: [path.dirname(file)], maxBytes: 4096 }).text));
}
export function saveChildModelPolicy({root, stateRoot, agentId}, changes) {
  const file = location(root, stateRoot, agentId, true);
  return withFileLock(file, () => {
    const policy = validate({ ...readChildModelPolicy({root, stateRoot, agentId}), ...changes });
    atomicWriteFile(file, JSON.stringify(policy));
    return policy;
  });
}
