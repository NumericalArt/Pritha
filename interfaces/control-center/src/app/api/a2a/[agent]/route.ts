import {runA2aRequest} from '@/lib/control-center/server';

// A2A 1.0 JSON-RPC binding of agent communication for one provider agent.
// GET answers the agent's private Agent Card, POST one JSON-RPC request
// (SendMessage, GetTask, CancelTask). The caller is the same as on the native
// route: a caller agent's process on loopback with its Start-issued peer
// token. The handler itself refuses anything that came through a proxy,
// Tailscale serve or a browser page, and an agent the user did not enroll for
// A2A and grant to this caller does not exist here.
export const dynamic='force-dynamic';
type RouteContext={params:Promise<{agent:string}>};
export async function GET(request:Request,context:RouteContext){
  return runA2aRequest(request,(await context.params).agent);
}
export async function POST(request:Request,context:RouteContext){
  return runA2aRequest(request,(await context.params).agent);
}
