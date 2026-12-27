import { AcpJournal, handoffRequired } from './journal.mjs';
import { acpInstance, launchAcp } from './process.mjs';
import { AcpError, cancelled, digest, identifier, object } from './protocol.mjs';
import { AcpStdio } from './stdio.mjs';
import { AcpUpdates, administrative } from './updates.mjs';
import { cleanExitedRun } from './runtime-home.mjs';
export { readAcpTurn } from './journal.mjs';

const stopReasons = new Set(['end_turn', 'max_tokens', 'max_turn_requests', 'refusal', 'cancelled']);
const deadline = (value, fallback) => {
  const ms = value ?? fallback;
  if (!Number.isSafeInteger(ms) || ms < 1 || ms > 600000) throw new AcpError('acp_deadline_invalid');
  return ms;
};

function modelOption(config) {
  const matches = Array.isArray(config) ? config.filter(item => item?.category === 'model' && item.type === 'select') : [];
  return matches.length === 1 ? matches[0] : null;
}

class AcpSession {
  constructor(instance, journal, process, options, timeouts) {
    this.instance = instance;
    this.journal = journal;
    this.process = process;
    this.approve = options.approve;
    this.onUpdate = options.onUpdate;
    this.expectedSessionId = options.expectedSessionId;
    this.inspectAgent = options.inspectAgent;
    this.inspectOptions = options.inspectOptions;
    this.sessionModelOptions = options.profile.sessionModelOptions;
    this.providerNotice = options.profile.providerNotice;
    this.normalizeToolId = options.profile.normalizeToolId;
    this.describeNativeTool = options.profile.describeNativeTool;
    this.timeouts = timeouts;
    this.wire = new AcpStdio(process, {
      classifyError: options.profile.classifyError,
      notification: (method, params) => this.notification(method, params),
      request: params => params.sessionId === this.sessionId && this.active ?
        this.active.permission({...params, toolCall: this.normalizeTool(params.toolCall)}, this) : cancelled(),
      onClose: () => this.active?.signal.abort()
    });
    this.done = process.completion.then(async result => {
      try { await this.settingUp; } catch { /* setup reports its own failure */ }
      try { await this.inFlight; } catch { /* The caller receives the original turn error. */ }
      try {
        if (result.processTreeExited) {
          this.journal.recordExit();
          cleanExitedRun(instance, journal);
        }
      }
      finally { this.journal.close(result.processTreeExited); }
      return result;
    });
    this.done.catch(() => {}); // close() reports cleanup failure, including after a spontaneous disconnect.
  }

  call(method, params) { return this.wire.request(method, params, this.timeouts.setup); }

  normalizeTool(value) {
    return this.normalizeToolId && object(value) && Object.hasOwn(value, 'toolCallId')
      ? {...value, toolCallId: this.normalizeToolId(value.toolCallId)} : value;
  }

  async setup() {
    const init = await this.call('initialize', {protocolVersion: 1, clientCapabilities: {},
      clientInfo: {name: 'pritha-task-chat', version: '1'}});
    if (init.protocolVersion !== 1 || !object(init.agentCapabilities)) throw new AcpError('acp_version_unsupported');
    this.capabilities = init.agentCapabilities;
    this.inspectAgent?.(init);
    const {identity, servers} = this.instance;
    if (servers.length && this.capabilities.mcpCapabilities?.http !== true) throw new AcpError('acp_http_mcp_unavailable');
    const saved = this.journal.session;
    if (this.expectedSessionId && saved.nativeId !== this.expectedSessionId)
      throw handoffRequired('session_identity_unavailable');
    const params = {cwd: identity.isolation==='google-linux'?'/workspace':this.instance.peerCwd ?? identity.cwd, mcpServers: servers};
    if (saved.nativeId) {
      this.sessionId = params.sessionId = saved.nativeId;
      if (object(this.capabilities.sessionCapabilities?.resume)) this.restoration = 'resume';
      else if (this.capabilities.loadSession === true) {
        this.restoration = 'load';
        this.replay = new AcpUpdates({});
      } else throw handoffRequired('restore_unsupported');
    } else {
      if (saved.state === 'creating') throw handoffRequired('session_creation_unconfirmed');
      this.restoration = 'new';
      this.journal.patchSession({state: 'creating'});
    }

    let result;
    try { result = await this.call('session/' + this.restoration, params); }
    catch (error) {
      if (saved.nativeId && error.rpcCode === -32002) throw handoffRequired('session_unavailable');
      throw error;
    }
    if (saved.nativeId && 'sessionId' in result && result.sessionId !== saved.nativeId) throw new AcpError('acp_session_changed');
    if (!saved.nativeId) {
      if (!identifier(result.sessionId)) throw new AcpError('acp_session_identity_invalid');
      if (this.provisionalId && this.provisionalId !== result.sessionId) throw new AcpError('acp_session_changed');
      this.sessionId = result.sessionId;
      this.journal.patchSession({state: 'ready', nativeId: this.sessionId});
    }
    if (this.replay && digest(this.replay.history.cursor()) !== digest(saved.history)) throw new AcpError('acp_history_mismatch');
    this.replay = null;
    let config=result.configOptions ?? this.config;
    if(this.sessionModelOptions)config=this.sessionModelOptions(result,config);
    this.inspectOptions?.(config);
    if (identity.modelId) {
      await this.pinModel(config);
      if(this.reportedModel && this.reportedModel!==identity.modelValue)throw new AcpError('acp_model_changed');
    }
    this.ready = true;
  }

