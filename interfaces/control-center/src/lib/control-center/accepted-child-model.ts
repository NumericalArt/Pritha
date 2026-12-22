import { createHash } from "node:crypto";
import { readCatalogArtifact, type CatalogAgent, type CatalogOptions } from "../../../../../scripts/agents-mother/identity.mjs";
import { childProviderConfiguration } from "../../../../../scripts/lib/managed-child-configuration.mjs";

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function bodyFieldValue(text: string, field: string) {
  const match = text.match(new RegExp(`^-\\s*${escapeRegExp(field)}:\\s*(.+)$`, "im"));
  return match?.[1]?.trim().replace(/`/g, "");
}

export function acceptedCardModel(root: string, record: CatalogAgent | null, options: CatalogOptions = {}) {
  const artifact = record?.artifacts.find(item => item.path === record.contractSource
    && item.type === "agent-contract" && item.fm.status === "accepted");
  if (!record || !artifact || record.identityStatus === "conflict") return null;
  const text = readCatalogArtifact(record, artifact.path, { ...options, root });
  const configuration = childProviderConfiguration({
    childModelProvider: bodyFieldValue(text, "Child model provider") || "none",
    childModelId: bodyFieldValue(text, "Child model ID"),
    childModelConnection: bodyFieldValue(text, "Child model connection"),
    childMaxOutputTokens: bodyFieldValue(text, "Child maximum output tokens"),
  });
  return configuration ? { configuration, projectPath: record.projectPath, contractHash: createHash("sha256").update(text).digest("hex") } : null;
}
