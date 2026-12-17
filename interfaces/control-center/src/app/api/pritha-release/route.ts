import { installedPrithaVersion } from "@/lib/control-center/version";
import { checkPrithaRelease, deferPrithaRelease, prithaReleaseDirectory } from "../../../../../../scripts/lib/pritha-releases.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function instance() {
  return { directory: prithaReleaseDirectory(),
    installedVersion: installedPrithaVersion(), desktop: process.env.PRITHA_DESKTOP === "1" };
}

async function check(manual: boolean) {
  try {
    return Response.json(await checkPrithaRelease({ ...instance(), manual }));
  } catch {
    return Response.json({ error: "Release check unavailable." }, { status: 503 });
  }
}

export function GET() { return check(false); }

export async function POST(request: Request) {
  const query = new URL(request.url).searchParams;
  if (query.get("action") === "check") return check(true);
  if (query.get("action") !== "later") return Response.json({ error: "Unknown action." }, { status: 400 });
  try {
    const until = deferPrithaRelease({ ...instance(), tag: query.get("tag") || "" });
    if (!until) return Response.json({ error: "The available release changed. Check again." }, { status: 409 });
    return Response.json({ until });
  } catch {
    return Response.json({ error: "Could not save the reminder." }, { status: 503 });
  }
}