  async pinModel(config) {
    const expected = this.instance.identity.modelValue;
    const option = modelOption(config);
    if (!option || !identifier(option.id)) throw new AcpError('acp_model_unconfirmed');
    if (option.currentValue === expected && (!this.config || modelOption(this.config)?.currentValue === expected)) return;
    const values = (option.options ?? []).flatMap(item => Array.isArray(item?.options) ? item.options : [item]);
    if (!values.some(item => item?.value === expected)) throw new AcpError('acp_model_unavailable');
    this.config = undefined;
    const result = await this.call('session/set_config_option', {sessionId: this.sessionId, configId: option.id, value: expected});
    if (modelOption(result.configOptions)?.currentValue !== expected || (this.config && modelOption(this.config)?.currentValue !== expected))
      throw new AcpError('acp_model_unconfirmed');
  }

  notification(method, params) {
    const {sessionId, update} = params;
    if (method !== 'session/update') {
      const notice = this.providerNotice?.(method, params);
      if (!notice) throw new AcpError('acp_unexpected_notification');
      (this.active ?? this.replay)?.measure(params);
      if (notice.sessionId !== undefined) {
        if (!identifier(notice.sessionId)) throw new AcpError('acp_unexpected_notification');
        if (!this.sessionId && this.restoration === 'new') this.provisionalId ??= notice.sessionId;
        if (notice.sessionId !== (this.sessionId ?? this.provisionalId)) throw new AcpError('acp_session_changed');
      }
      if (notice.ended && !this.closing) throw new AcpError('acp_disconnected');
      if (notice.responseCompleted && this.active) this.active.responseCompleted();
      if (notice.modelId && this.ready && this.instance.identity.modelValue && notice.modelId !== this.instance.identity.modelValue)
        throw new AcpError('acp_model_changed');
      return;
    }
    if (!object(update) || !identifier(sessionId))
      throw new AcpError('acp_unexpected_notification');
    const nativeModelUpdate=update.sessionUpdate==='current_model_update' && this.sessionModelOptions;
    if (!this.sessionId && this.restoration === 'new' &&
        (administrative(update) || update.sessionUpdate === 'config_option_update' || nativeModelUpdate)) this.provisionalId ??= sessionId;
    if (sessionId !== (this.sessionId ?? this.provisionalId)) throw new AcpError('acp_unexpected_notification');
    const recipient = this.active ?? this.replay;
    recipient?.measure(update);
    if(nativeModelUpdate){
      if(!identifier(update.currentModelId))throw new AcpError('acp_model_unconfirmed');
      this.reportedModel=update.currentModelId;
      const expected=this.instance.identity.modelValue;
      if(this.ready && expected && this.reportedModel!==expected)throw new AcpError('acp_model_changed');
    }else if (update.sessionUpdate === 'config_option_update') {
      this.config = update.configOptions;
      const expected = this.instance.identity.modelValue;
      if (this.ready && expected && modelOption(this.config)?.currentValue !== expected) throw new AcpError('acp_model_changed');
    } else if (recipient) recipient.update(this.normalizeTool(update));
    else if (!administrative(update)) throw new AcpError('acp_unexpected_history');
  }

