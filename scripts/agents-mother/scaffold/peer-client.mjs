import { peerClientSourceFiles } from "../../lib/peer-client-sources.mjs";
import { delegatesToPeers, normalizeCommunicationBrief } from "../communication.mjs";
import { PEER_DELEGATION_PROTOCOL } from "../host-trial-guidance.mjs";

export const CHILD_COMMUNICATION_PATH = "runtime/communication.json";
export const CHILD_COMMUNICATION_SCHEMA = "pritha-child-communication-v1";

/** The declaration of an agent that delegates, checked again by the brief's
 * rules so that no file is written from a value those rules refuse. Null for
 * every other agent. */
function declaredDelegation(data) {
  if (!delegatesToPeers(data?.communication)) return null;
  const { mode, consumes, provides, fallback, data_scope } = data.communication;
  return normalizeCommunicationBrief({ mode, consumes, provides, fallback, data_scope });
}

/**
 * What a delegating agent's project records about delegation: the capability
 * references it may ask for and how it answers without them. Null for every
 * other agent. It holds no agent ID, address or token: the host resolves a
 * reference through the user's grant, and the connection comes from Start.
 */
export function childCommunicationConfiguration(data = {}) {
  const declared = declaredDelegation(data);
  return declared && { schema: CHILD_COMMUNICATION_SCHEMA, consumes: declared.consumes, fallback: declared.fallback, data_scope: declared.data_scope };
}

/**
 * Adds the peer client to an agent that delegates and is built by the managed
 * API process adapter. Every other agent gets its files back unchanged.
 * Nothing here grants access: the user grants it and the host issues the token.
 */
export function withPeerClient(files, data, capability) {
  const declared = capability?.supported && capability.adapter === "api-process-v1" ? declaredDelegation(data) : null;
  if (!declared) return files;
  const recorded = childCommunicationConfiguration(data), { provides } = declared;
  const result = files.map(file => ({ ...file }));
  const added = [...peerClientSourceFiles(), { path: CHILD_COMMUNICATION_PATH, content: `${JSON.stringify(recorded, null, 2)}\n` }];
  for (const file of added) {
    if (result.some(existing => existing.path === file.path)) throw new Error(`Scaffold already has ${file.path}`);
    result.push(file);
  }
  const manifest = result.find(file => file.path === "operations/manifest.json");
  manifest.content = `${JSON.stringify({ ...JSON.parse(manifest.content), peer_connection: { mode: "pritha" } }, null, 2)}\n`;
  const capabilities = recorded.consumes.map(reference => `\`${reference}\``).join(", ");
  result.find(file => file.path === "AGENTS.md").content += `\n## Pritha peer delegation\n\n${PEER_DELEGATION_PROTOCOL} Capabilities this agent may ask for: ${capabilities}.`
    + (provides ? ` The capability this agent provides to others (\`${provides}\`) is requested without a task context, so it must work without delegating.` : "") + "\n";
  return result;
}
