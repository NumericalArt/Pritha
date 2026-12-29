import { readAgentCatalog } from '../agents-mother/identity.mjs';
import { dictionaryAccess } from './access.mjs';
import { getVersion, readJournal } from './journal.mjs';
import { familyError } from './policy.mjs';
import { dictionaryPath, familyStorage, listFamilyDictionaries, withFamilyLock } from './storage.mjs';

/** Read the same journal and grant bindings that children use. Never return private grant records. */
export function familyMemoryDashboard(scope, requested) {
  const dictionaries = listFamilyDictionaries(scope);
  const dictionary = requested ?? dictionaries[0] ?? null;
  if (dictionary === null) return { dictionaries, dictionary, entries: [], proposals: [], access: [] };
  if (!dictionaries.includes(dictionary)) throw familyError('family_dictionary_missing', 404);
  const store = familyStorage(scope);
  const catalog = readAgentCatalog({ ...scope, fresh: true });
  return withFamilyLock(store, () => {
    const access = dictionaryAccess(scope, store, dictionary, catalog);
    const journal = readJournal(store, dictionaryPath(store, dictionary));
    const entries = [...journal.history.keys()].sort().map(key => {
      const { revision, status, definition, source, author, recordedBy, recordedAt, reason, reviewBy } = getVersion(journal, { key });
      return { key, revision, status, definition, source, author, recordedBy, recordedAt, reason, reviewBy };
    });
    const proposals = [...journal.proposals.values()].map(({ id, key, baseRevision, definition, actor, source, reason }) =>
      ({ id, key, baseRevision, definition, author: actor, source, reason }));
    return { dictionaries, dictionary, entries, proposals, access };
  });
}
