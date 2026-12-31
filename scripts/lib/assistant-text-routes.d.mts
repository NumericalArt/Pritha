export const TEXT_FUNCTIONS: Readonly<{
  "help.page": {field: "helpPage"; label: "Page Help"; errorPrefix: "help"};
  "text.direct": {field: "textDirect"; label: "Connect & Chat"; errorPrefix: "direct"};
}>;
export type TextFunction = keyof typeof TEXT_FUNCTIONS;
export function isTextFunction(id: unknown): id is TextFunction;
export const TEXT_TRANSPORTS: Readonly<{
  openai: readonly ["chat-completions", "responses"]; claude: readonly ["anthropic-messages"];
  openrouter: readonly ["chat-completions"]; neuraldeep: readonly ["chat-completions"];
}>;
export type TextProvider = keyof typeof TEXT_TRANSPORTS;
export type TextTransport = typeof TEXT_TRANSPORTS[TextProvider][number];
export const TEXT_TRANSPORT_LABELS: Readonly<Record<TextTransport, string>>;
export type TextRoute = {connectorId: TextProvider; transport: TextTransport; modelId: string};
export function isTextTransport(provider: unknown, transport: unknown): boolean;
export function assistantTextRoute(functionId: TextFunction, route: unknown): TextRoute | null;
