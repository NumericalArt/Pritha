import {spawn} from 'node:child_process';
import path from 'node:path';
import {prithaRootEnvironment} from '../lib/root-resolution.mjs';
import {cursorVerificationLink} from './verification-link.mjs';

function runWorker(instance,action,signal,onLink) {
  const env=Object.fromEntries(['PATH','HOME','TMPDIR','LANG','LC_ALL'].filter(key=>process.env[key]).map(key=>[key,process.env[key]]));
  Object.assign(env,prithaRootEnvironment(instance.root),{PRITHA_STATE_ROOT:instance.stateRoot});
  const worker=path.join(/*turbopackIgnore: true*/ instance.root,'scripts/cursor-grok/browser-account-worker.mjs');
  const child=spawn(process.execPath,[worker,action],{
    cwd:instance.root,env,stdio:['ignore','ignore','ignore','ipc'],
  });
  return new Promise(resolve=>{
    let result={state:'failed'};
    const stop=()=>child.kill('SIGTERM');
    const timeout=setTimeout(stop,action==='login'?610000:30000);
    signal.addEventListener('abort',stop,{once:true});
    if(signal.aborted)stop();
    child.on('message',message=>{
      if(!message || typeof message!=='object' || signal.aborted)return;
      if(message.state==='waiting' && action==='login'){
        const url=cursorVerificationLink(message.url);
        if(url)onLink(url);else stop();
      }else if(message.state==='connected'){
        const tier=typeof message.tier==='string' && /^[a-z0-9][a-z0-9 _+-]{0,47}$/i.test(message.tier)?message.tier:null;
        result={state:'connected',tier};
      }else if(['idle','busy','uninstalled','failed'].includes(message.state))result={state:message.state};
    });
    child.on('error',()=>{result={state:'failed'};});
    child.once('close',code=>{
      clearTimeout(timeout);signal.removeEventListener('abort',stop);
      resolve(code===0?result:{state:'failed'});
    });
  });
}

export class CursorBrowserSignIn {
  constructor(instance,run=runWorker,timeoutMs=600000) {
    this.instance=instance;this.run=run;this.timeoutMs=timeoutMs;this.attempt=null;this.statusCheck=null;
  }
  view(owner) {
    const a=this.attempt;
    if(!a)return null;
    if(a.owner!==owner)return a.active?{state:'busy'}:null;
    return a.view;
  }
  async status(owner) {
    if(this.attempt?.active)return this.view(owner);
    this.statusCheck??=this.run(this.instance,'status',new AbortController().signal,()=>{}).catch(()=>({state:'failed'}))
      .finally(()=>{this.statusCheck=null;});
    const result=await this.statusCheck;
    if(this.attempt?.active)return this.view(owner);
    if(result.state==='connected')this.attempt=null;
    const previous=this.view(owner);
    return result.state==='idle' && ['failed','expired','cancelled'].includes(previous?.state)?previous:result;
  }
  start(owner) {
    if(this.attempt?.active)return this.view(owner);
    const a={owner,active:true,controller:new AbortController(),view:{state:'starting'}};
    const expiresAt=Date.now()+this.timeoutMs;
    this.attempt=a;
    const expire=setTimeout(()=>{a.view={state:'expired'};a.controller.abort();},this.timeoutMs);
    void (async()=>{
      try {
        const result=await this.run(this.instance,'login',a.controller.signal,url=>{
          if(!a.controller.signal.aborted)a.view={state:'waiting',url,expiresAt};
        });
        if(!a.controller.signal.aborted)a.view=result;
      }catch{if(!a.controller.signal.aborted)a.view={state:'failed'};}
      finally{
        clearTimeout(expire);a.active=false;
        // Connected state is always re-read from the private native account on reload.
        if(a.view.state==='connected')this.attempt=null;
      }
    })();
    return this.view(owner);
  }
  cancel(owner) {
    const a=this.attempt;
    if(a?.owner===owner && a.active){a.view={state:'cancelled'};a.controller.abort();}
    return this.view(owner)??{state:'idle'};
  }
}
