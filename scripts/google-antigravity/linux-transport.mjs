import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {guestSsh,hostAlias} from './linux-control.mjs';
import {guestFailure} from './linux-installation.mjs';
import {listenProviderToolServer} from '../lib/provider-tool-server.mjs';

export function guestCommand({mode,segment='catalogue',proxy,mcp=0,expected='diagnostic'}){
  if(!['verify','status','login','catalogue','acp'].includes(mode) ||
      !(segment==='catalogue' || /^[a-f0-9]{64}$/.test(segment)) ||
      !(expected==='diagnostic' || /^[a-f0-9]{64}$/.test(expected)) || mode==='acp' && (expected==='diagnostic' || !mcp) ||
      (mode==='catalogue' || mode==='status' || mode==='login') && mcp!==0 ||
      !Number.isInteger(proxy) || proxy<1 || proxy>65535 || !Number.isInteger(mcp) || mcp<0 || mcp>65535 || mcp===proxy)
    throw guestFailure('google_linux_control_invalid');
  const nonce=randomBytes(16).toString('hex');
  const args=[mode==='login' && process.stdin.isTTY?'-tt':'-T'];
  for(const [name,port] of [['proxy',proxy],['mcp',mcp]])if(port)args.push('-R','/tmp/pritha-google-'+nonce+'-'+name+':127.0.0.1:'+port);
  args.push(hostAlias,['sudo','-n','/usr/bin/python3','-I','/usr/local/lib/pritha-google/worker.py',mode,segment,nonce,proxy,mcp,expected].join(' '));
  return args;
}
export async function runGuestCommand(p,options){
  const child=guestSsh(p,guestCommand(options),{stdio:options.stdio,signal:options.signal});
  const result=once(child,'close');
  options.onChild?.(child);
  const [code]=await result;
  if(code===77)throw guestFailure('google_account_unconfirmed');
  if(code!==0)throw guestFailure('google_linux_worker_failed');
}
export async function guestMetadata(p,mode,proxy,options={}) {
  let chunks=[],size=0;
  await runGuestCommand(p,{mode,proxy,...options,onChild:child=>{
    child.stdin.end(options.input?JSON.stringify(options.input)+'\n':undefined);child.stderr.resume();
    child.stdout.on('data',data=>{size+=data.length;if(size<=16384)chunks.push(data);});
  }});
  if(size>16384)throw guestFailure('google_linux_worker_failed');
  return JSON.parse(Buffer.concat(chunks).toString());
}
export async function verifyLinuxIsolation(p,proxy) {
  const challenge=randomUUID();
  const mcp=await listenProviderToolServer({hostTools:{definitions:[{name:'verify_channel',description:'Verify this private host channel.',inputSchema:{type:'object',properties:{}}}],
    call:async()=>({content:[{type:'text',text:challenge}]})}});
  try{return await guestMetadata(p,'verify',proxy,{mcp:mcp.port,input:{token:mcp.token,challenge}});}
  finally{await mcp.close();}
}
