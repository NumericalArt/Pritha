import { z } from "zod";
import { authorizedOperator, operatorInput, operatorScope } from "@/lib/control-center/operator-request";
import { confirmRecommendation, ownerRecommendations } from "../../../../../../../../scripts/agent-communication/owner-recommendations.mjs";

export const dynamic = "force-dynamic";
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/);
const lock = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const selection = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("register"), agent: id, lock }),
  z.strictObject({ kind: z.literal("connect"), agent: id, caller: id, lock }),
]);
const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });

export async function GET(request: Request) {
  if (!authorizedOperator(request)) return reply({ error: "operator_session_required" }, 403);
  const agent = new URL(request.url).searchParams.get("agent");
  if (agent !== null && !id.safeParse(agent).success) return reply({ error: "invalid_agent" }, 400);
  try { return reply({ recommendations: await ownerRecommendations(operatorScope(), agent) }); }
  catch { return reply({ error: "recommendations_unavailable" }, 503); }
}

export async function POST(request: Request) {
  if (!authorizedOperator(request)) return reply({ error: "operator_session_required" }, 403);
  const action = selection.safeParse(await operatorInput(request).catch(() => null));
  if (!action.success) return reply({ error: "invalid_recommendation" }, 400);
  try { return reply(await confirmRecommendation(operatorScope(), action.data)); }
  catch { return reply({ error: "Refresh to review the current recommendations." }, 409); }
}
