import Link from "next/link";
import { notFound } from "next/navigation";
import type { DatabaseSync } from "node:sqlite";
import { resolvePrithaMemoryDatabase } from "@/lib/pritha-paths";
import styles from "./page.module.css";

export const dynamic = "force-dynamic";

type Hit = { id: string; title: string; path: string; excerpt: string };
type Passage = { text: string };

function readLibrary(query: string, documentId: string) {
  // Turbopack must leave the bundled Node runtime in charge of loading SQLite.
  const SQLite = process.getBuiltinModule("node:sqlite") as { DatabaseSync: typeof DatabaseSync };
  const db = new SQLite.DatabaseSync(resolvePrithaMemoryDatabase(), { readOnly: true });
  try {
    const words = query.match(/[\p{L}\p{N}]+/gu)?.slice(0, 16) || [];
    const hits = words.length ? db.prepare(`
      SELECT d.id, d.path, d.title, snippet(chunks_fts, 0, '', '', ' … ', 22) AS excerpt
      FROM chunks_fts JOIN documents d ON d.id = chunks_fts.document_id
      WHERE chunks_fts MATCH ? ORDER BY rank LIMIT 30
    `).all(words.map(word => '"' + word + '"').join(" AND ")) as Hit[] : [];
    const document = documentId ? db.prepare("SELECT id, path, title FROM documents WHERE id = ?").get(documentId) as Hit | undefined : undefined;
    const passages = document ? db.prepare("SELECT text FROM chunks WHERE document_id = ? ORDER BY ordinal").all(document.id) as Passage[] : [];
    return { hits: hits.filter((hit, index) => hits.findIndex(other => hit.id === other.id) === index), document, passages };
  } finally { db.close(); }
}

export default async function KnowledgePage({ searchParams }: { searchParams: Promise<{ q?: string; document?: string }> }) {
  if (process.env.PRITHA_DESKTOP !== "1") notFound();
  const params = await searchParams;
  const query = typeof params.q === "string" ? params.q.trim().slice(0, 300) : "";
  const id = typeof params.document === "string" ? params.document.slice(0, 250) : "";
  let library;
  try { library = readLibrary(query, id); } catch { /* A source checkout may not have prepared its index yet. */ }
  return <section className={styles.page}>
    <h1>Knowledge</h1>
    <form action="/knowledge" className={styles.search}>
      <input type="search" aria-label="Search local knowledge" name="q" maxLength={300} defaultValue={query} placeholder="Search local knowledge" />
      <button className="primary-action-button" type="submit">Search</button>
    </form>
    {!library ? <p>The local knowledge index is unavailable.</p> : library.document ? <article>
      <Link href={{ pathname: "/knowledge", query: { q: query } }}>Back to results</Link>
      <h2>{library.document.title}</h2><small>{library.document.path}</small>
      {library.passages.map((passage, index) => <p className={styles.passage} key={index}>{passage.text}</p>)}
    </article> : query ? <div aria-live="polite">
      {!library.hits.length && <p>No matches. Try another word.</p>}
      {library.hits.map(hit => <article className={styles.hit} key={hit.id}>
        <h2><Link href={{ pathname: "/knowledge", query: { q: query, document: hit.id } }}>{hit.title || hit.path}</Link></h2>
        <small>{hit.path}</small><p>{hit.excerpt}</p>
      </article>)}
    </div> : <p>Browse the local collection by searching for a topic such as <Link href="/knowledge?q=bootstrap">bootstrap</Link> or <Link href="/knowledge?q=agent+contract">agent contract</Link>.</p>}
  </section>;
}
