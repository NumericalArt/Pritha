#!/usr/bin/env node
import { loadPrithaRuntimeEnv } from './lib/env.mjs';
import { resolvePrithaStatePathFrom } from './lib/paths.mjs';
import { TaskConversations } from './lib/task-conversations.mjs';

const [action = 'status', ...flags] = process.argv.slice(2);
const usage = 'Usage: node scripts/task-chat-switches.mjs status | pause --yes | resume --yes';
if (action === '--help') console.log(usage);
else {
  let ledger;
  try {
    const read = action === 'status' && flags.length === 0;
    if (!read && (!['pause', 'resume'].includes(action) || flags.length !== 1 || flags[0] !== '--yes')) throw Error(usage);
    const instance = loadPrithaRuntimeEnv({pathOnly:true});
    const file = resolvePrithaStatePathFrom(instance, 'private', 'task-chat', 'conversations', 'history.sqlite');
    ledger = new TaskConversations({stateRoot:instance.stateRoot, file});
    console.log(JSON.stringify(read ? ledger.switchAdmissionStatus() : ledger.setSwitchAdmission(action === 'resume')));
  } catch (error) {
    console.error(error.code || error.message);
    process.exitCode = 1;
  } finally { ledger?.close(); }
}
