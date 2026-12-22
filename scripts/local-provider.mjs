#!/usr/bin/env node
import {readFileSync} from 'node:fs';
import {resolvePrithaRoot,resolvePrithaStateRoot} from './lib/paths.mjs';
import {isTaskChatTransport} from './lib/provider-profile.mjs';
import {loadPrithaRuntimeEnv} from './lib/env.mjs';
import {saveLocalServerConfiguration,readLocalServerConfiguration,readLocalChildServer,validateLocalServerConfiguration,addLocalServerConfiguration,startOwnedLocalServer,LOCAL_SERVER_PROBE_TIMEOUT_MS} from './openai-compatible/owned-local-server.mjs';
import {changeLocalAlternative,localRegistrations,moveLocalPrimary} from './openai-compatible/local-server-registry.mjs';
import {omlxConfiguration} from './openai-compatible/omlx-local.mjs';

// Configuration is an explicit operator action. No install, model download,
// launchd entry, arbitrary existing listener or automatic background process.
try{
  const [action,...args]=process.argv.slice(2),flags={};
  if(args.length%2)throw new Error();
  for(let i=0;i<args.length;i+=2){if(!['--file','--base-url','--model','--transport','--app','--model-dir','--manifest'].includes(args[i]) || flags[args[i]])throw new Error();flags[args[i]]=args[i+1];}
  const root=resolvePrithaRoot();
  loadPrithaRuntimeEnv({root,pathOnly:true});
  const stateRoot=resolvePrithaStateRoot({root}),options={root,stateRoot};
  if(action==='list' && !args.length){
    console.log(JSON.stringify({models:localRegistrations(options).map(({primary,enabled,config})=>({model:config.model.id,endpoint:config.endpoint,primary:Boolean(primary),enabled}))}));
  }else if(['retire-primary','restore-primary'].includes(action) && flags['--model'] && args.length===2){
    console.log(JSON.stringify(moveLocalPrimary(options,flags['--model'],action,validateLocalServerConfiguration)));
  }else if(['enable','disable','forget'].includes(action) && flags['--model'] && args.length===2){
    console.log(JSON.stringify(changeLocalAlternative(options,flags['--model'],action)));
  }else if(action==='add-omlx' && flags['--app'] && flags['--model-dir'] && flags['--manifest'] &&
      Object.keys(flags).every(key=>['--app','--model-dir','--manifest','--base-url'].includes(key))){
    const config=omlxConfiguration({app:flags['--app'],modelDir:flags['--model-dir'],manifest:flags['--manifest'],
      endpoint:flags['--base-url'] ?? readLocalChildServer(options).endpoint});
    console.log(JSON.stringify({registered:true,...await addLocalServerConfiguration(options,config)}));
  }else if(action==='configure' && flags['--file'] && Object.keys(flags).length===1){
    const bytes=readFileSync(flags['--file']);if(bytes.length>64000)throw new Error();
    console.log(JSON.stringify({configured:true,...saveLocalServerConfiguration(options,JSON.parse(bytes))}));
  }else if(action==='probe' && flags['--model'] && Object.keys(flags).every(key=>['--model','--base-url','--transport'].includes(key)) && isTaskChatTransport('local',flags['--transport'] ?? 'codex-cli')){
    const config=flags['--base-url']?readLocalServerConfiguration(options,{baseUrl:flags['--base-url'],modelId:flags['--model']}):readLocalChildServer(options,flags['--model']);
    const server=await startOwnedLocalServer({...options,metadataProbe:true,transport:flags['--transport'],timeoutMs:LOCAL_SERVER_PROBE_TIMEOUT_MS},config);
    const result=await server.close();if(!result.processTreeExited)throw Object.assign(new Error(),{code:'provider_local_process_unverified'});
    console.log(JSON.stringify({status:'ready',offline:true,model:server.model,processTreeExited:true}));
  }else throw new Error();
}catch(error){console.error(JSON.stringify({error:/^provider_[a-z_]+$/.test(error?.code || '')?error.code:'provider_local_configuration_invalid'}));process.exitCode=1;}
