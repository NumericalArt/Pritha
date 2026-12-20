import { browserDetailFromAgent } from "@/lib/agent-browser";
import { toCardAgent } from "@/data/agent-card";
import { getAgentDetail, getControlCenterStatus } from "@/lib/control-center/server";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const view = new URL(request.url).searchParams.get("view");
  if (view === "card" || view === "browser") {
    const agent = await getAgentDetail(id, { exactChild: true, includeCommunication: view === "browser" });
    return agent
      ? Response.json({ agent: view === "card" ? toCardAgent(agent) : browserDetailFromAgent(agent) })
      : Response.json({ ok: false, error: "agent_not_found" }, { status: 404 });
  }
  const status = await getControlCenterStatus();
  const agent = status.childAgents.find((item) => item.id === id);

  if (!agent) {
    return Response.json({ ok: false, error: "agent_not_found", id }, { status: 404 });
  }

  return Response.json({ ok: true, generatedAt: status.generatedAt, agent });
}
