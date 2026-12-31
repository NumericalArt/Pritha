import { prithaAssistantRequest } from "../../../../../../scripts/lib/pritha-assistant.mjs";
import { assistantGuide } from "@/lib/assistant-guide";
import { assistantConnectionOptions } from "@/lib/settings/assistant-connection-server";
import { providerSettingsStore } from "@/lib/settings/provider-settings-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function handle(request: Request) {
  return prithaAssistantRequest(request, {
    ...assistantConnectionOptions(),
    store: providerSettingsStore(),
    guide: assistantGuide,
  });
}
export const GET = handle;
export const POST = handle;
