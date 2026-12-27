import { AcpError, cancelled, digest, identifier, object, permissionOption, selected, textContent, Transcript } from './protocol.mjs';

const summaries = new Set(['plan', 'available_commands_update', 'current_mode_update', 'session_info_update', 'usage_update']);
export function administrative(update) {
  return summaries.has(update.sessionUpdate) || update.sessionUpdate === 'agent_thought_chunk';
}

const toolInfo = (previous = {}, update) => ({
  toolCallId: update.toolCallId,
  title: update.title ?? previous.title ?? null,
  kind: update.kind ?? previous.kind ?? null,
  rawInput: Object.hasOwn(update, 'rawInput') ? update.rawInput : previous.rawInput ?? null
});

export class AcpUpdates {
  constructor({history, text, turnId, phase, onUpdate}) {
    this.history = new Transcript(history);
    this.text = text;
    this.turnId = turnId;
    this.phase = phase;
    this.onUpdate = onUpdate;
    this.tools = new Map();
    this.requested = new Map();
    this.pendingPermissions = 0;
    this.signal = new AbortController();
    this.output = '';
    this.finalStart = 0;
    this.nextResponse = false;
    this.echo = '';
    this.echoDone = false;
    this.frames = 0;
    this.bytes = 0;
    if (text !== undefined) this.history.append('user', text);
  }

  measure(value) {
    this.bytes += Buffer.byteLength(JSON.stringify(value));
    const replay = this.text === undefined;
    if (++this.frames > (replay ? 100000 : 10000) || this.bytes > (replay ? 32 : 4) * 1024 * 1024)
      throw new AcpError('acp_update_limit');
  }

  endEcho() {
    if (this.echo && this.echo !== this.text) throw new AcpError('acp_unexpected_user_message');
    this.echoDone = true;
  }

  // Grok announces separate model responses around tool calls. Keep all
  // streamed text in history and use the last response for the completed item.
  responseCompleted() { this.nextResponse = true; }
  get finalText() { return this.output.slice(this.finalStart); }

  update(update) {
    const type = update.sessionUpdate;
    if (administrative(update)) return;
    if (type === 'user_message_chunk') {
      const chunk = textContent(update.content);
      if (this.text === undefined) this.history.append('user', chunk);
      else {
        this.echo += chunk;
        if (this.echoDone || !this.text.startsWith(this.echo)) throw new AcpError('acp_unexpected_user_message');
      }
      return;
    }
    this.endEcho();
    if (type === 'agent_message_chunk') {
      const chunk = textContent(update.content);
      this.history.append('assistant', chunk);
      if (this.text !== undefined) {
        if (this.nextResponse && chunk.length) {
          this.finalStart = this.output.length;
          this.nextResponse = false;
        }
        this.output += chunk;
        if (this.output.length > 512 * 1024) throw new AcpError('acp_output_limit');
        this.onUpdate?.({type: 'assistant_text', turnId: this.turnId, text: chunk});
      }
      return;
    }
    if (type !== 'tool_call' && type !== 'tool_call_update') throw new AcpError('acp_unknown_update');
    const id = update.toolCallId;
    if (!identifier(id)) throw new AcpError('acp_tool_identity_invalid');
    if (type === 'tool_call') this.history.tool(id, update.kind, update.rawInput);
    if (this.text === undefined) return;
    const info = toolInfo(this.tools.get(id), update);
    if (this.requested.has(id) && this.requested.get(id) !== digest(info)) throw new AcpError('acp_tool_changed');
    if (this.tools.size >= 256 && !this.tools.has(id)) throw new AcpError('acp_tool_limit');
    this.tools.set(id, info);
  }

  async permission(params, client) {
    this.measure(params);
    const reject = () => selected(permissionOption(params.options, 'reject_once'));
    const allow = permissionOption(params.options, 'allow_once');
    const id = params.toolCall?.toolCallId;
    if (this.signal.signal.aborted) return cancelled();
    if (!identifier(id) || !allow || !client.approve || !client.describeNativeTool) return reject();
    if (this.requested.has(id) || this.requested.size >= 128) return reject();
    const previous = this.tools.get(id);
    const info = toolInfo(previous, params.toolCall);
    if (previous && ['title', 'kind', 'rawInput'].some(key => previous[key] !== null && digest(previous[key]) !== digest(info[key])))
      return reject();
    const signature = digest(info);
    this.requested.set(id, signature);
    this.tools.set(id, info);
    const {chatId, segmentId, identity} = client.instance;
    const scope = {chatId, segmentId, profileId: identity.profileId, accountId: identity.accountId,
      modelId: identity.modelId, sessionId: client.sessionId, turnId: this.turnId, phase: this.phase, toolCallId: id};
    // ACP has no portable builtin-tool ACL. A pinned host profile must recognize
    // the exact action and inputs before it can even be presented for approval.
    const action = client.describeNativeTool(structuredClone(info), {...scope});
    if (!action || !['command_approval', 'file_change_approval'].includes(action.kind) ||
        !object(action.presentation) || typeof action.reason !== 'string') return reject();
    const operationId = digest([scope, signature, action.kind, action.presentation]);
    client.journal.recordPermission(this.turnId, operationId);
    this.pendingPermissions++;
    const {signal} = this.signal;
    let abort;
    const stopped = new Promise(resolve => { abort = () => resolve({decision: 'cancel'}); });
    signal.addEventListener('abort', abort, {once: true});
    try {
      const approval = client.approve({operationId, kind: action.kind, reason: action.reason,
        presentation: {...action.presentation, acp: scope}}, signal);
      const response = await Promise.race([approval, stopped]);
      if (signal.aborted || client.active !== this) return cancelled();
      return response?.decision === 'accept' ? selected(allow) : response?.decision === 'cancel' ? cancelled() : reject();
    } catch { return this.signal.signal.aborted ? cancelled() : reject(); }
    finally { signal.removeEventListener('abort', abort); this.pendingPermissions--; }
  }
}
