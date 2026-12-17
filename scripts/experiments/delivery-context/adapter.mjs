import assert from 'node:assert/strict';
import {CodexAppServerConnection} from '../../agents-mother/execution-backends.mjs';

// Keep production code untouched. The executor checks Goal identity, budget, status and
// objective before it can call turn/start. The decorator also binds its edit to that thread.
export function withSecondMessage(connection, arm) {
  const request = connection.request.bind(connection);
  const state = {};
  connection.promptMeasurement = state;
  connection.request = async (method, params, timeout) => {
    if (method === 'turn/start') {
      const original = params.input[0].text, marker = '\nDelivery payload:\n';
      assert.ok(state.full?.endsWith(original) && original.includes(marker));
      const offset = original.indexOf(marker) + marker.length;
      const payload = JSON.parse(original.slice(offset));
      assert.equal(JSON.stringify(payload,null,2),original.slice(offset));
      const {trials,demo} = payload.approved_outcome;
      assert.ok(Array.isArray(trials) && Array.isArray(demo));
      const trimmed = arm === 'B' && state.active === params.threadId;
      if (trimmed) {
        delete payload.approved_outcome.trials;
        delete payload.approved_outcome.demo;
      }
      const sent = trimmed ? original.slice(0,offset) + JSON.stringify(payload,null,2) : original;
      state.sizes = {thread:Buffer.byteLength(state.full),original:Buffer.byteLength(original),sent:Buffer.byteLength(sent),trimmed};
      if (trimmed) params = {...params, input:[{...params.input[0],text:sent},...params.input.slice(1)]};
    }
    const result = await request(method,params,timeout);
    if (method === 'thread/start') { state.full = params.developerInstructions; state.active = null; }
    if (method === 'thread/goal/get') state.active = result.goal?.status === 'active' ? result.goal.threadId : null;
    return result;
  };
  return connection;
}

export class MeteredConnection extends CodexAppServerConnection {
  turns = new Set();
  usageByTurn = new Map();
  maxRequestInput = 0;
  toolsUsed = new Set();
  rerouted = false;
  async request(method, params, timeout) {
    if (method === 'thread/start') {
      params = {...params,modelProvider:'openai',allowProviderModelFallback:false,
        dynamicTools:[],selectedCapabilityRoots:[],
        config:{model_reasoning_effort:'high',model_reasoning_summary:'none',project_doc_max_bytes:0,
          web_search:'disabled','sandbox_workspace_write.network_access':false,'features.skip_host_skill_discovery':true,
          ...Object.fromEntries(['apps','plugins','hooks','memories','multi_agent','skill_search','computer_use','shell_snapshot'].map(x => ['features.' + x,false]))}};
    }
    const result = await super.request(method,params,timeout);
    if (method === 'thread/start') {
      this.owned = result.thread.id;
      this.settings = {model:result.model,provider:result.modelProvider,effort:result.reasoningEffort,tier:result.serviceTier ?? 'default',
        cli:result.thread.cliVersion, instructionSources:result.instructionSources?.length ?? 0};
    }
    // Let the executor receive and archive a created thread even on a settings mismatch.
    if (method === 'thread/goal/set' && params.status === 'paused' && params.objective) {
      const s = this.settings;
      assert.ok(s.model === this.expectedModel && s.provider === 'openai' && s.effort === 'high'
        && s.tier === 'default' && s.instructionSources === 0,'Unexpected native thread settings: ' + JSON.stringify(s));
    }
    return result;
  }
  dispatchNotification(message) {
    const {method,params = {}} = message;
    if (this.owned && params.threadId === this.owned) {
      if (method === 'model/rerouted') this.rerouted = true;
      if (method === 'turn/started' || method === 'turn/completed') this.turns.add(params.turn.id);
      if (method === 'item/started') this.toolsUsed.add(params.item.type);
      if (method === 'thread/tokenUsage/updated') {
        const {total,last} = params.tokenUsage;
        this.maxRequestInput = Math.max(this.maxRequestInput,last.inputTokens);
        this.usageByTurn.set(params.turnId,total);
      }
    }
    super.dispatchNotification(message);
  }
}
