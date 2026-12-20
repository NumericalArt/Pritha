import { getAgentBrowserRoutes, getControlCenterStatus } from "@/lib/control-center/server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (new URL(request.url).searchParams.get("view") === "browser") {
    const routes = await getAgentBrowserRoutes();
    if (!routes) return Response.json({ error: "browser_routes_temporarily_unavailable" }, {
      status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "1" },
    });
    return Response.json(routes, { headers: { "Cache-Control": "no-store" } });
  }
  const status = await getControlCenterStatus();
  return Response.json({
    ok: status.ok,
    generatedAt: status.generatedAt,
    capabilities: {
      agents_registry: status.capabilities.agents_registry,
      sibling_scan: status.capabilities.sibling_scan,
      operations_manifest: status.capabilities.operations_manifest,
      start_stop: status.capabilities.start_stop,
      restore: status.capabilities.restore,
      snapshots: status.capabilities.snapshots,
      rollback: status.capabilities.rollback,
      update_suggestions: status.capabilities.update_suggestions,
    },
    counts: status.counts,
    agents: status.childAgents,
  });
}
