import fs from 'node:fs';
import path from 'node:path';
import { containsHighRiskInstruction, redactFilesystemPaths } from '../lib/redaction.mjs';
import { privateStateDirectory } from '../lib/private-state-path.mjs';
import { familyError } from './policy.mjs';
import { digest, readPrivate, writePrivate } from './storage.mjs';
import { searchDefinitions } from './search.mjs';

const fields = {
  search: ['query', 'match'], get: ['key', 'revision', 'observedSource', 'observedSha256'], proposals: ['after'],
  propose: ['key', 'baseRevision', 'definition', 'source', 'reason', 'sourceSha256', 'reviewBy', 'requestId'],
  publish: ['proposalId', 'requestId'], withdraw: ['key', 'baseRevision', 'requestId'],
};
const keyPattern = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*$/;
const integer = value => Number.isSafeInteger(value) && value >= 0;
const invalid = () => { throw familyError('family_input_invalid'); };
const conflict = revision => { throw familyError('family_revision_conflict', 409, revision); };
const bounded = (value, limit) => typeof value === 'string' && value.trim().length > 0 && value.length <= limit;
const sourceId = value => bounded(value, 120) && /^[a-zA-Z][a-zA-Z0-9._-]*$/.test(value);
const sha256 = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

function validate(input, role, paths) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.action !== 'string' || !Object.hasOwn(fields, input.action)) invalid();
  const { action } = input;
  if (!['get', 'search'].includes(action) && role === 'reader'
      || ['publish', 'withdraw'].includes(action) && role !== 'curator') throw familyError('family_access_denied', 403);
  if (Object.keys(input).some(k => k !== 'action' && !fields[action].includes(k))) invalid();
  if (fields[action].includes('key') && (!bounded(input.key, 96) || !keyPattern.test(input.key))) invalid();
  if (fields[action].includes('requestId') && (!bounded(input.requestId, 96) || !/^[a-zA-Z0-9_-]{1,96}$/.test(input.requestId))) invalid();
  if (fields[action].includes('baseRevision') && !integer(input.baseRevision)) invalid();
  if (input.revision !== undefined && (!integer(input.revision) || !input.revision)) invalid();
  if (input.observedSource !== undefined || input.observedSha256 !== undefined) {
    if (!sourceId(input.observedSource) || !sha256(input.observedSha256)) invalid();
  }
  if (action === 'publish' && (!integer(input.proposalId) || !input.proposalId)) invalid();
  if (action === 'search' && !bounded(input.query, 240)) invalid();
  if (input.match !== undefined && !['all', 'any'].includes(input.match)) invalid();
  if (input.after !== undefined && !integer(input.after)) invalid();
  if (action === 'propose') {
    if (!bounded(input.definition, 2400) || /[\u0000-\u001f]/u.test(input.definition)
        || !sourceId(input.source)) invalid();
    if (input.reason !== undefined && (!bounded(input.reason, 600) || /[\u0000-\u001f]/u.test(input.reason))) invalid();
    if (input.sourceSha256 !== undefined && !sha256(input.sourceSha256)) invalid();
    if (input.reviewBy !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(input.reviewBy)
      || !Number.isFinite(Date.parse(input.reviewBy)) || new Date(input.reviewBy).toISOString().slice(0, 10) !== input.reviewBy)) invalid();
    const shared = [input.key, input.definition, input.source, input.reason ?? ''].join(' ');
    if (redactFilesystemPaths(shared, paths) !== shared || containsHighRiskInstruction(shared)) throw familyError('family_content_refused', 422);
  }
}

function receipt(event) {
  return event.action === 'propose'
    ? { proposalId: event.id, key: event.key, baseRevision: event.baseRevision, status: 'proposed' }
    : { key: event.key, revision: event.revision, status: event.action === 'publish' ? 'published' : 'withdrawn' };
}

function applyEvent(state, event) {
  state.receipts.set(event.actor + '/' + event.requestId, event);
  if (event.action === 'propose') {
    state.proposals.set(event.id, event);
    return;
  }
  const history = state.history.get(event.key) || [];
  if (event.revision !== history.length + 1) throw familyError('family_journal_invalid', 503);
  let version = { ...receipt(event), recordedBy: event.actor, recordedAt: event.at };
  if (event.action === 'publish') {
    const proposal = state.proposals.get(event.proposalId);
    if (!proposal || proposal.key !== event.key || proposal.baseRevision !== history.length) throw familyError('family_journal_invalid', 503);
    version = { ...version, author: proposal.actor, definition: proposal.definition, source: proposal.source, reviewBy: proposal.reviewBy };
    if (proposal.reason !== undefined) version.reason = proposal.reason;
    if (proposal.sourceSha256 !== undefined) version.sourceSha256 = proposal.sourceSha256;
    if (proposal.reason !== undefined || proposal.sourceSha256 !== undefined) version.previousRevision = proposal.baseRevision || null;
    state.proposals.delete(proposal.id);
  } else if (event.action !== 'withdraw') throw familyError('family_journal_invalid', 503);
  history.push(version);
  state.history.set(event.key, history);
}

