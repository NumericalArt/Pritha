import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { ExecutionCoordinator } from '../execution-coordinator.mjs';
import { processSnapshot, processTreeExited } from '../../neuraldeep/process-snapshot.mjs';
import { resolvePrithaRoot, resolvePrithaStateRoot, resolvePrithaStatePathFrom } from '../paths.mjs';
import { privateStateFile } from '../private-state-path.mjs';
import { AcpError, digest, emptyHistory, identifier } from './protocol.mjs';
import { cleanExitedRun } from './runtime-home.mjs';

export const handoffRequired = reason => new AcpError('acp_handoff_required', {
  reason, choices: ['new_segment_with_selected_context', 'return_to_previous_segment']
});
const sessionKey = (chat, segment) => 'acp-session:' + digest([chat, segment]);
const turnKey = (session, turn) => session + ':turn:' + digest(turn);

/** Recovery inspection works even with the executable removed. Host approval
 * IDs locate independent tool evidence; they never certify a command result. */
export function readAcpTurn({root: selection, stateRoot: stateSelection, chatId, segmentId, turnId}) {
  if (![chatId, segmentId, turnId].every(identifier)) throw new AcpError('acp_identity_invalid');
  const root = resolvePrithaRoot({root: selection});
  const stateRoot = resolvePrithaStateRoot({root, stateRoot: stateSelection});
  const directory = resolvePrithaStatePathFrom({root, stateRoot}, 'private', 'task-chat-acp', 'journal');
  const file = privateStateFile(stateRoot, path.join(directory, 'execution.sqlite'), {createDirectory: false});
  if (!file || !existsSync(file)) return null;
  const db = new ExecutionCoordinator({stateRoot, directory});
  try {
    const key = sessionKey(chatId, segmentId);
    const turn = db.getIntent(turnKey(key, turnId));
    if (!turn) return null;
    if (turn.state === 'completed') return {state: 'completed', result: turn.result};
    return {state: 'awaiting_receipt', turnId, sessionId: db.getIntent(key).nativeId, phase: turn.phase,
      processTreeExited: turn.processTreeExited === true, approvalOperationIds: turn.operationIds};
  } finally { db.close(); }
}

export class AcpJournal {
  constructor(instance) {
    const {stateRoot, directory, chatId, segmentId, identity} = instance;
    this.db = new ExecutionCoordinator({stateRoot, directory: path.join(directory, 'journal')});
    this.key = sessionKey(chatId, segmentId);
    try {
      this.db.reserveIntent(this.key, digest(identity), {
        kind: 'acp-session', chatId, history: emptyHistory, activeTurn: null
      });
      const owner = randomUUID();
      const claim = () => this.db.claim([this.key], owner, {kind: 'acp-session', detail: {sessionKey: this.key, gatedLaunch: 1}});
      this.lease = claim();
      if (!this.lease && this.releaseExitedOwner()) {
        this.lease = claim();
        if (this.lease) this.recordExit();
      }
      const session = this.session;
      if (!this.lease) {
        if (session.activeTurn) throw this.uncertain(session.activeTurn);
        throw new AcpError('acp_session_busy');
      }
      cleanExitedRun(instance, this);
      // A settled receipt is written before releasing its slot. Recover only this
      // known commit window; an open slot without a receipt survives every retry.
      if (session.activeTurn) {
        const turn = this.db.getIntent(this.turnKey(session.activeTurn));
        if (turn?.state !== 'completed') throw this.uncertain(session.activeTurn);
        this.releaseTurn(turn);
      }
    } catch (error) {
      this.close();
      if (error.code === 'idempotency_conflict') throw new AcpError('acp_segment_identity_changed');
      throw error;
    }
  }

  get session() { return this.db.getIntent(this.key); }
  turnKey(id) { return turnKey(this.key, id); }

  releaseExitedOwner() {
    const held = this.db.claims().find(row => row.kind === 'acp-session' && row.detail.sessionKey === this.key);
    if (!held || held.pid === process.pid || held.detail.gatedLaunch !== 1) return false;
    const snapshot = processSnapshot();
    if (snapshot.some(row => row.pid === held.pid && !row.state.startsWith('Z'))) return false;
    const proof = this.session.processProof;
    // The supervisor cannot start the agent before checkpoint() returns. A
    // missing checkpoint for this generation means no dispatch was authorized.
    if (proof?.generation === held.generation && !processTreeExited(proof.evidence, snapshot)) return false;
    return this.db.reconcileRelease(held.owner, held.generation) === 1;
  }

  checkpoint(evidence) {
    const hash = digest(evidence);
    if (hash === this.lastProof) return;
    this.patchSession({processProof: {generation: this.lease.generation, evidence}});
    this.lastProof = hash;
  }

  uncertain(turnId) {
    const turn = this.db.getIntent(this.turnKey(turnId));
    return new AcpError('acp_reconciliation_required', {
      turnId, operationIds: turn?.operationIds ?? []
    });
  }

  patchSession(patch) {
    this.lease.assertOwned();
    return this.db.updateIntent(this.key, patch, this.session.revision);
  }

  begin(turnId, phase, text) {
    this.lease.assertOwned();
    const key = this.turnKey(turnId);
    const attempt = this.db.reserveIntent(key, digest([phase, text]), {
      kind: 'acp-turn', chatId: this.session.chatId, turnId, phase, operationIds: []
    }, {guard: (_turn, scope) => {
      const session = scope.getIntent(this.key);
      if (session.activeTurn) throw this.uncertain(session.activeTurn);
      scope.updateIntent(this.key, {activeTurn: turnId}, session.revision);
    }});
    if (attempt.created) return null;
    if (attempt.intent.state === 'completed') return attempt.intent.result;
    throw this.uncertain(turnId);
  }

  recordPermission(turnId, operationId) {
    this.lease.assertOwned();
    const key = this.turnKey(turnId);
    const turn = this.db.getIntent(key);
    if (turn.state !== 'reserved' || this.session.activeTurn !== turnId || turn.operationIds.includes(operationId))
      throw new AcpError('acp_permission_changed');
    this.db.updateIntent(key, {operationIds: [...turn.operationIds, operationId]}, turn.revision);
  }

  finish(turnId, result, history) {
    this.lease.assertOwned();
    const key = this.turnKey(turnId);
    const turn = this.db.getIntent(key);
    if (this.session.activeTurn !== turnId || turn.state !== 'reserved') throw this.uncertain(turnId);
    const saved = this.db.updateIntent(key, {state: 'completed', result, history}, turn.revision);
    this.releaseTurn(saved);
  }

  releaseTurn(turn) { this.patchSession({activeTurn: null, history: turn.history}); }

  recordExit() {
    const active = this.session.activeTurn;
    if (!active) return;
    const key = this.turnKey(active);
    const turn = this.db.getIntent(key);
    if (turn.state === 'reserved') this.db.updateIntent(key, {processTreeExited: true}, turn.revision);
  }

  close(exitConfirmed = true) {
    try { if (exitConfirmed) this.lease?.release(); }
    finally { this.db.close(); }
  }
}
