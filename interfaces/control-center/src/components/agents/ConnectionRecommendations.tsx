import type { OwnerRecommendation } from "../../../../../scripts/agent-communication/owner-recommendations.mjs";

type Props = { offers: OwnerRecommendation[]; busy: boolean; approve: (offer: OwnerRecommendation) => void };

export function ConnectionRecommendations({ offers, busy, approve }: Props) {
  return <section aria-label="Pritha recommendations" className="family-section">
    <h2>Pritha recommendations</h2>
    {!offers.length && <p>No verified functions or compatible connections are awaiting confirmation in this selection.</p>}
    {offers.map(offer => <article className="family-record" key={offer.reviewLock}>
      {offer.kind === "register" ? <>
        <h3>Register {offer.reference}</h3>
        <p>{offer.name} · <code>{offer.route}</code></p>
        <p>{offer.declaration.summary}</p>
        <p>Confirm that this function only reads its inputs. Allowed data: {offer.declaration.data_categories.join(", ")}.</p>
        <p>{offer.callers.length ? "Requested by " + offer.callers.map(caller => caller.name).join(", ") + ". You can confirm each connection after registration."
          : "No current agent requests this function."}</p>
        <details><summary>Review interface and protected example</summary>
          <pre>{JSON.stringify({input: offer.declaration.input_schema, output: offer.declaration.output_schema,
            example: offer.declaration.example, limits: offer.declaration.limits, protocols: offer.declaration.protocols}, null, 2)}</pre>
        </details>
        <button type="button" disabled={busy} onClick={() => approve(offer)}>Confirm read-only registration</button>
      </> : <>
        <h3>{offer.callerName} → {offer.name}</h3>
        <p className="family-meta">{offer.caller} → {offer.agent}</p>
        <p>This caller requests <code>{offer.reference}</code> in its accepted contract. {offer.summary}</p>
        <p>Allowed data: {offer.terms.data_categories.join(", ")}.</p>
        <p>{offer.terms.quota.max_calls} calls per {offer.terms.quota.window_ms / 60000} minutes · {offer.terms.deadline_ms / 1000}s deadline · {offer.terms.valid_for_ms / 86400000} day validity.</p>
        <p>{offer.terms.root_budget.max_reserved_tokens} tokens across up to {offer.terms.root_budget.max_subtasks} subtasks per request.</p>
        <button type="button" disabled={busy} onClick={() => approve(offer)}>Confirm connection</button>
      </>}
    </article>)}
  </section>;
}
