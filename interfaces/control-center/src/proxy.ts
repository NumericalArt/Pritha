import { NextRequest, NextResponse } from "next/server";
import { evaluateRequestGuard, isApiPath } from "@/lib/security/api-guard";

export function proxy(request: NextRequest) {
  const decision = evaluateRequestGuard({
    url: request.url,
    method: request.method,
    headers: request.headers,
  });

  if (decision.action === "deny") {
    if (isApiPath(request.url)) return NextResponse.json({ ok: false, error: decision.error }, { status: 403 });
    // A page request from an untrusted Host learns nothing about the instance.
    return new NextResponse("Forbidden\n", { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }

  if (decision.requestHeaders) {
    return NextResponse.next({ request: { headers: decision.requestHeaders } });
  }

  return NextResponse.next();
}

// Pages and API routes. Build assets under /_next/static hold no instance data.
export const config = { matcher: ["/((?!_next/static/).*)"] };
