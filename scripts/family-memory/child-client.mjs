import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

/** Call the host dictionary selected by this child's Contract. The host chooses
 * the actor, dictionary and role; none of them is part of the request body. */
export async function familyMemory(request, env = process.env) {
  const url = env.PRITHA_FAMILY_MEMORY_URL || '';
  const token = env.PRITHA_FAMILY_MEMORY_TOKEN;
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/api\/family-memory$/.test(url) || !token) {
    throw Object.assign(new Error('family_not_connected'), { code: 'family_not_connected' });
  }
  const response = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(request) });
  const result = await response.json();
  if (!response.ok) {
    const code = /^family_[a-z_]+$/.test(result.error) ? result.error : 'family_unavailable';
    throw Object.assign(new Error(code), { code, currentRevision: result.currentRevision });
  }
  return result;
}

export function familySourceSha256(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('Expected the original source bytes.');
  return createHash('sha256').update(bytes).digest('hex');
}

/** Narrow ambiguous results only with a clue from the operator's own question. */
export async function findFamilyDecisions(question, { query = question, clue } = {}, env = process.env) {
  const found = await familyMemory({ action: 'search', query, match: 'any' }, env);
  if (found.matches.length < 2 || !clue) return found;
  const prefix = clue.normalize('NFKC').trim().toLowerCase();
  const words = question.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!prefix || !words.some(word => word.startsWith(prefix))) return found;
  const focused = await familyMemory({ action: 'search', query: prefix }, env);
  const candidates = new Set(found.matches.map(record => record.key));
  return focused.matches.length && focused.matches.every(record => candidates.has(record.key)) ? focused : found;
}

/** readSource uses the child's own permissions and returns { id, bytes } or null. */
export async function readFamilyDecision(key, readSource, env = process.env) {
  const current = await familyMemory({ action: 'get', key }, env);
  if (current.status !== 'published') return current;
  const record = current.sourceSha256 ? current : { ...current, sourceCheck: 'unversioned' };
  if (!readSource) return record;
  let observed;
  try { observed = await readSource(record.source); }
  catch (error) {
    if (['EACCES', 'EPERM', 'ENOENT'].includes(error.code)) return record;
    throw error;
  }
  if (observed == null) return record;
  // Pin the cited revision so a publication during the document read is visible.
  return familyMemory({ action: 'get', key, revision: record.revision,
    observedSource: observed.id, observedSha256: familySourceSha256(observed.bytes) }, env);
}

/** Render the cited facts from the host response for display to the authorized reader. */
export function formatFamilyDecision(record) {
  const citation = record.dictionary + '/' + record.key + '@' + record.revision;
  if (record.status !== 'published') return [citation, record.status, 'Current revision ' + record.currentRevision].join('\n');
  const sourceChecks = {
    matches: 'The reader opened the same source bytes cited by the publication.',
    changed: 'The source bytes have changed since publication. Compare the relevant passage.',
    'different-source': 'The reader opened a different source.',
    unchecked: 'The reader has not checked the source.',
    unversioned: 'This publication has no source fingerprint.',
  };
  const check = record.sourceCheck ?? (record.sourceSha256 ? 'unchecked' : 'unversioned');
  return [
    citation, 'Published decision — ' + record.definition,
    record.reason && 'Reason — ' + record.reason,
    'Proposed by ' + record.author, 'Published by ' + record.recordedBy + ' at ' + record.recordedAt,
    record.previousRevision && 'Replaces revision ' + record.previousRevision,
    'Evidence — ' + record.source, sourceChecks[check],
  ].filter(Boolean).join('\n');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    let size = 0;
    const chunks = [];
    for await (const chunk of process.stdin) {
      if ((size += chunk.length) > 16384) throw new Error('family_input_invalid');
      chunks.push(chunk);
    }
    console.log(JSON.stringify(await familyMemory(JSON.parse(Buffer.concat(chunks).toString('utf8')))));
  } catch (error) {
    console.error(JSON.stringify({ error: error.code?.startsWith('family_') ? error.code : 'family_request_failed', currentRevision: error.currentRevision }));
    process.exitCode = 1;
  }
}
