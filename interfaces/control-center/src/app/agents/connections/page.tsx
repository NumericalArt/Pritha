"use client";

import Link from "next/link";
import {useState} from "react";
import {ConnectionRecommendations} from "@/components/agents/ConnectionRecommendations";
import type {OwnerRecommendation} from "../../../../../../scripts/agent-communication/owner-recommendations.mjs";
import "@/styles/agent-family.css";

type Grant = {grant_id: string; caller_agent_id: string; provider_agent_id: string; capability_id: string; state: string};
type Capability = {agent_id: string; capability_id: string; excluded: string | null};
type GrantPlan = {
  plan_lock: string;
  terms: {caller_agent_id: string; provider_agent_id: string; capability_id: string; version_major: number;
    data_categories: string[]; deadline_ms: number; quota: {max_calls: number; window_ms: number};
    root_budget: {max_reserved_tokens: number; max_subtasks: number}; valid_for_ms: number};
  tokens_reserved_per_subtask: number;
  provider: {evidence: string; availability: string};
  existing_active_grants: string[];
};
const initial = {caller: "", provider: "", capability: "", categories: "", tokens: 1000, days: 1, calls: 10, deadline: 60000};
const labels = {caller: "Caller agent ID", provider: "Provider agent ID", capability: "Capability ID",
  categories: "Data categories, comma-separated", tokens: "Reserved token limit", days: "Validity in days",
  calls: "Calls per 10 minutes", deadline: "Deadline in milliseconds"};
const api = "/api/agents/connections";

export default function Connections() {
  const [session, setSession] = useState("");
  const [terms, setTerms] = useState(initial);
  const [plan, setPlan] = useState<GrantPlan | null>(null);
  const [grants, setGrants] = useState<Grant[] | null>(null);
  const [capabilities, setCapabilities] = useState<Capability[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [offers, setOffers] = useState<OwnerRecommendation[] | null>(null);
  const [delegation, setDelegation] = useState("");

  async function request(payload?: object, endpoint = api) {
    const headers: Record<string, string> = {authorization: "Operator " + session};
    if (payload) headers["content-type"] = "application/json";
    const response = await fetch(endpoint, {method: payload ? "POST" : "GET", headers,
      body: payload ? JSON.stringify(payload) : undefined, cache: "no-store"});
    const result = await response.json();
    if (!response.ok) throw Error(String(result.error || "connection_update_failed").replaceAll("_", " "));
    return result;
  }

  async function act(payload?: object, endpoint = api) {
    setBusy(true);
    setMessage("");
    try {
      if (payload) {
        const updated = await request(payload, endpoint);
        if (!updated.applied) { setPlan(updated.plan); return; }
        setMessage("Connection updated.");
      }
      setPlan(null);
      const current = await request();
      setGrants(current.grants);
      setCapabilities(current.capabilities.filter((c: Capability) => !c.excluded));
      setDelegation(current.delegation?.state ?? "unavailable");
      setOffers(null);
      const focus = new URLSearchParams(window.location.search).get("agent");
      const suggestions = await request(undefined, api + "/recommendations" + (focus ? "?agent=" + encodeURIComponent(focus) : ""));
      setOffers(suggestions.recommendations);
    } catch (error) {
      setPlan(null);
      setOffers(null);
      if (error instanceof Error && error.message === "operator session required") setGrants(null);
      setMessage(error instanceof Error ? error.message : "Unable to read connections.");
    } finally { setBusy(false); }
  }

  return <main className="settings-page">
    <nav className="family-nav"><Link href="/agents">Child agents</Link><Link href="/agents/family-memory">Family memory</Link></nav><h1>Agent connections</h1>
    <p>Get a one-hour owner session with <code>node scripts/pritha.mjs communication operator-session</code>.</p>
    <form onSubmit={event => {event.preventDefault(); void act();}}>
      <label>Owner session <input type="password" autoComplete="off" disabled={busy} required value={session}
        onChange={event => {setSession(event.target.value); setPlan(null); setGrants(null); setCapabilities([]); setOffers(null); setDelegation(""); setMessage("");}} /></label>
      <button disabled={busy || !session}>Load connections</button>
    </form>
    {grants && <>
      {offers && <ConnectionRecommendations offers={offers} busy={busy} approve={offer =>
        void act({kind: offer.kind, agent: offer.agent, lock: offer.reviewLock, ...(offer.kind === "connect" ? {caller: offer.caller} : {})}, api + "/recommendations")} />}
      <p>Instance delegation: {delegation.replaceAll("_", " ")}. {["disabled", "never_enabled"].includes(delegation) && grants.some(g => g.state === "active") &&
        <button type="button" disabled={busy} onClick={() => void act({action: "enable"})}>Enable delegation for approved connections</button>}</p>
      <h2>Grants</h2>{!grants.length ? <p>No grants.</p> : <ul>{grants.map(g => <li key={g.grant_id}>
        {g.caller_agent_id} → {g.provider_agent_id} · {g.capability_id} · {g.state} {g.state === "active" &&
          <button disabled={busy} onClick={() => void act({action: "revoke", id: g.grant_id})}>Revoke grant</button>}
      </li>)}</ul>}
      <h2>Grant access</h2><form className="catalog-filters" onSubmit={event => {
        event.preventDefault(); void act(plan ? {action: "grant", terms, lock: plan.plan_lock} : {action: "plan", terms});
      }}>
        <datalist id="provider-agents">{[...new Set(capabilities.map(c => c.agent_id))].map(id => <option key={id} value={id}/>)}</datalist>
        <datalist id="provider-capabilities">{capabilities.filter(c => c.agent_id === terms.provider).map(c => <option key={c.capability_id} value={c.capability_id}/>)}</datalist>
        {(Object.keys(terms) as (keyof typeof terms)[]).map(key => <label key={key}>{labels[key]}
          <input required disabled={busy} type={typeof initial[key] === "number" ? "number" : "text"} value={terms[key]}
            list={key === "provider" ? "provider-agents" : key === "capability" ? "provider-capabilities" : undefined}
            onChange={event => {setTerms({...terms, [key]: typeof initial[key] === "number" ? Number(event.target.value) : event.target.value}); setPlan(null);}}/>
        </label>)}
        {plan && <section aria-label="Grant review">
          <h3>Grant review</h3>
          <p>{plan.terms.caller_agent_id} → {plan.terms.provider_agent_id} · {plan.terms.capability_id} v{plan.terms.version_major}</p>
          <p>Data categories include {plan.terms.data_categories.join(", ")}. Provider evidence is {plan.provider.evidence}. Availability is {plan.provider.availability}.</p>
          <p>{plan.terms.quota.max_calls} calls per {plan.terms.quota.window_ms / 60000} minutes, {plan.terms.deadline_ms / 1000} seconds per call, valid for {plan.terms.valid_for_ms / 86400000} days.</p>
          <p>{plan.terms.root_budget.max_reserved_tokens} tokens shared across up to {plan.terms.root_budget.max_subtasks} subtasks, with {plan.tokens_reserved_per_subtask} reserved per subtask.</p>
          {plan.existing_active_grants.length > 0 && <p>This connection has {plan.existing_active_grants.length} active grants.</p>}
        </section>}
        <button disabled={busy}>{plan ? "Confirm grant" : "Review grant"}</button>
      </form>
    </>}
    <p role="status">{message}</p>
  </main>;
}
