// Runs in the per-segment sandbox. Metadata stays on the host side of ACP.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {homedir} from 'node:os';
import {inspectGoogleAccount} from './account.mjs';

const [command,account]=process.argv.slice(2);
if (account!=='catalogue') {
  const current=await inspectGoogleAccount(command,homedir(),process.env);
  if (!current.identity || current.identity!==account) process.exit(77);
}
const child=spawn(command,['acp','--process-per-session','--sandbox','--disable-telemetry','--include-default-customizations=false'],
  {env:process.env,stdio:'inherit'});
const [code]=await once(child,'close');
process.exitCode=code ?? 1;
