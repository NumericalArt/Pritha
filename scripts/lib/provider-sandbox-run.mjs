// One sandbox manager per owned attempt: proxy state is never shared across chats.
import { constants,openSync,closeSync,fstatSync,readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const quote=value=>"'"+value.replaceAll("'","'\\''")+"'";
let manager;
try{
  if(process.argv.length!==3 || process.platform!=='darwin')throw new Error();
  const fd=openSync(process.argv[2],constants.O_RDONLY|constants.O_NOFOLLOW);
  let plan;
  try{
    const stat=fstatSync(fd);if(!stat.isFile() || stat.nlink!==1 || stat.size>256000 || stat.uid!==process.getuid() || (stat.mode&0o077)!==0)throw new Error();
    plan=JSON.parse(readFileSync(fd,'utf8'));
  }finally{closeSync(fd);}
  if(plan.version!==1 || !Array.isArray(plan.args) || typeof plan.command!=='string')throw new Error();
  process.chdir(plan.cwd); // srt anchors its glob and mandatory-deny rules here.
  const {SandboxManager}=await import(pathToFileURL(plan.dependency).href);manager=SandboxManager;
  await manager.initialize(plan.config,()=>false,false);
  if(!manager.isSandboxingEnabled())throw new Error();
  const privateTmp=['codex','google-acp','grok-acp','omlx-metal'].includes(plan.runtime);
  if(privateTmp && (typeof plan.temporary!=='string' || !plan.temporary.startsWith('/') || plan.temporary.includes('\0')))throw new Error();
  const command=[...(privateTmp?['/usr/bin/env','TMPDIR='+plan.temporary]:[]),plan.command,...plan.args];
  const inner=await manager.wrapWithSandboxArgv(command.map(quote).join(' '),'/bin/bash',undefined,undefined,plan.cwd);
  if(!Array.isArray(inner.argv) || !inner.argv.length || !inner.argv.join(' ').includes('sandbox-exec'))throw new Error();
  if(plan.runtime==='codex' || plan.runtime==='grok-acp'){
    // Both CLIs distinguish absent managed requirements from unreadable policy.
    // On macOS, lookup through the /etc symlink needs metadata permission even
    // when /etc/codex does not exist. This grants no file contents or writes.
    const marker='  (vnode-type DIRECTORY))';
    if(inner.argv.length!==3 || inner.argv[1]!=='-c' || inner.argv[2].split(marker).length!==2 || !inner.argv[2].includes('/usr/bin/sandbox-exec -p '))throw new Error();
    // The pinned srt version quotes the complete profile as one POSIX literal.
    // These constant bytes contain no single quote, shell expansion or input.
    const policyMetadata=plan.runtime==='codex'?'(literal "/etc") (subpath "/private/etc")'
      :'(literal "/etc") (literal "/private/etc") (literal "/private/etc/grok")';
    inner.argv[2]=inner.argv[2].replace(marker,marker+'\n(allow file-read-metadata '+policyMetadata+')');
  }else if(plan.runtime==='claude-native'){
    // Security.framework names its atomic Keychain refresh file using this
    // read-only sysctl. It still needs the exact host-granted filesystem roots.
    // See anthropics/sandbox-runtime#431; do not enable weaker networking.
    const marker='  (vnode-type DIRECTORY))';
    if(inner.argv.length!==3 || inner.argv[1]!=='-c' || inner.argv[2].split(marker).length!==2 || !inner.argv[2].includes('/usr/bin/sandbox-exec -p '))throw new Error();
    inner.argv[2]=inner.argv[2].replace(marker,marker+'\n(allow sysctl-read (sysctl-name "security.mac.sandbox.sentinel"))');
  }else if(plan.runtime==='omlx-metal'){
    // The model process needs the compute device and IOSurface memory. These
    // are the accelerator operations in Apple's system-graphics profile.
    // This role is never selected for workspace commands or a provider CLI.
    const marker='; IOKit - specific operations only';
    const compute='(allow iokit-open-service (iokit-registry-entry-class "IOAccelerator" "IOSurfaceRoot"))\n'+
      '(allow iokit-open-user-client (iokit-connection "IOAccelerator") (iokit-user-client-class "IOAccelerationUserClient" "IOSurfaceRootUserClient" "IOSurfaceSendRight"))\n'+
      '(allow mach-lookup (xpc-service-name "com.apple.MTLCompilerService"))';
    if(inner.argv.length!==3 || inner.argv[1]!=='-c' || inner.argv[2].split(marker).length!==2 || !inner.argv[2].includes('/usr/bin/sandbox-exec -p '))throw new Error();
    inner.argv[2]=inner.argv[2].replace(marker,marker+'\n'+compute);
  }else if(plan.runtime!==undefined && plan.runtime!=='google-acp')throw new Error();
  const child=spawn(inner.argv[0],inner.argv.slice(1),{cwd:plan.cwd,env:inner.env,stdio:'inherit',shell:false});
  const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(status)=>resolve(status ?? 1));});
  process.exitCode=code;
}catch{
  // The host preserves the attempt journal; untrusted paths and diagnostic
  // strings never become an HTTP error or a fallback to unsandboxed execution.
  process.stderr.write('provider_sandbox_unavailable\n');process.exitCode=74;
}finally{await manager?.reset();}