export function readJournal(store, directory) {
  const state = { size: 0, receipts: new Map(), proposals: new Map(), history: new Map() };
  const events = privateStateDirectory(store.stateRoot, path.join(directory, 'events'), { create: false });
  if (!events) return state;
  const files = fs.readdirSync(events).filter(name => name.endsWith('.md')).sort();
  for (const name of files) {
    const id = ++state.size;
    if (name !== filename(id)) throw familyError('family_journal_invalid', 503);
    const text = readPrivate(store, path.join(events, name));
    const rows = /^---\nschema: family-memory-event-v1\nevent: ([^\n]+)\n---\n\n([\s\S]*)\n$/.exec(text);
    if (!rows) throw familyError('family_journal_invalid', 503);
    const event = JSON.parse(rows[1]);
    if (event.id !== id || !['propose', 'publish', 'withdraw'].includes(event.action)) throw familyError('family_journal_invalid', 503);
    if (event.action === 'propose') event.definition = rows[2];
    applyEvent(state, event);
  }
  return state;
}

const filename = id => String(id).padStart(10, '0') + '.md';
const expired = version => version.reviewBy && version.reviewBy < new Date().toISOString().slice(0, 10);
export function currentDefinitions(state) {
  return [...state.history.values()].map(history => history.at(-1))
    .filter(head => head.status === 'published' && !expired(head));
}

export function getVersion(state, input) {
  const history = state.history.get(input.key) || [];
  const currentRevision = history.length;
  const entry = history[(input.revision ?? currentRevision) - 1];
  if (!entry) throw familyError('family_not_found', 404);
  if (history.slice(entry.revision - 1).some(version => version.status === 'withdrawn')) {
    return { key: input.key, revision: entry.revision, currentRevision, status: 'withdrawn' };
  }
  const status = entry.revision < currentRevision ? 'superseded' : expired(entry) ? 'expired' : entry.status;
  const result = { ...entry, currentRevision, status };
  if (input.observedSource !== undefined) {
    if (entry.source !== input.observedSource) result.sourceCheck = 'different-source';
    else if (!entry.sourceSha256) result.sourceCheck = 'unversioned';
    else result.sourceCheck = entry.sourceSha256 === input.observedSha256 ? 'matches' : 'changed';
  } else if (entry.reason !== undefined || entry.sourceSha256 !== undefined) {
    result.sourceCheck = 'unchecked';
  }
  return result;
}

export function runFamilyOperation(store, directory, binding, input) {
  const { agentId, selection: { role, dictionary } } = binding;
  validate(input, role, { projectRoot: binding.projectPath, stateRoot: store.stateRoot });
  const state = readJournal(store, directory);
  if (input.action === 'get') return { dictionary, ...getVersion(state, input) };
  if (input.action === 'search') {
    const matches = searchDefinitions(store, directory, currentDefinitions(state), input.query, input.match);
    return { matches: matches.map(version => ({ dictionary, ...version })) };
  }
  if (input.action === 'proposals') {
    const visible = [...state.proposals.values()].filter(p => p.id > (input.after ?? 0) && (role === 'curator' || p.actor === agentId));
    const page = visible.slice(0, 20);
    return { proposals: page.map(p => ({ ...receipt(p), currentRevision: state.history.get(p.key)?.length ?? 0,
      author: p.actor, definition: p.definition, source: p.source, reason: p.reason, sourceSha256: p.sourceSha256, reviewBy: p.reviewBy })),
      nextAfter: visible.length > page.length ? page.at(-1).id : null };
  }
  const requestHash = digest(JSON.stringify(Object.keys(input).sort().map(key => [key, input[key]])));
  const prior = state.receipts.get(agentId + '/' + input.requestId);
  if (prior) {
    if (prior.requestHash !== requestHash) throw familyError('family_request_conflict', 409);
    return receipt(prior);
  }
  const event = { id: state.size + 1, action: input.action, actor: agentId, at: new Date().toISOString(), requestId: input.requestId, requestHash };
  const proposal = input.action === 'publish' ? state.proposals.get(input.proposalId) : null;
  if (input.action === 'publish' && !proposal) throw familyError('family_proposal_missing', 404);
  event.key = proposal?.key ?? input.key;
  const latest = state.history.get(event.key)?.at(-1);
  const baseRevision = proposal?.baseRevision ?? input.baseRevision;
  if (baseRevision !== (latest?.revision ?? 0)) conflict(latest?.revision ?? 0);
  if (input.action === 'propose') {
    Object.assign(event, { baseRevision, source: input.source, reviewBy: input.reviewBy,
      reason: input.reason?.trim(), sourceSha256: input.sourceSha256 });
  } else {
    if (input.action === 'withdraw' && latest?.status !== 'published') throw familyError('family_not_found', 404);
    Object.assign(event, { revision: baseRevision + 1, proposalId: proposal?.id });
  }
  const body = input.action === 'propose' ? input.definition.trim() : '';
  const markdown = '---\nschema: family-memory-event-v1\nevent: ' + JSON.stringify(event) + '\n---\n\n' + body + '\n';
  writePrivate(store, path.join(directory, 'events', filename(event.id)), markdown);
  return receipt(event);
}
