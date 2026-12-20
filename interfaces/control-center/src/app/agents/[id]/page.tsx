import { browserDetailFromAgent } from "@/lib/agent-browser";
import { notFound } from "next/navigation";
import { getAgentDetail, getControlCenterOverview } from "@/lib/control-center/server";
import { AgentStatusContent } from "@/components/agents/AgentStatusContent";

export const dynamic = "force-dynamic";

export default async function AgentStatusPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [detail, overview] = await Promise.all([getAgentDetail(id), getControlCenterOverview()]);
  if (!detail) notFound();
  const agent = browserDetailFromAgent(detail);
  return <AgentStatusContent agent={agent} status={overview} />;
}
