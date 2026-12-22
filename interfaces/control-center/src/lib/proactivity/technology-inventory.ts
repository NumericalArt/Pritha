import { existsSync, lstatSync, readdirSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { readAgentCatalog } from "../../../../../scripts/agents-mother/identity.mjs";
import { readChildModelConfiguration, readChildModelUseEvidence } from "../../../../../scripts/lib/child-model-broker.mjs";
import { acceptedCardModel } from "../control-center/accepted-child-model.ts";
import { readBoundedRegularFile } from "../../../../../scripts/lib/safe-file-read.mjs";

export type TechnologyScope = { root: string; stateRoot: string; agentParent: string };
export type Consumer = {
  id: string;
  name: string;
  binding: { provider: string; model: string; use: "observed" | "unobserved" | "unavailable" } | null;
};
export type Inventory = { consumers: Consumer[]; incomplete: boolean };

export function provenanceKnowledge(root: string): "unseen" | "documented" | "unknown" {
  let reviewed = 0;
  try {
    for (const section of ["04_standards", "05_decisions"]) {
      const directory = path.join(root, section);
      if (!lstatSync(directory).isDirectory()) return "unknown";
      const entries = readdirSync(directory, { withFileTypes: true }).filter(entry => entry.name.endsWith(".md"));
      if (entries.length > 500) return "unknown";
      for (const entry of entries) {
        const { text } = readBoundedRegularFile(path.join(directory, entry.name), { allowedRoots: [directory], maxBytes: 256 * 1024 });
        const metadata = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(text)?.[1];
        if (!metadata || !/^status:\s*(?:active|accepted)\s*$/m.test(metadata)) continue;
        reviewed++;
        if (/\bPROV-O\b|w3\.org\/(?:TR\/prov-o|ns\/prov#)|prov:(?:invalidatedAtTime|wasRevisionOf)\b/i.test(text)) return "documented";
      }
    }
    return reviewed ? "unseen" : "unknown";
  } catch { return "unknown"; }
}

export function readTechnologyInventory(scope: TechnologyScope): Inventory {
  const catalog = readAgentCatalog({ ...scope, fresh: true });
  const consumers = catalog.agents.map((record): Consumer => {
    const consumer = { id: record.id, name: record.name, binding: null };
    try {
      const accepted = acceptedCardModel(scope.root, record, scope);
      if (!accepted?.projectPath) return consumer;
      if (!lstatSync(path.join(accepted.projectPath, "runtime")).isDirectory()) return consumer;
      const config = readChildModelConfiguration(accepted.projectPath);
      if (!isDeepStrictEqual(config, accepted.configuration)) return consumer;
      const use = config.connection === "pritha" ? readChildModelUseEvidence({
        ...scope, agentId: record.id, projectPath: accepted.projectPath, configuration: config, contractHash: accepted.contractHash,
      }) : "unobserved";
      return { ...consumer, binding: { provider: config.connectorId, model: config.modelId, use } };
    } catch { return consumer; }
  });
  const incomplete = !existsSync(catalog.registryPath) || catalog.diagnostics.some(item =>
    item.code === "artifact-limit-exceeded" || item.code === "agent-parent-unavailable");
  return { consumers, incomplete };
}
