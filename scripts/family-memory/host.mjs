import path from 'node:path';
import { withFamilyAccess } from './access.mjs';
import { runFamilyOperation, readJournal, currentDefinitions } from './journal.mjs';
import { searchDefinitions } from './search.mjs';
import { dictionaryPath, familyStorage, readPrivate, withFamilyLock } from './storage.mjs';
import { familyError, tokenPattern } from './policy.mjs';

export function rebuildFamilyIndex(options, dictionary) {
  const store = familyStorage(options);
  return withFamilyLock(store, () => {
    const directory = dictionaryPath(store, dictionary);
    if (!readPrivate(store, path.join(directory, 'owner.json'))) throw familyError('family_dictionary_missing', 404);
    return searchDefinitions(store, directory, currentDefinitions(readJournal(store, directory)));
  });
}

export async function familyMemoryResponse(request, options) {
  const reply = (data, status = 200) => Response.json(data, { status, headers: { 'cache-control': 'no-store' } });
  try {
    const host = request.headers.get('host');
    const forwardedHost = request.headers.get('x-forwarded-host');
    const forwardedFor = request.headers.get('x-forwarded-for');
    // Next supplies forwarding headers even on direct loopback requests.
    if (!/^127\.0\.0\.1:\d+$/.test(host || '') || (forwardedHost && forwardedHost !== host)
        || (forwardedFor && !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(forwardedFor))
        || request.headers.has('forwarded') || request.headers.has('tailscale-user-login')) throw familyError('family_access_denied', 403);
    const token = request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1];
    if (!token || !tokenPattern.test(token)) throw familyError('family_access_denied', 403);
    const reader = request.body?.getReader();
    if (!reader) throw familyError('family_input_invalid');
    let size = 0;
    const chunks = [];
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 16384) { await reader.cancel(); throw familyError('family_input_too_large', 413); }
      chunks.push(value);
    }
    let input;
    try { input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
    catch { throw familyError('family_input_invalid'); }
    return reply(withFamilyAccess(options, token, (store, binding) =>
      runFamilyOperation(store, dictionaryPath(store, binding.selection.dictionary), binding, input)));
  } catch (error) {
    if (error.code?.startsWith('family_')) return reply({ error: error.code, currentRevision: error.currentRevision }, error.status);
    return reply({ error: 'family_store_unavailable' }, 503);
  }
}
