import {assignmentRequest} from '@/lib/settings/task-assignments-server';
export const runtime='nodejs';
export const dynamic='force-dynamic';
type Context={params:Promise<{chatId:string}>};
export async function GET(request:Request,context:Context) { return assignmentRequest(request,(await context.params).chatId); }
export const POST=GET;
