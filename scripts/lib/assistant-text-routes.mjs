import { ProviderConfigurationError } from "./provider-profile.mjs";

export const TEXT_FUNCTIONS = Object.freeze({
  "help.page": { field: "helpPage", label: "Page Help", errorPrefix: "help" },
  "text.direct": { field: "textDirect", label: "Connect & Chat", errorPrefix: "direct" },
});

export function isTextFunction(id) {
  return typeof id === "string" && Object.hasOwn(TEXT_FUNCTIONS, id);
}

// Each transport is backed by the text-only adapter used by the assistant.
export const TEXT_TRANSPORTS = Object.freeze({
  openai: Object.freeze(["chat-completions", "responses"]),
  claude: Object.freeze(["anthropic-messages"]),
  openrouter: Object.freeze(["chat-completions"]),
  neuraldeep: Object.freeze(["chat-completions"]),
});
export const TEXT_TRANSPORT_LABELS = Object.freeze({
  "chat-completions": "Chat Completions API", responses: "Responses API", "anthropic-messages": "Anthropic Messages API",
});

export function isTextTransport(provider, transport) {
  return typeof provider === "string" && Object.hasOwn(TEXT_TRANSPORTS, provider) && TEXT_TRANSPORTS[provider].includes(transport);
}

export function assistantTextRoute(functionId, route) {
  if (route === null) return null;
  if (!route || typeof route !== "object" || Object.keys(route).some(key => !["connectorId", "transport", "modelId"].includes(key))
      || !isTextTransport(route.connectorId, route.transport)
      || typeof route.modelId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,191}$/.test(route.modelId))
    throw new ProviderConfigurationError(TEXT_FUNCTIONS[functionId].errorPrefix + "_assignment_invalid", "Choose a text provider, its transport and a model.");
  return { connectorId: route.connectorId, transport: route.transport, modelId: route.modelId };
}
