import { createHash, randomUUID } from 'node:crypto';
import { ExecutionCoordinator } from './execution-coordinator.mjs';
import { isProviderConnectorId, isTaskChatTransport, TASK_TRANSPORTS } from './provider-profile.mjs';

export class ProviderRouteError extends Error {
  constructor(code, message, status = 409) { super(message); Object.assign(this, { code, status, retryable: false }); }
}

/** A creation receipt pins routing before dispatch, including an uncertain first response. */
export class ProviderThreadRouting {
  constructor(options) { this.options = options; this.coordinator = null; }
  get execution() { return this.coordinator ||= new ExecutionCoordinator(this.options); }
  resolve(input, choose) {
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(input?.clientThreadId || '')) throw new ProviderRouteError('invalid_client_thread_id', 'A stable client thread ID is required.', 400);
    if (input.connectorId !== undefined && !isProviderConnectorId(input.connectorId)) throw new ProviderRouteError('provider_profile_invalid', 'Choose a configured task provider.', 400);
    if (input.modelId !== undefined && (typeof input.modelId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/+\-]{0,199}$/.test(input.modelId))) throw new ProviderRouteError('provider_model_invalid', 'Choose a supported model.', 400);
    if(input.transport!==undefined && (typeof input.transport!=='string' || (input.connectorId && !isTaskChatTransport(input.connectorId,input.transport))))throw new ProviderRouteError('provider_transport_unavailable','Choose a supported transport for this connection.',422);
    const key = `provider-create:${input.clientThreadId}`;
    let receipt = this.execution.getIntent(key);
    if (!receipt) {
      const selected = choose();
      if (!isProviderConnectorId(selected?.connectorId)) throw new ProviderRouteError('provider_profile_invalid', 'Choose a configured task provider.', 400);
      const modelId = input.modelId ?? selected.modelId ?? null;
      const transport = input.transport ?? selected.transport ?? TASK_TRANSPORTS[selected.connectorId];
      if (!isTaskChatTransport(selected.connectorId, transport)) throw new ProviderRouteError('provider_transport_unavailable', 'Choose a supported transport for this connection.', 422);
      if (modelId !== null && (typeof modelId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/+\-]{0,199}$/.test(modelId))) throw new ProviderRouteError('provider_model_invalid', 'Choose a supported model.', 400);
      receipt = this.execution.reserveIntent(key, createHash('sha256').update(input.clientThreadId).digest('hex'), {
        kind: 'provider-create-route', connectorId: selected.connectorId, modelId, transport,
      }).intent;
    }
    if (!isProviderConnectorId(receipt.connectorId) || receipt.kind !== 'provider-create-route'
      || receipt.transport !== undefined && !isTaskChatTransport(receipt.connectorId,receipt.transport)
      || receipt.modelId !== null && (typeof receipt.modelId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/+\-]{0,199}$/.test(receipt.modelId))) throw new ProviderRouteError('provider_route_corrupt', 'The saved creation route needs recovery.', 503);
    const transport = receipt.transport ?? TASK_TRANSPORTS[receipt.connectorId];
    if ((input.connectorId !== undefined && input.connectorId !== receipt.connectorId)
      || (input.transport !== undefined && input.transport !== transport)
      || (input.modelId !== undefined && receipt.modelId !== null && input.modelId !== receipt.modelId)) {
      throw new ProviderRouteError('runtime_identity_mismatch', 'This request is already bound to its original provider, model and transport. Retry it there or start a new chat.');
    }
    return { connectorId: receipt.connectorId, modelId: receipt.modelId,
      ...(transport !== TASK_TRANSPORTS[receipt.connectorId] ? {transport} : {}) };
  }
  withBindings(keys, exclusive, work) {
    const lease = this.execution.claim(keys.map(key => 'conversation:' + key), randomUUID(), {
      kind: 'metadata', mode: exclusive ? 'write' : 'read',
    });
    if (!lease) throw new ProviderRouteError('conversation_route_busy', 'A session transition or request is in progress. Refresh the conversation and retry.');
    try {
      const result = work();
      if (result && typeof result.then === 'function') return Promise.resolve(result).finally(() => lease.release());
      lease.release();
      return result;
    } catch (error) { lease.release(); throw error; }
  }
  close() { this.coordinator?.close(); this.coordinator = null; }
}
