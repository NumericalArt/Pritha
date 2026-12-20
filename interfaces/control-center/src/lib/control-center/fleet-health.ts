type Manifest = { health_url?: unknown; local_upstream_url?: unknown; readiness?: { health_url?: unknown } };
export function loopbackPort(value: unknown): number | undefined {
  if (typeof value !== "string") return;
  try {
    const url = new URL(value);
    if (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && !url.username && !url.password) {
      return Number(url.port || 80);
    }
  } catch { /* No local health address. */ }
}

export function declaredHealthPorts(manifest: Manifest | null) {
  return [manifest?.health_url, manifest?.local_upstream_url, manifest?.readiness?.health_url]
    .map(loopbackPort).filter((port): port is number => port !== undefined);
}

export function sharedHealthPorts(rows: { project: string; manifest: Manifest | null }[]) {
  const owners = new Map<number, string>();
  const shared = new Set<number>();
  for (const { project, manifest } of rows) {
    for (const port of declaredHealthPorts(manifest)) {
      if (owners.has(port) && owners.get(port) !== project) shared.add(port);
      else owners.set(port, project);
    }
  }
  return shared;
}
