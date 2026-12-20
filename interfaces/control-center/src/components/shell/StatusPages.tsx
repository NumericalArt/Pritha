"use client";

import { AgentsOperatorExperience } from "@/components/agents/AgentsOperatorExperience";
import { useControlCenterStatus } from "./ControlCenterStatusProvider";

export function AgentsStatusPage() {
  const { status } = useControlCenterStatus();
  return <AgentsOperatorExperience status={status} agents={status.childAgents} />;
}
