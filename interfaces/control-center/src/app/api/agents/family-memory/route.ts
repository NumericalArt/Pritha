import { authorizedOperator, operatorScope } from "@/lib/control-center/operator-request";
import { familyMemoryDashboard } from "../../../../../../../scripts/family-memory/dashboard.mjs";

export const dynamic = "force-dynamic";
export function GET(request: Request) {
  const headers = { "cache-control": "no-store" };
  if (!authorizedOperator(request)) return Response.json({ error: "operator_session_required" }, { status: 403, headers });
  try {
    return Response.json(familyMemoryDashboard(operatorScope(), new URL(request.url).searchParams.get("dictionary")), { headers });
  } catch (error) {
    const { code, status } = error as { code?: string; status?: number };
    return Response.json({ error: code?.startsWith("family_") ? code : "family_store_unavailable" }, { status: status ?? 503, headers });
  }
}
