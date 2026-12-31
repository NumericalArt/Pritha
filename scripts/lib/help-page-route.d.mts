export const HELP_PAGE_TRANSPORTS: Readonly<{
  openai: readonly ["chat-completions", "responses"]; claude: readonly ["anthropic-messages"];
  openrouter: readonly ["chat-completions"]; neuraldeep: readonly ["chat-completions"];
}>;
export type HelpProvider = keyof typeof HELP_PAGE_TRANSPORTS;
export type HelpTransport = typeof HELP_PAGE_TRANSPORTS[HelpProvider][number];
export const HELP_TRANSPORT_LABELS: Readonly<Record<HelpTransport, string>>;
export type HelpRoute = {connectorId: HelpProvider; transport: HelpTransport; modelId: string};
export function isHelpPageTransport(provider: unknown, transport: unknown): boolean;
export function helpPageAssignment(route: unknown): HelpRoute | null;
