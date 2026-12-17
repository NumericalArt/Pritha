import { reviewFamilyGrant, revokeFamilyConnection } from './access.mjs';
import { rebuildFamilyIndex } from './host.mjs';
import { listFamilyDictionaries } from './storage.mjs';
import { agentIdPattern, familyError } from './policy.mjs';

export function familyMemoryCli(context, options) {
  const [action] = options._;
  if (action === 'list') return { dictionaries: listFamilyDictionaries(context) };
  if (action === 'rebuild') return rebuildFamilyIndex(context, options.dictionary);
  if (typeof options.agent !== 'string' || !agentIdPattern.test(options.agent)) throw familyError('family_agent_id_required');
  if (action === 'grant') {
    if (options.yes === true && !/^[a-f0-9]{64}$/.test(options['contract-sha256'] || '')) throw familyError('family_reviewed_hash_required');
    return reviewFamilyGrant(context, options.agent, options.yes === true ? options['contract-sha256'] : undefined);
  }
  if (action === 'revoke' && options.yes === true) {
    revokeFamilyConnection(context, options.agent, true);
    return { agentId: options.agent, revoked: true };
  }
  throw familyError('family_command_invalid');
}
