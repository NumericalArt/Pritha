import type { HelpProvider, HelpRoute } from "./help-page-route.mjs";
import type { RuntimeSettingsStore } from "./runtime-settings-store.mjs";
import type { HelpEvidence } from "./task-assignments.mjs";
export type AssistantProvider = HelpProvider;
export type AssistantConnection = { id: string; provider: AssistantProvider; model: string; source: "entered" | "settings" | "assignment"; transport?: HelpRoute["transport"] };
type ConnectionOptions = {
  stateRoot: string;
  privateRoot?: string;
  settingsKey: (provider: AssistantProvider) => string;
};
export function helpPageCatalog(provider: unknown, transport: unknown, options: ConnectionOptions): Promise<HelpEvidence>;
export function prithaAssistantRequest(request: Request, options: ConnectionOptions & {
  store?: RuntimeSettingsStore;
  guide: (screen: unknown, currentPageOnly: boolean) => string;
}): Promise<Response>;
