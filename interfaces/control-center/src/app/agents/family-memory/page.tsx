"use client";

import Link from "next/link";
import { useState } from "react";
import type { DictionaryDashboard } from "../../../../../../scripts/family-memory/dashboard.mjs";
import "@/styles/agent-family.css";

export default function FamilyMemoryPage() {
  const [session, setSession] = useState("");
  const [view, setView] = useState<DictionaryDashboard | null>(null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function load(dictionary?: string) {
    setBusy(true);
    setError("");
    try {
      const url = "/api/agents/family-memory" + (dictionary ? "?dictionary=" + encodeURIComponent(dictionary) : "");
      const response = await fetch(url, { headers: { authorization: "Operator " + session }, cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw Error(response.status === 403 ? "Enter a current owner session." : "Unable to load the dictionary. Refresh to try again.");
      if (dictionary !== view?.dictionary) setQuery("");
      setView(result);
    } catch (problem) {
      setView(null);
      setError(problem instanceof Error ? problem.message : "Unable to load family memory.");
    } finally { setBusy(false); }
  }

  const search = query.trim().toLowerCase();
  const names = new Map(view?.access.map(row => [row.agent, row.name]));
  const entries = view?.entries.filter(record => [record.key, record.definition, record.reason, record.source]
    .some(field => field?.toLowerCase().includes(search))) ?? [];

  return <main className="settings-page family-page">
    <nav className="family-nav"><Link href="/agents">Child agents</Link><Link href="/agents/connections">Agent connections</Link></nav>
    <h1>Family memory</h1>
    <p>Review shared definitions, proposed changes and dictionary access.</p>
    <form className="family-controls" onSubmit={event => { event.preventDefault(); void load(view?.dictionary ?? undefined); }}>
      <label>Owner session <input type="password" autoComplete="off" disabled={busy} value={session} required
        onChange={event => { setSession(event.target.value); setView(null); setError(""); setQuery(""); }} /></label>
      <button disabled={busy || !session}>{busy ? "Loading…" : view ? "Refresh" : "Load dictionaries"}</button>
    </form>
    {!view && <p>Get a one-hour owner session with <code>node scripts/pritha.mjs communication operator-session</code>.</p>}
    {error && <p role="alert">{error}</p>}
    {view && !view.dictionary && <p>No family dictionaries in this instance.</p>}
    {view?.dictionary && <>
      <div className="family-controls">
        <label>Dictionary <select disabled={busy} value={view.dictionary} onChange={event => void load(event.target.value)}>
          {view.dictionaries.map(name => <option key={name}>{name}</option>)}
        </select></label>
        <label>Find an entry <input type="search" value={query} onChange={event => setQuery(event.target.value)} /></label>
      </div>
      <div className="family-columns">
        <div><section className="family-section" aria-label="Dictionary entries">
          <h2>Dictionary entries <small>{view.entries.length}</small></h2>
          {!entries.length && <p>{search ? "No entries match this search." : "No published entries yet."}</p>}
          {entries.map(entry => <article key={entry.key} className="family-record">
            <h3>{entry.key}</h3>
            <p className="family-meta">Revision {entry.revision} · {entry.status}</p>
            {entry.definition && <p>{entry.definition}</p>}
            {entry.reason && <p>{entry.reason}</p>}
            {entry.source && <p className="family-meta">Source · {entry.source}</p>}
            {entry.author && <p className="family-meta">Proposed by {names.get(entry.author) ?? entry.author} · Published by {names.get(entry.recordedBy ?? "") ?? entry.recordedBy} · {entry.recordedAt}</p>}
            {entry.reviewBy && <p className="family-meta">Review by {entry.reviewBy}</p>}
          </article>)}
        </section>
        <section className="family-section" aria-label="Pending proposals">
          <h2>Pending proposals <small>{view.proposals.length}</small></h2>
          {!view.proposals.length && <p>No proposals awaiting publication.</p>}
          {view.proposals.map(proposal => <article key={proposal.id} className="family-record">
            <h3>{proposal.key}</h3><p>{proposal.definition}</p>{proposal.reason && <p>{proposal.reason}</p>}
            <p className="family-meta">{names.get(proposal.author) ?? proposal.author} · Based on revision {proposal.baseRevision} · Source {proposal.source}</p>
          </article>)}
        </section></div>
        <section className="family-section" aria-label="Dictionary access">
          <h2>Dictionary access</h2>
          <p>Readers can look up published entries. Contributors can also propose changes. Curators can publish proposals and withdraw entries.</p>
          {!view.access.length ? <p>No agents have a grant or a pending selection for this dictionary.</p> :
            <table><thead><tr><th>Agent</th><th>Role</th><th>Access</th></tr></thead><tbody>
              {view.access.map(row => <tr key={row.agent}><td>{row.name}
                {row.name !== row.agent && <div className="family-meta">{row.agent}</div>}</td><td>{row.role}</td><td>{row.state}</td></tr>)}
            </tbody></table>}
        </section>
      </div>
    </>}
  </main>;
}
