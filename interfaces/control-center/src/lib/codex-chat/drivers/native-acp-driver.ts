import path from 'node:path';
import type { TaskChatBackend,TaskChatBackendDriver,ProviderUsageView } from '../driver-types';
import { ExternalChatGateway } from '../external-gateway';
import { resolvePrithaRoot,resolvePrithaStateRoot,resolvePrithaStatePath } from '../../pritha-paths';
import { getProviderSettings } from '../../settings/provider-settings-server';
import { getPrithaRuntimeSettings } from '../../realtime/pritha-runtime';
import { GoogleProviderService } from '../../../../../../scripts/google-antigravity/service.mjs';
import { startGoogleRun } from '../../../../../../scripts/google-antigravity/runner.mjs';
import { normalizeCliItem,cliItemOriginalText } from '../normalize-cli';
import { parseBudgetIntent } from '../budget-intent';
import { CodexChatGatewayError } from '../native-gateway';

import { CursorProviderService } from '../../../../../../scripts/cursor-grok/service.mjs';
import { startCursorRun } from '../../../../../../scripts/cursor-grok/runner.mjs';
import type { ProviderRunOptions } from '../../../../../../scripts/lib/provider-task-runtime.mjs';

function connection(id:'google'|'cursor',instance:{root:string;stateRoot:string}){
  if(id==='cursor'){
    const service=new CursorProviderService(instance);
    return {service,launch:(options:ProviderRunOptions)=>startCursorRun(options,service)};
  }
  const service=new GoogleProviderService(instance);
  return {service,launch:(options:ProviderRunOptions)=>startGoogleRun(options,service)};
}

export class NativeAcpDriver implements TaskChatBackendDriver {
  readonly backend:ExternalChatGateway;
  readonly service:GoogleProviderService|CursorProviderService;
  constructor(readonly connectorId:'google'|'cursor',attachments:TaskChatBackend['attachments']){
    const root=resolvePrithaRoot(),stateRoot=resolvePrithaStateRoot(),privateRoot=resolvePrithaStatePath('private','task-chat');
    const executionDirectory=path.join(stateRoot===root?path.join(root,'.private'):stateRoot,'codex-chat','execution');
    const selected=connection(connectorId,{root,stateRoot});
    this.service=selected.service;
    this.backend=new ExternalChatGateway(attachments,{connectorId:this.connectorId,root,stateRoot,privateRoot,executionDirectory,
      configuration:()=>({...getProviderSettings().providerPresets[this.connectorId],sandbox:getPrithaRuntimeSettings().codexSandbox==='read-only'?'read-only':'workspace-write'}),
      resolveConfiguration:preset=>this.service.pinConfiguration(preset),
      preflight:async binding=>(await this.service.require(binding.executionConfig!)).capabilities,
      beforeRequest:async binding=>{await this.service.assertAccount(binding.executionConfig.credentialIdentity);},
      launch:selected.launch,
      validateText:text=>{if(parseBudgetIntent(text).kind!=='none')throw new CodexChatGatewayError('budget_control_required','Use the task budget control for budget changes.',422);},
      normalizeEvent:(attempt,event,binding)=>{
        const item=normalizeCliItem(attempt.chat+':'+attempt.turnId,event.item,binding.workspacePath,new Date().toISOString());
        return item?{item,originalText:cliItemOriginalText(event.item,item)}:null;
      },
    },(_model,preset)=>this.service.snapshot(preset || getProviderSettings().providerPresets[this.connectorId]));
  }
  listThreads:TaskChatBackend['listThreads']=(...args)=>this.backend.listThreads(...args);
  getThreadHistory:TaskChatBackend['historyPage']=(...args)=>this.backend.historyPage(...args);
  startTurn:TaskChatBackend['startTurn']=(...args)=>this.backend.startTurn(...args);
  resumeTurn:TaskChatBackend['startTurn']=(...args)=>this.backend.startTurn(...args);
  cancelTurn:TaskChatBackend['controlTurn']=(...args)=>this.backend.controlTurn(...args);
  resolveApproval:TaskChatBackend['answerRequest']=(...args)=>this.backend.answerRequest(...args);
  getRuntimeHealth(){return this.service.snapshot(getProviderSettings().providerPresets[this.connectorId]);}
  getSettingsSnapshot(){return this.getRuntimeHealth();}
  previewRuntime:NonNullable<TaskChatBackendDriver['previewRuntime']>=preset=>this.backend.previewRuntime(preset);
  async getRateLimitsAndUsage():Promise<ProviderUsageView>{return {available:false,source:'unavailable',limits:null};}
}
