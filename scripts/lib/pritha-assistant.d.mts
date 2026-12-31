import type { TextFunction, TextProvider, TextRoute } from "./assistant-text-routes.mjs";
import type { RuntimeSettingsStore } from "./runtime-settings-store.mjs";
import type { TextCatalogEvidence } from "./task-assignments.mjs";
export type AssistantProvider = TextProvider;
export type AssistantConnection = { id: string; provider: AssistantProvider; model: string; source: "entered" | "settings" | "assignment"; transport?: TextRoute["transport"] };
type ConnectionOptions = {
  stateRoot: string;
  privateRoot?: string;
  settingsKey: (provider: AssistantProvider) => string;
};
export function assistantTextCatalog(functionId: TextFunction, provider: unknown, transport: unknown, options: ConnectionOptions): Promise<TextCatalogEvidence>;
export function prithaAssistantRequest(request: Request, options: ConnectionOptions & {
  store?: RuntimeSettingsStore;
  guide: (screen: unknown, currentPageOnly: boolean) => string;
}): Promise<Response>;
