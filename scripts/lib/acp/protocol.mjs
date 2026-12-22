import { createHash } from 'node:crypto';

export class AcpError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.name = 'AcpError';
    this.code = code;
    Object.assign(this, details);
  }
}

export const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const identifier = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value);
export const digest = value => createHash('sha256').update(JSON.stringify(value, (_key, item) =>
  object(item) ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item)).digest('hex');
export const emptyHistory = Object.freeze({prefix: digest(['acp-transcript', 1]), role: null, tail: ''});

// The digest covers public text and tool identities in order. Chunk boundaries,
// private thoughts, progress and repeated status updates are transport details.
export class Transcript {
  constructor({prefix, role, tail} = emptyHistory) {
    this.prefix = prefix;
    this.role = role;
    this.tail = tail;
  }

  append(role, text) {
    if (!text.length) return;
    if (role !== this.role) {
      this.endRole();
      this.role = role;
    }
    // Fixed-size blocks keep the cursor resumable even after an empty assistant
    // turn or a UTF-16 surrogate pair split across notifications.
    const joined = this.tail + text;
    let offset = 0;
    while (offset + 1024 <= joined.length) {
      this.prefix = digest([this.prefix, role, joined.slice(offset, offset + 1024)]);
      offset += 1024;
    }
    this.tail = joined.slice(offset);
  }

  tool(id, kind = null, input = null) {
    this.endRole();
    this.prefix = digest([this.prefix, 'tool', id, kind, input]);
  }

  endRole() {
    if (this.role) this.prefix = digest([this.prefix, this.role, this.tail, 'end']);
    this.role = null;
    this.tail = '';
  }

  cursor() { return {prefix: this.prefix, role: this.role, tail: this.tail}; }
}

export function textContent(block) {
  if (!object(block) || block.type !== 'text' || typeof block.text !== 'string')
    throw new AcpError('acp_unsupported_content');
  return block.text;
}

export const cancelled = () => ({outcome: {outcome: 'cancelled'}});

// An agent can offer persistent grants. The host can only return a uniquely
// identified single-use option and never interprets the human-readable label.
export function permissionOption(options, kind) {
  if (!Array.isArray(options) || !options.length || options.length > 16 ||
      options.some(item => !identifier(item?.optionId)) ||
      new Set(options.map(item => item.optionId)).size !== options.length) return null;
  const matches = options.filter(item => item.kind === kind);
  return matches.length === 1 ? matches[0].optionId : null;
}

export const selected = id => id ? {outcome: {outcome: 'selected', optionId: id}} : cancelled();
