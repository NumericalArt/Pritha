import { parseBoundedJson } from '../bounded-json.mjs';
import { AcpError, identifier, object } from './protocol.mjs';

const FRAME_BYTES = 512 * 1024;
const validId = id => Number.isSafeInteger(id) || identifier(id);
const decoder = new TextDecoder('utf-8', {fatal: true});

/** One bidirectional ACP connection over the pipes of one supervised process. */
export class AcpStdio {
  constructor(process, {notification, request, onClose, classifyError}) {
    this.process = process;
    this.notification = notification;
    this.handleRequest = request;
    this.onClose = onClose;
    this.classifyError = classifyError;
    this.nextId = 0;
    this.outgoing = new Map();
    this.incoming = new Set();
    this.fragments = [];
    this.bytes = 0;
    const {stdin, stdout, stderr} = process.child;
    stderr.resume();
    stdin.on('error', () => this.stop());
    stdout.on('error', () => this.stop());
    stdout.on('data', chunk => {
      try { this.read(chunk); }
      catch (error) { this.stop(error instanceof AcpError ? error : new AcpError('acp_invalid_frame')); }
    });
    stdout.once('end', () => this.stop(new AcpError(this.bytes ? 'acp_truncated_frame' : 'acp_disconnected')));
    process.completion.then(() => this.stop());
  }

  read(chunk) {
    for (let offset = 0; offset < chunk.length && !this.failure;) {
      const newline = chunk.indexOf(10, offset);
      const end = newline < 0 ? chunk.length : newline;
      const part = chunk.subarray(offset, end);
      this.bytes += part.length;
      if (this.bytes > FRAME_BYTES) throw new AcpError('acp_frame_too_large');
      if (part.length) this.fragments.push(part);
      if (newline < 0) return;
      const line = decoder.decode(Buffer.concat(this.fragments, this.bytes));
      this.fragments = [];
      this.bytes = 0;
      const frame = parseBoundedJson(line, {maxBytes: FRAME_BYTES, maxStringLength: FRAME_BYTES});
      this.receive(frame);
      offset = newline + 1;
    }
  }

  receive(frame) {
    if (!object(frame) || frame.jsonrpc !== '2.0') throw new AcpError('acp_invalid_frame');
    if (Object.hasOwn(frame, 'method')) {
      if (!identifier(frame.method) || !object(frame.params) || 'result' in frame || 'error' in frame)
        throw new AcpError('acp_invalid_request');
      if (!('id' in frame)) return this.notification(frame.method, frame.params);
      if (!validId(frame.id) || this.incoming.has(frame.id) || this.incoming.size >= 16)
        throw new AcpError('acp_invalid_request');
      this.incoming.add(frame.id);
      // A permission question must not block reading cancellation or session updates.
      void this.reply(frame);
      return;
    }
    const pending = this.outgoing.get(frame.id);
    if (!pending || ('result' in frame) === ('error' in frame)) throw new AcpError('acp_invalid_response');
    if ('error' in frame && (!object(frame.error) || !Number.isSafeInteger(frame.error.code)))
      throw new AcpError('acp_invalid_response');
    if ('result' in frame && !object(frame.result)) throw new AcpError('acp_invalid_response');
    this.outgoing.delete(frame.id);
    clearTimeout(pending.timer);
    if (frame.error) pending.reject(new AcpError(this.classifyError?.(pending.method,frame.error) || 'acp_remote_error', {rpcCode: frame.error.code}));
    else pending.resolve(frame.result);
  }

  async reply({method, id, params}) {
    try {
      if (method !== 'session/request_permission') {
        this.write({id, error: {code: -32601, message: 'Client method unavailable'}});
      } else {
        const result = await this.handleRequest(params);
        if (!this.failure) this.write({id, result});
      }
    } catch (error) {
      this.stop(error instanceof AcpError ? error : new AcpError('acp_request_failed'));
    } finally { this.incoming.delete(id); }
  }

  write(fields) {
    if (this.failure) throw this.failure;
    const frame = JSON.stringify({jsonrpc: '2.0', ...fields}) + '\n';
    const input = this.process.child.stdin;
    if (Buffer.byteLength(frame) > FRAME_BYTES || input.writableLength > FRAME_BYTES * 2)
      throw new AcpError('acp_write_limit');
    if (!input.writable) throw new AcpError('acp_disconnected');
    input.write(frame);
  }

  request(method, params, timeoutMs) {
    if (this.failure) return Promise.reject(this.failure);
    if (this.outgoing.size >= 16) return Promise.reject(new AcpError('acp_request_limit'));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.stop(new AcpError('acp_timeout')), timeoutMs);
      this.outgoing.set(id, {method, resolve, reject, timer});
      try { this.write({id, method, params}); }
      catch (error) { this.stop(error); }
    });
  }

  stop(error = new AcpError('acp_disconnected')) {
    if (this.failure) return;
    this.failure = error;
    for (const {timer, reject} of this.outgoing.values()) { clearTimeout(timer); reject(error); }
    this.outgoing.clear();
    this.fragments = [];
    this.process.stop();
    this.onClose();
  }
}
