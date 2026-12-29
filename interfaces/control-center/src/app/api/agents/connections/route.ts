import {z} from "zod";
import {operatorScope,operatorInput,authorizedOperator} from "@/lib/control-center/operator-request";
import {runCommunicationCommand} from "../../../../../../../scripts/agent-communication/cli.mjs";

export const dynamic="force-dynamic";
const id=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/);
const terms=z.strictObject({caller:id,provider:id,capability:z.string().regex(/^[a-z][a-z0-9.-]{0,255}$/),categories:z.string().regex(/^[a-z][a-z0-9-]{0,63}(,[a-z][a-z0-9-]{0,63}){0,7}$/),
  tokens:z.number().int().min(1).max(10_000_000),days:z.number().int().min(1).max(365),calls:z.number().int().min(1).max(1000),deadline:z.number().int().min(1000).max(180000)});
const change=z.discriminatedUnion("action",[z.strictObject({action:z.literal("plan"),terms}),z.strictObject({action:z.literal("grant"),terms,lock:z.string().regex(/^sha256:[a-f0-9]{64}$/)}),
  z.strictObject({action:z.literal("revoke"),id}),z.strictObject({action:z.literal("enable")})]);

async function command(args:string[]){
  const {result,exitCode}=await runCommunicationCommand(args,{...operatorScope(),print:()=>{}});
  return Response.json(result,{status:exitCode?409:200,headers:{"cache-control":"no-store"}});
}
export async function GET(request: Request) {
  if (!authorizedOperator(request)) return Response.json({error: "operator_session_required"}, {status: 403});
  const {result, exitCode} = await runCommunicationCommand(["status"], {...operatorScope(), print: () => {}});
  const body = exitCode ? {error: result.error} : {grants: result.grants, capabilities: result.capabilities, delegation: result.switch};
  return Response.json(body, {status: exitCode ? 409 : 200, headers: {"cache-control": "no-store"}});
}
export async function POST(request:Request){
  if(!authorizedOperator(request))return Response.json({error:"operator_session_required"},{status:403});
  const body=change.safeParse(await operatorInput(request).catch(()=>null));
  if(!body.success)return Response.json({error:"invalid_connection_request"},{status:400});
  const value=body.data;
  if(value.action==="enable")return command(["enable","--approved-by","user","--yes"]);
  if(value.action==="revoke")return command(["revoke",value.id,"--yes"]);
  const t=value.terms;
  const args=["grant","--caller",t.caller,"--provider",t.provider,"--capability",t.capability,"--categories",t.categories,"--max-reserved-tokens",String(t.tokens),"--valid-days",String(t.days),"--max-calls",String(t.calls),"--deadline-ms",String(t.deadline)];
  if(value.action==="grant")args.push("--plan-lock",value.lock,"--approved-by","user","--yes");
  return command(args);
}
