import { operatorScope } from "@/lib/control-center/operator-request";
import { collectTechnologyReview } from "@/lib/proactivity/technology-review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// A manual read of fixed public sources and this instance's inventory. No scheduler or task-store dependency.
export async function POST(request: Request) {
  const invalid = () => Response.json({ error: "This review takes no parameters." }, { status: 400 });
  if (new URL(request.url).search || Number(request.headers.get("content-length")) > 0) return invalid();
  if (request.body) {
    const reader = request.body.getReader();
    try {
      if (!(await reader.read()).done) { await reader.cancel(); return invalid(); }
    } catch { return invalid(); } finally { reader.releaseLock(); }
  }
  try {
    return Response.json(await collectTechnologyReview(operatorScope(), { signal: request.signal }), { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Technology review is unavailable." }, { status: 503 });
  }
}
