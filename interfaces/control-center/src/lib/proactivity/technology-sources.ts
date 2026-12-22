export const sources = {
  openai: { page: "https://developers.openai.com/api/docs/deprecations", document: "https://developers.openai.com/api/docs/deprecations.md", accept: "text/markdown" },
  prov: { page: "https://www.w3.org/TR/prov-o/", document: "https://www.w3.org/ns/prov.ttl", accept: "text/turtle" },
} as const;
export type SourceId = keyof typeof sources;

export async function readTechnologySource(id: SourceId, signal?: AbortSignal): Promise<string> {
  const { document, accept } = sources[id];
  const timeout = AbortSignal.timeout(8000);
  const response = await fetch(document, { headers: { accept }, cache: "no-store", credentials: "omit", redirect: "error",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error("Source unavailable");
  }
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 512 * 1024) { await reader.cancel(); throw new Error("Source exceeds review limit"); }
      parts.push(value);
    }
  } finally { reader.releaseLock(); }
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts));
}

export type Shutdown = { model: string; date: string; replacement: string | null };
const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function isoDay(cell: string) {
  const match = /^([A-Z][a-z]{2}) (\d{1,2}), (\d{4})$/.exec(cell.replaceAll("**", "").trim());
  if (!match) return null;
  const month = months.indexOf(match[1]);
  if (month < 0) return null;
  const day = new Date(Date.UTC(Number(match[3]), month, Number(match[2])));
  return day.getUTCDate() === Number(match[2]) ? day.toISOString().slice(0, 10) : null;
}

export function readShutdowns(markdown: string): Map<string, Shutdown> {
  const announced = new Map<string, Shutdown>(), historical = new Map<string, Shutdown>();
  const withdrawn = new Set<string>();
  let section = "", header: string[] = [], upcomingTable = false;
  const tick = String.fromCharCode(96);
  const modelList = new RegExp("^" + tick + "[A-Za-z0-9._:-]+" + tick + "(?:\\s*,\\s*" + tick + "[A-Za-z0-9._:-]+" + tick + ")*$");
  for (const line of markdown.split(/\r?\n/)) {
    if (line.startsWith("## ")) { section = line.trim().slice(3); header = []; continue; }
    if (section !== "Upcoming deprecations" && section !== "Past deprecations") continue;
    if (!line.startsWith("|")) { header = []; continue; }
    const cells = line.trim().slice(1, -1).split("|").map(cell => cell.trim());
    if (cells[0] === "Shutdown date") {
      header = cells;
      if (section === "Upcoming deprecations" && header.includes("Affected model") && header.includes("Status")) upcomingTable = true;
      continue;
    }
    const column = header.findIndex(cell => cell === "Affected model" || cell === "Affected model or feature");
    if (column < 0 || !cells[column] || /^[-: ]+$/.test(cells[0])) continue;
    const listed = cells[column].replace(/<a id="[\w-]+"><\/a>/g, "").trim();
    // Historical feature/endpoint retirements can have prose and conditional dates.
    if (!modelList.test(listed)) {
      if (section === "Upcoming deprecations") throw new Error("Unrecognized model notice");
      continue;
    }
    const ids = listed.replaceAll(tick, "").split(",").map(value => value.trim());
    if (section === "Upcoming deprecations") {
      const state = cells[header.indexOf("Status")]?.toLowerCase();
      if (["active", "withdrawn", "cancelled", "canceled"].includes(state)) {
        for (const id of ids) withdrawn.add(id);
        continue;
      }
      if (state !== "deprecated" && state !== "shutdown") throw new Error("Unrecognized model notice status");
    }
    const date = isoDay(cells[0]);
    if (!date) {
      if (section === "Upcoming deprecations") throw new Error("Unrecognized shutdown date");
      continue;
    }
    const suggested = cells[header.findIndex(cell => cell === "Recommended replacement" || cell === "Listed replacement")] || "";
    const replacement = suggested.startsWith(tick) && suggested.endsWith(tick) && /^[A-Za-z0-9._:-]+$/.test(suggested.slice(1, -1))
      ? suggested.slice(1, -1) : null;
    for (const id of ids) {
      const entries = section === "Upcoming deprecations" ? announced : historical;
      const prior = entries.get(id);
      if (entries === announced && prior && prior.date !== date) throw new Error("Conflicting shutdown dates");
      if (!prior || date > prior.date) entries.set(id, { model: id, date, replacement });
    }
  }
  if (!upcomingTable || (!announced.size && !historical.size && !withdrawn.size)) throw new Error("Shutdown table unavailable");
  const rows = new Map([...historical, ...announced]);
  for (const id of withdrawn) rows.delete(id);
  return rows;
}

type Revision = { id: string; scope: string; intervalHours: number; generatedAtTime: string; invalidatedAtTime?: string; wasRevisionOf?: string };
export function assessRevisions(revisions: Revision[], scope: string, asOf: string) {
  // The trial uses ISO calendar dates. A revision link alone does not invalidate its predecessor.
  const active = revisions.filter(revision => revision.scope === scope && revision.generatedAtTime <= asOf
    && (!revision.invalidatedAtTime || asOf < revision.invalidatedAtTime));
  const conflict = new Set(active.map(revision => revision.intervalHours)).size > 1;
  return { active, conflict };
}

export function trialProvenance(turtle: string) {
  if (!/^@prefix : <http:\/\/www\.w3\.org\/ns\/prov#> \./m.test(turtle)
    || ["generatedAtTime", "invalidatedAtTime", "wasRevisionOf"].some(term =>
      !new RegExp("^:" + term + "\\s+a owl:[^;]+Property\\s*;", "m").test(turtle))) throw new Error("PROV vocabulary unavailable");
  const scope = "harbor-guide", transition = "2026-03-01";
  const first: Revision = { id: "v1", scope, intervalHours: 24, generatedAtTime: "2026-01-01" };
  const second: Revision = { id: "v2", scope, intervalHours: 48, generatedAtTime: transition, wasRevisionOf: first.id };
  const other: Revision = { id: "v3", scope: "other-guide", intervalHours: 12, generatedAtTime: "2026-01-01" };
  const revised = [{ ...first, invalidatedAtTime: transition }, second, other];
  return [
    { example: "before", date: "2026-02-28", revisions: revised, expected: ["v1"] },
    { example: "replacement", date: transition, revisions: revised, expected: ["v2"] },
    { example: "overlap", date: transition, revisions: [first, second, other], expected: ["v1", "v2"] },
  ].map(({ example, date, revisions, expected }) => {
    const { active, conflict } = assessRevisions(revisions, scope, date);
    const ids = active.map(revision => revision.id);
    const instructions = active.map(({ id, intervalHours, wasRevisionOf }) => ({ id, intervalHours, wasRevisionOf }));
    return { example, date, instructions, conflict, passed: ids.join(",") === expected.join(",") && conflict === (example === "overlap") };
  });
}
