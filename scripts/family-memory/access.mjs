import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { findCatalogAgent, readAgentCatalog, readCatalogArtifact } from '../agents-mother/identity.mjs';
import { parseFrontmatterData } from '../lib/frontmatter.mjs';
import { agentIdPattern, familyError, readFamilySelection, roles, tokenPattern } from './policy.mjs';
import { dictionaryOwner, dictionaryPath, digest, familyStorage, readPrivate, withFamilyLock, writePrivate } from './storage.mjs';
import { privateStateDirectory } from '../lib/private-state-path.mjs';

function grantPath(store, agentId) {
  if (typeof agentId !== 'string' || !agentIdPattern.test(agentId)) throw familyError('family_access_denied', 403);
  return path.join(store.directory, 'grants', digest(agentId) + '.json');
}

export function approvedFamilyContract(options, agentId, catalog) {
  if (typeof agentId !== 'string' || !agentIdPattern.test(agentId)) return null;
  const agent = findCatalogAgent(catalog ?? readAgentCatalog({ ...options, fresh: true }), agentId);
  if (agent?.identityStatus !== 'identified' || agent.agentId !== agentId || !agent.projectPath || !agent.contractSource) return null;
  const text = readCatalogArtifact(agent, agent.contractSource, options);
  if (parseFrontmatterData(text)?.status !== 'accepted') return null;
  const selection = readFamilySelection(text);
  if (!selection) return null;
  return { agentId, instanceKey: agent.instanceKey, projectPath: agent.projectPath, contractHash: digest(text), selection };
}

export function reviewFamilyGrant(options, agentId, approvedHash) {
  const store = familyStorage(options);
  function review() {
    const binding = approvedFamilyContract(options, agentId);
    if (!binding) throw familyError('family_contract_required', 403);
    const { selection, contractHash } = binding;
    const ownerFile = path.join(dictionaryPath(store, selection.dictionary), 'owner.json');
    let owner = readOwner(store, binding);
    if (!owner && selection.mode === 'reuse') throw familyError('family_dictionary_missing', 404);
    if (owner && selection.mode === 'create' && owner.agentId !== agentId) throw familyError('family_dictionary_exists', 409);
    const receipt = { agentId, contractHash, ...selection };
    if (approvedHash === undefined) return receipt;
    if (approvedHash !== contractHash) throw familyError('family_contract_changed', 409);
    if (!owner) {
      owner = { agentId, id: randomUUID(), dictionary: selection.dictionary, instanceKey: binding.instanceKey };
      writePrivate(store, ownerFile, JSON.stringify(owner));
    }
    const file = grantPath(store, agentId);
    const prior = JSON.parse(readPrivate(store, file));
    if (!sameBinding(prior, binding) || prior.dictionaryId !== owner.id) {
      writePrivate(store, file, JSON.stringify({ ...binding, dictionaryId: owner.id, tokenHashes: [] }));
    }
    return { ...receipt, granted: true };
  }
  return approvedHash === undefined ? review() : withFamilyLock(store, review);
}

function readOwner(store, binding) {
  return dictionaryOwner(store, binding.selection.dictionary, binding.instanceKey);
}

function sameBinding(grant, current) {
  return Boolean(grant && !grant.revoked && Array.isArray(grant.tokenHashes) && typeof grant.dictionaryId === 'string' && current
    && grant.agentId === current.agentId && grant.instanceKey === current.instanceKey
    && grant.projectPath === current.projectPath && grant.contractHash === current.contractHash);
}

