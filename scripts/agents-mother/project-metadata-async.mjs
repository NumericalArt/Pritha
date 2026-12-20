import path from "node:path";
import { fileURLToPath } from "node:url";
import { runAsyncProbe, sharedProbeCache } from "../lib/async-probe.mjs";
import { timeoutPolicy } from "../lib/timeout-policy.mjs";

const manifestReads = sharedProbeCache("project-manifest-reads-v1", { ttlMs: 0, maxEntries: 128 });

export function unavailableProjectMetadata(reason = "project-metadata-unavailable") {
  const file = () => ({ status: "unavailable", text: "", mtime: null, mode: null });
  return { schema: "pritha-project-metadata-v1", manifest: { manifest: null, present: false, issue: reason }, envExample: file(), envLocal: file() };
}

// Even an ordinary open(2) may wait indefinitely on OS privacy or remote-file
// services. Keep all child-project content reads outside the HTTP event loop.
async function requestProjectMetadata(projectPath, options, manifestOnly) {
  if (typeof projectPath !== "string" || !path.isAbsolute(projectPath) || projectPath.length > 4096) return unavailableProjectMetadata();
  const codeRoot = options.codeRoot || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const timeout = timeoutPolicy("runtimeRead", { value: options.timeoutMs });
  const read = () => readWorkerResult(projectPath, codeRoot, timeout, manifestOnly);
  if (!manifestOnly) return read();
  return manifestReads.get(JSON.stringify([codeRoot, projectPath, timeout]), read);
}

async function readWorkerResult(projectPath, codeRoot, timeout, manifestOnly) {
  const args = [path.join(codeRoot, "scripts/agents-mother/project-metadata-worker.mjs"), projectPath];
  if (manifestOnly) args.push("--manifest-only");
  const result = await runAsyncProbe(process.execPath, args, {
    cwd: codeRoot, policy: "runtimeRead", timeout,
  });
  if (result.error?.code === "EBUSY") return unavailableProjectMetadata("project-metadata-busy");
  if (result.error || result.status !== 0) return unavailableProjectMetadata(result.error?.code === "ETIMEDOUT" ? "project-metadata-timeout" : undefined);
  try {
    const data = JSON.parse(result.stdout);
    if (data.schema !== "pritha-project-metadata-v1" || !data.manifest || (!manifestOnly && (!data.envExample || !data.envLocal))) throw new Error("invalid");
    return data;
  } catch { return unavailableProjectMetadata(); }
}

export function readProjectMetadataAsync(projectPath, options = {}) {
  return requestProjectMetadata(projectPath, options, false);
}

export async function readProjectManifestAsync(projectPath, options = {}) {
  return (await requestProjectMetadata(projectPath, options, true)).manifest;
}
