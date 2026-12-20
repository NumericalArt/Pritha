import {z} from "zod";
import {authorizedOperator,operatorInput,operatorScope} from "@/lib/control-center/operator-request";
import {configurationView,reviseAgentConfiguration} from "../../../../../../../../scripts/agents-mother/operator-configuration.mjs";

export const dynamic="force-dynamic";
type Context={params:Promise<{id:string}>};
const change=z.strictObject({provider:z.enum(["openai","claude","neuraldeep","openrouter","local"]),model:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,191}$/)});
const schema=z.strictObject({action:z.enum(["apply","resume","withdraw"]),contract:z.string().regex(/^[a-f0-9]{64}$/),change});
function reason(error:unknown){const code=(error as {code?:string})?.code;return typeof code==="string" && /^(factory|provider|runtime_identity|child_provider)_[a-z_]+$/.test(code)?code:"factory_configuration_unavailable";}
const reply=(body:unknown,status=200)=>Response.json(body,{status,headers:{"cache-control":"no-store"}});
export async function GET(_request:Request,context:Context){
  try{return reply(configurationView(operatorScope(),(await context.params).id));}
  catch(error){return reply({error:reason(error)},409);}
}
export async function POST(request:Request,context:Context){
  if(!authorizedOperator(request))return reply({error:"operator_session_required"},403);
  const input=schema.safeParse(await operatorInput(request).catch(()=>null));
  if(!input.success)return reply({error:"invalid_configuration_request"},400);
  const {action,change,contract}=input.data;
  try{return reply(await reviseAgentConfiguration(operatorScope(),(await context.params).id,change,contract,{resume:action==="resume",withdraw:action==="withdraw"}));}
  catch(error){return reply({error:reason(error)},409);}
}
