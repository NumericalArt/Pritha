import { getCodexChatGateway } from "@/lib/codex-chat/gateway";
import { apiError, apiSuccess } from "@/lib/codex-chat/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ chatId: string; clientMessageId: string }> }) {
  try {
    const { chatId, clientMessageId } = await params;
    return apiSuccess({ receipt: getCodexChatGateway().messageReceipt(chatId, clientMessageId) });
  } catch (error) {
    return apiError(error);
  }
}