  async prompt({turnId, phase, text, signal}) {
    if (this.wire.failure) throw this.wire.failure;
    if (!this.ready || this.closing || this.inFlight) throw new AcpError('acp_session_busy');
    if (![turnId, phase].every(identifier) || typeof text !== 'string' || !text.trim() ||
        Buffer.byteLength(JSON.stringify(text)) > 256000) throw new AcpError('acp_prompt_invalid');
    if (signal?.aborted) throw new AcpError('acp_cancelled_before_send');
    const prior = this.journal.begin(turnId, phase, text);
    if (prior) return {...prior, replayed: true};
    this.inFlight = this.runTurn({turnId, phase, text, signal});
    try { return await this.inFlight; }
    finally { this.inFlight = null; }
  }

  async runTurn({turnId, phase, text, signal}) {
    const turn = new AcpUpdates({turnId, phase, text, history: this.journal.session.history, onUpdate: this.onUpdate});
    this.active = turn;
    const cancel = () => this.cancel();
    const timer = setTimeout(cancel, this.timeouts.turn);
    signal?.addEventListener('abort', cancel, {once: true});
    try {
      const result = await this.wire.request('session/prompt', {sessionId: this.sessionId, prompt: [{type: 'text', text}]},
        this.timeouts.turn + this.timeouts.grace + 100);
      if (this.wire.failure) throw this.wire.failure;
      if (!stopReasons.has(result.stopReason) || turn.pendingPermissions || this.wire.incoming.size ||
          ('sessionId' in result && result.sessionId !== this.sessionId)) throw new AcpError('acp_invalid_turn_end');
      turn.endEcho();
      const receipt = {sessionId: this.sessionId, turnId, stopReason: result.stopReason, text: turn.finalText};
      this.journal.finish(turnId, receipt, turn.history.cursor());
      return {...receipt, replayed: false};
    } catch (error) {
      const uncertain = this.journal.uncertain(turnId);
      uncertain.reason = error instanceof AcpError ? error.code : 'acp_turn_failed';
      this.wire.stop(error);
      throw uncertain;
    } finally {
      clearTimeout(timer);
      clearTimeout(this.cancelTimer);
      signal?.removeEventListener('abort', cancel);
      turn.signal.abort();
      this.active = null;
    }
  }

  cancel() {
    if (!this.active || this.active.signal.signal.aborted) return false;
    this.active.signal.abort();
    try { this.wire.write({method: 'session/cancel', params: {sessionId: this.sessionId}}); }
    catch (error) { this.wire.stop(error); }
    this.cancelTimer = setTimeout(() => this.wire.stop(new AcpError('acp_cancel_unconfirmed')), this.timeouts.grace);
    return true;
  }

  async close() {
    if (!this.closing) {
      this.closing = true;
      if (this.active) {
        this.cancel();
        try { await this.inFlight; } catch { /* The durable slot records uncertainty. */ }
      }
      if (this.ready && !this.wire.failure && object(this.capabilities.sessionCapabilities?.close)) {
        try { await this.call('session/close', {sessionId: this.sessionId}); }
        catch (error) { if (error.rpcCode !== -32002) this.closeError = error; }
      }
      this.wire.stop();
    }
    const result = await this.done;
    if (!result.processTreeExited) throw new AcpError('acp_exit_unconfirmed');
    if (this.closeError) throw this.closeError;
  }
}

/** Host entry point for one Task Chat segment, shared by pinned ACP profiles.
 * modelId is optional; when supplied it must be confirmed before a prompt.
 * approve accepts ProviderApprovalBroker.ask's request and an abort signal. */
export async function openAcpClient(options) {
  const timeouts = {setup: deadline(options.setupTimeoutMs, 15000), turn: deadline(options.turnTimeoutMs, 300000),
    grace: deadline(options.cancelGraceMs, 3000)};
  const instance = acpInstance(options);
  const journal = new AcpJournal(instance);
  let process;
  try { process = await launchAcp(instance, journal, options); }
  catch (error) { journal.close(error.processTreeExited !== false); throw error; }
  const client = new AcpSession(instance, journal, process, options, timeouts);
  try {
    client.settingUp = client.setup();
    await client.settingUp;
    if (client.wire.failure) throw client.wire.failure;
  } catch (error) {
    client.wire.stop();
    error.processTreeExited = (await client.done).processTreeExited === true;
    throw error;
  }
  return Object.freeze({sessionId: client.sessionId, restoration: client.restoration,
    prompt: input => client.prompt(input), cancel: () => client.cancel(), close: () => client.close()});
}
