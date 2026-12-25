import {rmSync} from 'node:fs';
import {spawnSupervisedCli} from '../neuraldeep/process-supervisor.mjs';
import {prepareProviderSandbox} from '../lib/provider-sandbox.mjs';
import {resolvePrithaStatePathFrom} from '../lib/paths.mjs';
import {acquireFileLock} from '../lib/atomic-file.mjs';
import {privateStateFile} from '../lib/private-state-path.mjs';
import {createProviderTemporaryDirectory,providerProcessEnvironment} from '../lib/provider-process-environment.mjs';
import {listenCursorAccountTunnel} from '../claude/native-tunnel.mjs';
import {grokAccountMetadata} from './account.mjs';
import {grokAccountHome,grokError} from './installation.mjs';
import {readCursorVerificationLines} from './verification-link.mjs';

export async function grokAccountCommand(instance,install,{login=false,signal,onVerificationLink}={}){
  const home=grokAccountHome(instance,login);
  if(!home)return grokAccountMetadata(null);
  const temporary=createProviderTemporaryDirectory({provider:'acp',stateRoot:instance.stateRoot});
  let plan,tunnel,worker,timer,loginLock,exited=true;
  const stop=()=>worker?.stop();
  try{
    if(login){
      const file=privateStateFile(instance.stateRoot,resolvePrithaStatePathFrom(instance,'private','cursor-grok','control','device-login'));
      try{loginLock=acquireFileLock(file);}catch(error){
        if(error.message.startsWith('File is locked by another operation:'))throw grokError('cursor_login_busy');
        throw error;
      }
    }
    tunnel=await listenCursorAccountTunnel({signal});
    const args=login?['login','--device-auth']:['about','--json'];
    const privateRoot=resolvePrithaStatePathFrom(instance,'private','cursor-grok','control');
    plan=prepareProviderSandbox({...instance,privateRoot,command:install.command,args:['--no-auto-update',...args],cwd:temporary,
      temporary,readRoots:[home],writeRoots:login?[home]:[],loopbackPorts:[tunnel.port],runtime:'grok-acp'});
    const proxy='http://127.0.0.1:'+tunnel.port;
    const env={...providerProcessEnvironment({provider:'acp',...instance,temporary}),HOME:home,NO_COLOR:'1',
      HTTP_PROXY:proxy,HTTPS_PROXY:proxy,http_proxy:proxy,https_proxy:proxy,NO_PROXY:'127.0.0.1,localhost',no_proxy:'127.0.0.1,localhost'};
    worker=await spawnSupervisedCli(plan.command,plan.args,{cwd:temporary,env});
    exited=false;
    signal?.addEventListener('abort',stop,{once:true});
    if(signal?.aborted)stop();
    timer=setTimeout(stop,login?600000:15000);
    let output='',oversized=false;
    worker.child.stdin.end();
    if(login && onVerificationLink){
      const invalid=()=>{oversized=true;stop();};
      readCursorVerificationLines(worker.child.stdout,onVerificationLink,invalid);
      readCursorVerificationLines(worker.child.stderr,onVerificationLink,invalid);
    }else if(login){
      // A TTY makes Grok Build open its account menu even with --device-auth.
      // Show the device instructions directly to the operator while the CLI polls.
      worker.child.stdout.pipe(process.stdout,{end:false});
      worker.child.stderr.pipe(process.stderr,{end:false});
    }else{
      worker.child.stderr.resume();
      worker.child.stdout.setEncoding('utf8');
      worker.child.stdout.on('data',chunk=>{
        if(oversized)return;
        output+=chunk;
        if(Buffer.byteLength(output)>64000){oversized=true;output='';stop();}
      });
    }
    const result=await worker.completion;
    exited=result.processTreeExited;
    if(!exited || result.code!==0 || oversized)throw grokError('cursor_account_unconfirmed');
    return login?null:grokAccountMetadata(JSON.parse(output));
  }catch(error){if(error.processTreeExited===false)exited=false;throw error;}
  finally{
    clearTimeout(timer);
    signal?.removeEventListener('abort',stop);
    try{
      await tunnel?.close();
      if(exited){if(plan)rmSync(plan.planPath,{force:true});rmSync(temporary,{recursive:true,force:true});}
    }finally{loginLock?.release();}
  }
}
