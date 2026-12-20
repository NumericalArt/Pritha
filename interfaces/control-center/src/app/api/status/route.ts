import { getControlCenterOverview, getControlCenterStatus } from "@/lib/control-center/server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  if (query.get("view") === "overview") return Response.json(await getControlCenterOverview(query.get("fresh") === "1"));
  return Response.json(await getControlCenterStatus());
}
