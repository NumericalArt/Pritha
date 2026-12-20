import {resolvePrithaAgentParent,resolvePrithaRoot,resolvePrithaStateRoot} from "@/lib/pritha-paths";
import {hasOperatorSession} from "../../../../../scripts/lib/operator-session.mjs";

export function operatorScope() {
  const root=resolvePrithaRoot();
  return {root,stateRoot:resolvePrithaStateRoot(root),agentParent:resolvePrithaAgentParent(root)};
}
export function authorizedOperator(request:Request) {
  const {root,stateRoot}=operatorScope();
  return hasOperatorSession(stateRoot,request.headers.get("authorization"),root);
}
export async function operatorInput(request:Request) {
  const reader=request.body?.getReader();
  if(!reader)throw new Error("Missing request body");
  const parts:Uint8Array[]=[];let size=0;
  try {
    for(;;) {
      const {value,done}=await reader.read();
      if(done)break;
      size+=value.length;
      if(size>8192){await reader.cancel();throw new Error("Request too large");}
      parts.push(value);
    }
    return JSON.parse(Buffer.concat(parts).toString("utf8")) as unknown;
  }finally{reader.releaseLock();}
}
