import path from "node:path";
import { existsSync } from "node:fs";
import { resolvePrithaStateRoot, resolvePrithaRoot } from "@/lib/pritha-paths";
import { effectiveCodexHome, storageIdentity } from "./storage-identity";
import { ExecutionCoordinator } from "../../../../../scripts/lib/execution-coordinator.mjs";

const connections = new Map<string, ExecutionCoordinator>();

function executionStore() {
  const root = resolvePrithaRoot();
  const stateRoot = resolvePrithaStateRoot(root);
  const directory = path.join(stateRoot === root ? path.join(root, ".private") : stateRoot, "codex-chat", "execution");
  return {stateRoot, directory};
}

export function nativeExecutionCoordinator() {
  const {stateRoot, directory} = executionStore();
  let coordinator = connections.get(directory);
  if (!coordinator) {
    coordinator = new ExecutionCoordinator({ stateRoot, directory });
    connections.set(directory, coordinator);
    coordinator.watchVoiceCliExits();
  }
  return coordinator;
}

export function resumeSavedVoiceCliExits() {
  try {
    if (existsSync(path.join(executionStore().directory, "execution.sqlite"))) nativeExecutionCoordinator();
  } catch (error) {
    // Keep diagnostics available when this instance's execution store cannot open.
    console.error("Could not resume Voice CLI exit observation.", (error as NodeJS.ErrnoException).code ?? "execution_store_unavailable");
  }
}

/** Binary/provider aliases sharing CODEX_HOME are one native storage domain. */
export function nativeThreadLeaseKey(storageOrProvider: string, threadId: string) {
  const identity = storageOrProvider.startsWith("storage-v2:") ? storageOrProvider : storageIdentity(effectiveCodexHome());
  return `native:${identity}:${threadId}`;
}

type ClaimOptions = NonNullable<Parameters<ExecutionCoordinator["claim"]>[2]> & {
  coordinator?: ExecutionCoordinator;
  resources?: string[];
};
export function tryAcquireNativeThreadTurn(key: string, owner: string, options: ClaimOptions = {}) {
  const { coordinator = nativeExecutionCoordinator(), resources = [], ...policy } = options;
  const lease = coordinator.claim([key, ...resources], owner, { kind: "native", ...policy });
  if (!lease) return null;
  return Object.assign(() => lease.release(), { assertOwned: lease.assertOwned, owner: lease.owner, generation: lease.generation });
}
