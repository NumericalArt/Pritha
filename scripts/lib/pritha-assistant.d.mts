export type AssistantProvider = "openai" | "claude" | "openrouter" | "neuraldeep";
export type AssistantConnection = { id: string; provider: AssistantProvider; model: string; source: "entered" | "settings" };
export function prithaAssistantRequest(request: Request, options: {
  stateRoot: string;
  privateRoot?: string;
  settingsKey: (provider: AssistantProvider) => string;
  guide: (screen: unknown) => string;
}): Promise<Response>;
