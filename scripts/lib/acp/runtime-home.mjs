import { existsSync, lstatSync, mkdtempSync, realpathSync, renameSync, rmdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { privateStateDirectory } from '../private-state-path.mjs';
import { createProviderTemporaryDirectory } from '../provider-process-environment.mjs';
import { AcpError } from './protocol.mjs';

const sameDirectory = (file, identity) => {
  const stat = lstatSync(file, {bigint: true});
  return stat.isDirectory() && String(stat.dev) === identity.device && String(stat.ino) === identity.inode;
};
const identity = directory => {
  const stat = lstatSync(directory, {bigint: true});
  return {device: String(stat.dev), inode: String(stat.ino)};
};

// A checkout used as both the workspace and the state root denies all of its
// .private subtree in Seatbelt. Move only this agent's home out for the run.
// A same-volume rename preserves SQLite stores and never follows child links.
export function prepareRuntimeHome(instance, journal) {
  const {home, stateRoot, identity: {cwd}} = instance;
  privateStateDirectory(stateRoot, home);
  if (!home.startsWith(cwd + path.sep)) return home;
  const temporary = realpathSync(process.platform === 'darwin' ? '/tmp' : tmpdir());
  const sameVolume = statSync(temporary).dev === statSync(home).dev;
  const stage = sameVolume && temporary !== cwd && !temporary.startsWith(cwd + path.sep)
    ? createProviderTemporaryDirectory({provider: 'acp', stateRoot, temporaryRoot: temporary})
    : mkdtempSync(path.join(path.dirname(cwd), '.pritha-acp-home-'));
  const target = path.join(stage, 'home');
  try {
    journal.patchSession({homeTransfer: {stage, parent: identity(stage), home: identity(home)}});
    renameSync(home, target);
  } catch (error) {
    // Before the move the original is intact. Keep any recorded transfer for
    // restart recovery; removal is limited to this empty, host-created directory.
    if (!existsSync(target)) rmdirSync(stage);
    throw error;
  }
  return target;
}

// Run only while holding this segment's lease and after proof of process exit.
export function restoreRuntimeHome(instance, journal) {
  const transfer = journal.session.homeTransfer;
  if (!transfer) return;
  const {stage} = transfer;
  const staged = path.join(stage, 'home');
  const present = existsSync(stage);
  if (present && !sameDirectory(stage, transfer.parent)) throw new AcpError('acp_home_recovery_required');
  if (existsSync(instance.home)) {
    if (!sameDirectory(instance.home, transfer.home) || existsSync(staged)) throw new AcpError('acp_home_recovery_required');
  } else {
    if (!present || !existsSync(staged) || !sameDirectory(staged, transfer.home)) throw new AcpError('acp_home_recovery_required');
    renameSync(staged, instance.home);
  }
  if (present) rmdirSync(stage);
  journal.patchSession({homeTransfer: null});
}

export function checkpointRunFiles(journal, temporary, planPath) {
  journal.patchSession({runFiles: {temporary, planPath, directoryIdentity: identity(temporary)}});
}

export function cleanExitedRun(instance, journal) {
  restoreRuntimeHome(instance, journal);
  const files = journal.session.runFiles;
  if (!files) return;
  if (existsSync(files.temporary)) {
    if (!sameDirectory(files.temporary, files.directoryIdentity)) throw new AcpError('acp_scratch_identity_changed');
    rmSync(files.temporary, {recursive: true});
  }
  rmSync(files.planPath, {force: true});
  journal.patchSession({runFiles: null});
}
