import { ProviderConfigurationError } from "./provider-profile.mjs";

// Each transport is backed by the text-only adapter used by the assistant.
export const HELP_PAGE_TRANSPORTS = Object.freeze({
  openai: Object.freeze(["chat-completions", "responses"]),
  claude: Object.freeze(["anthropic-messages"]),
  openrouter: Object.freeze(["chat-completions"]),
  neuraldeep: Object.freeze(["chat-completions"]),
});
export const HELP_TRANSPORT_LABELS = Object.freeze({
  "chat-completions": "Chat Completions API", responses: "Responses API", "anthropic-messages": "Anthropic Messages API",
});

export function isHelpPageTransport(provider, transport) {
  return typeof provider === "string" && Object.hasOwn(HELP_PAGE_TRANSPORTS, provider) && HELP_PAGE_TRANSPORTS[provider].includes(transport);
}

export function helpPageAssignment(route) {
  if (route === null) return null;
  if (!route || typeof route !== "object" || Object.keys(route).some(key => !["connectorId", "transport", "modelId"].includes(key))
      || !isHelpPageTransport(route.connectorId, route.transport)
      || typeof route.modelId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,191}$/.test(route.modelId))
    throw new ProviderConfigurationError("help_assignment_invalid", "Choose a text provider, its Help transport and a model.");
  return { connectorId: route.connectorId, transport: route.transport, modelId: route.modelId };
}
