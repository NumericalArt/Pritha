import {CodexChatGatewayError,getCodexChatGateway} from '@/lib/codex-chat/gateway';
import {apiError,apiSuccess,integerQuery,readJsonBody,requireIdempotencyKey} from '@/lib/codex-chat/http';
import type {TransitionInput} from '@/lib/codex-chat/types';

export const runtime='nodejs';
export const dynamic='force-dynamic';
type Params={params:Promise<{chatId:string;operation:string}>};
const invalid=()=>new CodexChatGatewayError('invalid_request','Send the reviewed switch ID and version.',400);

export async function GET(_request:Request,context:Params) {
  try {
    const {chatId,operation}=await context.params;
    return apiSuccess(getCodexChatGateway().switchStatus(chatId,operation));
  } catch(error){return apiError(error);}
}

export async function POST(request:Request,context:Params) {
  try {
    const {chatId,operation}=await context.params, gateway=getCodexChatGateway();
    if (operation==='preview') {
      const params=new URL(request.url).searchParams;
      return apiSuccess(await gateway.previewSwitch(chatId,await readJsonBody<TransitionInput>(request),
        integerQuery(params.get('offset'),0,0,10000000),params.get('source') ?? undefined,params.get('packet')==='1'));
    }
    const body=await readJsonBody<{id:string;version:string;confirm?:boolean;approval?:string;acceptLimitations?:string}>(request);
    if (!body || typeof body!=='object' || Array.isArray(body) ||
        Object.keys(body).some(k=>!(operation==='commit'?['id','version','confirm','acceptLimitations']:['id','version','approval']).includes(k)) ||
        body.acceptLimitations!==undefined && (typeof body.acceptLimitations!=='string' || body.acceptLimitations!==body.version)) throw invalid();
    if (operation==='commit' && body.confirm===true && requireIdempotencyKey(request)===body.id)
      return apiSuccess(await gateway.commitSwitch(chatId,body.id,body.version,body.acceptLimitations));
    if (operation==='summary' && (body.approval===undefined || typeof body.approval==='string'))
      return apiSuccess(await gateway.prepareSwitchSummary(chatId,body.id,body.version,body.approval));
    throw invalid();
  } catch(error){return apiError(error);}
}
