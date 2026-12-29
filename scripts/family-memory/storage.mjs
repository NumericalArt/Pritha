import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { resolvePrithaStatePathFrom, resolvePrithaStateRoot } from '../lib/paths.mjs';
import { privateStateDirectory, privateStateFile } from '../lib/private-state-path.mjs';
import { readBoundedRegularFile } from '../lib/safe-file-read.mjs';
import { atomicWriteFile, withFileLock } from '../lib/atomic-file.mjs';
import { agentInstanceKey } from '../agents-mother/identity.mjs';
import { agentIdPattern, dictionaryName, familyError } from './policy.mjs';

export const digest = value => createHash('sha256').update(value).digest('hex');
export function familyStorage(options) {
  const stateRoot = resolvePrithaStateRoot(options);
  const directory = resolvePrithaStatePathFrom({ ...options, stateRoot }, 'private', 'family-memory');
  return { stateRoot, directory };
}

export function readPrivate(store, file, maxBytes = 16384) {
  const target = privateStateFile(store.stateRoot, file, { createDirectory: false });
  if (!target || !fs.existsSync(target)) return null;
  return readBoundedRegularFile(target, { allowedRoots: [store.directory], maxBytes }).text;
}

export function writePrivate(store, file, text) {
  atomicWriteFile(privateStateFile(store.stateRoot, file), text);
  // Windows supports flushing the regular file, which atomicWriteFile already did.
  if (process.platform === 'win32') return;
  const fd = fs.openSync(path.dirname(file), 'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

// For the bounded local dictionary, one short host lock orders grants, journal
// commits and index snapshots across both CLI and HTTP processes.
export function withFamilyLock(store, action) {
  const lock = privateStateFile(store.stateRoot, path.join(store.directory, 'access'));
  try { return withFileLock(lock, action); }
  catch (error) {
    if (error.message.startsWith('File is locked by another operation:')) throw familyError('family_busy', 409);
    throw error;
  }
}

export function dictionaryPath(store, name) {
  if (typeof name !== 'string' || !dictionaryName.test(name)) throw familyError('family_selection_invalid');
  return path.join(store.directory, 'dictionaries', name);
}

export function dictionaryOwner(store, dictionary, instanceKey) {
  const directory = dictionaryPath(store, dictionary);
  const text = readPrivate(store, path.join(directory, 'owner.json'));
  if (text === null) {
    if (fs.existsSync(directory) && fs.readdirSync(directory).length) throw familyError('family_dictionary_invalid', 503);
    return null;
  }
  let owner;
  try { owner = JSON.parse(text); } catch { throw familyError('family_dictionary_invalid', 503); }
  if (!owner || !/^[a-f0-9-]{36}$/.test(owner.id) || typeof owner.agentId !== 'string' || !agentIdPattern.test(owner.agentId)
      || owner.dictionary !== dictionary || owner.instanceKey !== instanceKey) throw familyError('family_dictionary_invalid', 503);
  return owner;
}

export function listFamilyDictionaries(options) {
  const store = familyStorage(options);
  const parent = privateStateDirectory(store.stateRoot, path.join(store.directory, 'dictionaries'), { create: false });
  if (!parent) return [];
  const key = agentInstanceKey(store.stateRoot);
  return fs.readdirSync(parent, { withFileTypes: true })
    .filter(item => {
      if (!item.isDirectory() || !dictionaryName.test(item.name)) return false;
      try { return Boolean(dictionaryOwner(store, item.name, key)); }
      catch (error) { if (error.code === 'family_dictionary_invalid') return false; throw error; }
    })
    .map(item => item.name).sort();
}
