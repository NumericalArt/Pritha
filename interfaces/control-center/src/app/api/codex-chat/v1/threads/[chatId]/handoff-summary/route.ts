import {getCodexChatGateway} from '@/lib/codex-chat/gateway';
import {apiError,apiSuccess,integerQuery,readJsonBody} from '@/lib/codex-chat/http';

export const runtime='nodejs';
export const dynamic='force-dynamic';
type Route={params:Promise<{chatId:string}>};

export async function GET(request:Request,context:Route) {
  try {
    const {chatId}=await context.params, query=new URL(request.url).searchParams;
    const source=query.get('source');
    return apiSuccess(source===null ? getCodexChatGateway().handoffSummary(chatId,integerQuery(query.get('offset'),0,0,10000000))
      : getCodexChatGateway().handoffSource(chatId,source));
  } catch (error) {return apiError(error);}
}

export async function POST(request:Request,context:Route) {
  try {
    const {chatId}=await context.params;
    return apiSuccess(await getCodexChatGateway().updateHandoffSummary(chatId,await readJsonBody(request)));
  } catch (error) {return apiError(error);}
}