/** Owner view. Project paths, contract hashes and connection tokens stay on the host. */
export function dictionaryAccess(options, store, dictionary, catalog) {
  const owner = readOwner(store, { instanceKey: catalog.instanceKey, selection: { dictionary } });
  if (!owner) throw familyError('family_dictionary_missing', 404);
  const contracts = new Map();
  const names = new Map();
  for (const agent of catalog.agents) {
    if (agent.identityStatus !== 'identified') continue;
    names.set(agent.agentId, agent.name);
    let binding;
    try { binding = approvedFamilyContract(options, agent.agentId, catalog); }
    catch (error) { if (error.code === 'family_selection_invalid') continue; throw error; }
    if (binding) contracts.set(agent.agentId, binding);
  }
  const access = new Map();
  const folder = privateStateDirectory(store.stateRoot, path.join(store.directory, 'grants'), { create: false });
  for (const file of folder ? fs.readdirSync(folder) : []) {
    if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
    const grant = JSON.parse(readPrivate(store, path.join(folder, file)));
    if (!grant || grant.instanceKey !== catalog.instanceKey || grant.selection?.dictionary !== dictionary
        || typeof grant.agentId !== 'string' || !agentIdPattern.test(grant.agentId) || !roles.includes(grant.selection.role)
        || file !== digest(grant.agentId) + '.json') continue;
    const current = contracts.get(grant.agentId);
    const active = sameBinding(grant, current) && current.selection.dictionary === dictionary && grant.dictionaryId === owner.id;
    const state = grant.revoked ? 'revoked' : active ? 'active' : 'stale';
    access.set(grant.agentId, { agent: grant.agentId, role: active ? current.selection.role : grant.selection.role, state });
  }
  for (const [agent, binding] of contracts) {
    if (binding.selection.dictionary === dictionary && !access.has(agent)) {
      access.set(agent, { agent, role: binding.selection.role, state: 'awaiting grant' });
    }
  }
  return [...access.values()].map(row => ({ ...row, name: names.get(row.agent) ?? row.agent }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.agent.localeCompare(b.agent));
}

export function issueFamilyConnection(options, agentId, projectPath, port) {
  const store = familyStorage(options);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw familyError('family_connection_invalid');
  return withFamilyLock(store, () => {
    const file = grantPath(store, agentId);
    const grant = JSON.parse(readPrivate(store, file));
    const current = approvedFamilyContract(options, agentId);
    if (!sameBinding(grant, current) || fs.realpathSync(projectPath) !== fs.realpathSync(current.projectPath)) {
      throw familyError('family_grant_required', 403);
    }
    if (readOwner(store, current)?.id !== grant.dictionaryId) throw familyError('family_grant_required', 403);
    // Managed Start is retryable. Its command can find a server already running
    // with an earlier connection. Only Stop or explicit revocation ends them all.
    if (grant.tokenHashes.length >= 32) throw familyError('family_connection_limit', 409);
    const token = 'sk-pritha-fm1-' + digest(agentId) + '-' + randomBytes(32).toString('hex');
    writePrivate(store, file, JSON.stringify({ ...grant, tokenHashes: [...grant.tokenHashes, digest(token)] }));
    return { PRITHA_FAMILY_MEMORY_URL: 'http://127.0.0.1:' + port + '/api/family-memory', PRITHA_FAMILY_MEMORY_TOKEN: token };
  });
}

export function hasFamilyGrant(options, agentId) {
  if (typeof agentId !== 'string' || !agentIdPattern.test(agentId)) return false;
  const store = familyStorage(options);
  const grant = JSON.parse(readPrivate(store, grantPath(store, agentId)));
  return Boolean(grant && !grant.revoked);
}

export function revokeFamilyConnection(options, agentId, removeGrant = false, expectedToken) {
  if (typeof agentId !== 'string' || !agentIdPattern.test(agentId)) return;
  const store = familyStorage(options);
  const file = grantPath(store, agentId);
  if (removeGrant ? !fs.existsSync(store.directory) : readPrivate(store, file) === null) return;
  withFamilyLock(store, () => {
    const grant = JSON.parse(readPrivate(store, file));
    if (!grant) return;
    const hashes = grant.tokenHashes || [];
    const failedHash = !removeGrant && expectedToken ? digest(expectedToken) : null;
    const tokenHashes = failedHash ? hashes.filter(hash => hash !== failedHash) : [];
    if (removeGrant || hashes.length !== tokenHashes.length) {
      writePrivate(store, file, JSON.stringify({ ...grant, revoked: removeGrant || Boolean(grant.revoked), tokenHashes }));
    }
  });
}

export function withFamilyAccess(options, token, action) {
  const match = tokenPattern.exec(typeof token === 'string' ? token : '');
  if (!match) throw familyError('family_access_denied', 403);
  const store = familyStorage(options);
  const file = path.join(store.directory, 'grants', match[1] + '.json');
  function authenticated() {
    const grant = JSON.parse(readPrivate(store, file));
    const supplied = Buffer.from(digest(token), 'hex');
    if (!grant || grant.revoked || digest(grant.agentId) !== match[1] || !Array.isArray(grant.tokenHashes)
      || !grant.tokenHashes.some(hash => /^[a-f0-9]{64}$/.test(hash) && timingSafeEqual(Buffer.from(hash, 'hex'), supplied))) {
      throw familyError('family_access_denied', 403);
    }
    return grant;
  }
  authenticated(); // Unknown callers cannot allocate state or take the host lock.
  return withFamilyLock(store, () => {
    const grant = authenticated();
    const current = approvedFamilyContract(options, grant.agentId);
    if (!sameBinding(grant, current)) throw familyError('family_access_denied', 403);
    if (readOwner(store, current)?.id !== grant.dictionaryId) throw familyError('family_access_denied', 403);
    return action(store, current);
  });
}
