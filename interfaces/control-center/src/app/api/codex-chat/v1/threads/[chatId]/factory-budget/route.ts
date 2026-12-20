import { apiError, apiSuccess, readJsonBody, requireIdempotencyKey } from "@/lib/codex-chat/http";
import { CodexChatGatewayError, getCodexChatGateway } from "@/lib/codex-chat/gateway";
import type { FactoryTokenLimit } from "../../../../../../../../../../scripts/agents-mother/factory-budget.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ chatId: string }> }) {
  try {
    const key = requireIdempotencyKey(request);
    const change = await readJsonBody<FactoryTokenLimit>(request);
    if (key !== change?.requestId) throw new CodexChatGatewayError("idempotency_conflict", "The request identifier must match its idempotency key.", 409);
    const { chatId } = await params;
    return apiSuccess(await getCodexChatGateway().setFactoryTokenLimit(chatId, change));
  } catch (error) { return apiError(error); }
}
