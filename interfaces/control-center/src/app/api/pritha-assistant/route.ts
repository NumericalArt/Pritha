import { prithaAssistantRequest } from "../../../../../../scripts/lib/pritha-assistant.mjs";
import { readProviderCredential } from "../../../../../../scripts/lib/provider-credential.mjs";
import { assistantGuide } from "@/lib/assistant-guide";
import { resolvePrithaStatePath, resolvePrithaStateRoot } from "@/lib/pritha-paths";
import { findEnvSecret } from "@/lib/settings/env-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function handle(request: Request) {
  const stateRoot = resolvePrithaStateRoot();
  return prithaAssistantRequest(request, {
    stateRoot,
    privateRoot: resolvePrithaStatePath("private"),
    guide: assistantGuide,
    settingsKey: provider => provider === "openai" ? findEnvSecret("OPENAI_API_KEY").value : readProviderCredential(provider, { stateRoot }),
  });
}
export const GET = handle;
export const POST = handle;
