import { provenanceKnowledge, readTechnologyInventory, type Consumer, type Inventory, type TechnologyScope } from "./technology-inventory.ts";
import { readShutdowns, readTechnologySource, sources, trialProvenance, type Shutdown, type SourceId } from "./technology-sources.ts";

type Impact = { id: string; name: string; provider: string; model: string; use: NonNullable<Consumer["binding"]>["use"]; notice: Shutdown };

export function matchShutdowns(consumers: Consumer[], notices: Map<string, Shutdown>) {
  const affected: Impact[] = [], gateway: Impact[] = [];
  let outside = 0;
  for (const { id, name, binding } of consumers) {
    if (!binding) continue;
    const { provider, model, use } = binding;
    const direct = provider === "openai";
    const viaGateway = provider === "openrouter" || provider === "neuraldeep";
    const upstream = viaGateway && model.startsWith("openai/") ? model.slice("openai/".length) : model;
    const lookup = direct && upstream.startsWith("ft:") ? upstream.split(":")[1] : upstream;
    const notice = notices.get(lookup);
    if (!notice || (!direct && !viaGateway)) { outside++; continue; }
    (direct ? affected : gateway).push({ id, name, provider, model, use, notice });
  }
  const byDateAndName = (a: Impact, b: Impact) => a.notice.date.localeCompare(b.notice.date) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  return { affected: affected.sort(byDateAndName), gateway: gateway.sort(byDateAndName), outside };
}

type Options = { readSource?: typeof readTechnologySource; readInventory?: typeof readTechnologyInventory; signal?: AbortSignal };

export async function collectTechnologyReview(scope: TechnologyScope, options: Options = {}) {
  const read = options.readSource ?? readTechnologySource;
  async function check<T>(id: SourceId, parse: (document: string) => T) {
    try { return parse(await read(id, options.signal)); } catch { return null; }
  }
  const reads = Promise.all([check("openai", readShutdowns), check("prov", trialProvenance)] as const);
  let snapshot: Inventory | null;
  try { snapshot = (options.readInventory ?? readTechnologyInventory)(scope); } catch { snapshot = null; }
  const [shutdowns, trial] = await reads;
  return {
    checkedAt: new Date().toISOString(),
    inventory: snapshot && { total: snapshot.consumers.length, incomplete: snapshot.incomplete,
      unverified: snapshot.consumers.filter(agent => !agent.binding).map(({ id, name }) => ({ id, name })) },
    sources: { openai: { url: sources.openai.page, verified: shutdowns !== null }, prov: { url: sources.prov.page, verified: trial !== null } },
    impact: snapshot && shutdowns ? matchShutdowns(snapshot.consumers, shutdowns) : null,
    opportunity: trial,
    provenanceKnowledge: trial ? provenanceKnowledge(scope.root) : "unknown",
  };
}
export type TechnologyReview = Awaited<ReturnType<typeof collectTechnologyReview>>;
