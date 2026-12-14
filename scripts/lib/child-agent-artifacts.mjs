// Lifecycle artifacts stay in instance-local memory. Promotion and publication
// must agree on the same policy, including artifacts without subject metadata.
export const CHILD_AGENT_TYPES = new Set([
  "agent-contract",
  "agent-outcome-spec",
  "scaffold-report",
  "agent-scaffold-report",
  "agent-delivery-report",
  "agent-test-report",
  "agent-handoff-report",
  "agent-operations-report",
  "agent-deployment-report",
  "agent-post-creation-review",
  "agent-registry",
  "child-agent-profile",
]);

export const platformReport = /^11_agents\/reports\/\d{4}-\d{2}-\d{2}-(?:pritha|techscope)-[^/]+\.md$/;

// Only the platform's own reports, shared skills and directory guide belong here.
export function isRetiredChildPath(file) {
  return file.startsWith("11_agents/") && file !== "11_agents/README.md"
    && !file.startsWith("11_agents/skills/") && file !== "11_agents/reports/.gitkeep"
    && !platformReport.test(file);
}
