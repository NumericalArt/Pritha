import { Bot, Box, Hexagon, Sailboat, TriangleAlert } from "lucide-react";
import type { AgentIconType } from "@/data/mockAgents";
import type { ControlCenterAgent } from "@/lib/control-center/types";

export function iconForAgent(agent: { name: string; ui: Pick<ControlCenterAgent["ui"], "state"> }): AgentIconType {
  if (agent.name.toLowerCase().includes("fespa")) return "sail";
  if (agent.ui.state === "needs-check") return "warning";
  if (agent.ui.state === "missing") return "box";
  return "bot";
}

export function AgentIcon({ type }: { type: AgentIconType }) {
  const icons = {
    bot: Bot,
    sail: Sailboat,
    cube: Hexagon,
    warning: TriangleAlert,
    box: Box,
  };
  const Icon = icons[type];
  return (
    <span className={`agent-icon ${type}`}>
      <Icon size={type === "bot" ? 38 : 34} strokeWidth={type === "warning" ? 1.7 : 1.9} />
    </span>
  );
}
