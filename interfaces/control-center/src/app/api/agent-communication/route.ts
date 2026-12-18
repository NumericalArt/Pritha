import {runPeerRequest} from '@/lib/control-center/server';

// Child-facing route of agent communication. A caller agent's process calls it
// on loopback with its Start-issued peer token. The handler itself refuses
// anything that came through a proxy, Tailscale serve or a browser page.
export const dynamic='force-dynamic';
export async function POST(request:Request){
  return runPeerRequest(request);
}
