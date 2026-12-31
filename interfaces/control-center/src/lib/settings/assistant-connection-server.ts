import { readProviderCredential } from "../../../../../scripts/lib/provider-credential.mjs";
import type { AssistantProvider } from "../../../../../scripts/lib/pritha-assistant.mjs";
import { resolvePrithaStatePath, resolvePrithaStateRoot } from "../pritha-paths";
import { findEnvSecret } from "./env-store";

export function assistantConnectionOptions() {
  const stateRoot = resolvePrithaStateRoot();
  return { stateRoot, privateRoot: resolvePrithaStatePath("private"), settingsKey: (provider: AssistantProvider) =>
    provider === "openai" ? findEnvSecret("OPENAI_API_KEY").value : readProviderCredential(provider, { stateRoot }) };
}
