import { getCodexChatGateway } from "@/lib/codex-chat/gateway";
import { apiError, apiSuccess } from "@/lib/codex-chat/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  if (process.env.PRITHA_DESKTOP !== "1") return new Response(null, { status: 404 });
  // The desktop listener owns a private port. Next may reconstruct request.url
  // using its internal host when handling a custom-server request.
  const port = process.env.PRITHA_CONTROL_CENTER_PORT;
  if (!port || request.headers.get("origin") !== `http://127.0.0.1:${port}`) {
    return Response.json({ error: { message: "Open Connect & chat in Pritha to sign in." } }, { status: 403 });
  }
  try { return apiSuccess({ url: await getCodexChatGateway().desktopCodexLogin() }); }
  catch (error) { return apiError(error); }
}
