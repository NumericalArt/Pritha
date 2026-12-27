import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {inspectGrokAccount} from './account.mjs';

const [command,expected,model,...tools]=process.argv.slice(2);
try{
  if(expected!=='diagnostic' && (await inspectGrokAccount(command)).identity!==expected)process.exit(77);
  const args=['--no-auto-update','--no-memory','--no-subagents','--disable-web-search','--tools','AskUserQuestion'];
  if(model)args.push('--model',model);
  // Delegate only the current Pritha MCP tools. The host still approves and
  // executes each workspace command or edit under its own policy.
  for(const tool of tools){
    if(!/^mcp__pritha__[a-z_]{1,60}$/.test(tool))process.exit(77);
    args.push('--allow',tool);
  }
  const child=spawn(command,[...args,'agent','stdio'],{stdio:'inherit'});
  const [code]=await once(child,'close');
  process.exitCode=code??1;
}catch{process.exitCode=77;}
