import { getCodexChatGateway } from "@/lib/codex-chat/gateway";
import { apiError, apiSuccess } from "@/lib/codex-chat/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request:Request, context:{params:Promise<{chatId:string}>}) {
  try {
    const {chatId} = await context.params;
    const params=new URL(request.url).searchParams;
    return apiSuccess(await getCodexChatGateway().previewWorkspaceHandoff(chatId,params.get('connectorId') ?? undefined,params.get('transport') ?? undefined));
  } catch (error) {
    return apiError(error);
  }
}
