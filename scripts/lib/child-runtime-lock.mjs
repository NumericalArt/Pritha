import { resolvePrithaStatePathFrom } from "./paths.mjs";
import { acquireFileLock } from "./atomic-file.mjs";
import { privateStateFile } from "./private-state-path.mjs";

/** The canonical catalog ID is resolved before taking this instance-local lock. */
export function acquireChildRuntimeLock(stateRoot, agentId, root) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(agentId)) throw new Error("Invalid runtime identity.");
  const file = privateStateFile(stateRoot, resolvePrithaStatePathFrom({root,stateRoot}, "private", "agent-runtime", agentId + ".json"));
  try { return acquireFileLock(file); }
  catch (error) {
    if (error.message.startsWith("File is locked by another operation:")) return null;
    throw error;
  }
}
