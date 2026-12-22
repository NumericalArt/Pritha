import path from 'node:path';
import {Agent} from 'undici';
import {ExternalChatGateway} from '../external-gateway';
import type {TaskChatBackend,TaskChatBackendDriver,TaskProviderHealth,ProviderUsageView} from '../driver-types';
import {resolvePrithaRoot,resolvePrithaStateRoot,resolvePrithaStatePath} from '../../pritha-paths';
import {getProviderSettings} from '../../settings/provider-settings-server';
import {getPrithaRuntimeSettings} from '../../realtime/pritha-runtime';
import {CompatibleProviderService} from '../../../../../../scripts/openai-compatible/provider-service.mjs';
import {DIRECT_AGENT_TRANSPORT,DIRECT_CHAT_TRANSPORT,isLightweightTransport,supportsDirectChat} from '../../settings/provider-profile';
import {startDirectChat} from '../../../../../../scripts/openai-compatible/direct-chat.mjs';
import {startCompatibleRun} from '../../../../../../scripts/openai-compatible-codex.mjs';
import {startDeepSeekHarnessRun} from '../../../../../../scripts/deepseek-harness/runner.mjs';
import {normalizeCliItem,cliItemOriginalText} from '../normalize-cli';
import {parseBudgetIntent} from '../budget-intent';
import {CodexChatGatewayError} from '../native-gateway';
import {hostFileAttachmentTransport} from '../../../../../../scripts/lib/provider-file-attachments.mjs';

/** Shared transport, distinct identity, saved configuration, credentials and history. */
export class CompatibleDriver implements TaskChatBackendDriver {
  readonly backend:ExternalChatGateway;
  readonly service:CompatibleProviderService;
  constructor(readonly connectorId:'openrouter'|'local'|'deepseek',attachments:TaskChatBackend['attachments']){
    const root=resolvePrithaRoot(),stateRoot=resolvePrithaStateRoot(),privateRoot=resolvePrithaStatePath('private','task-chat');
    const executionDirectory=path.join(stateRoot===root?path.join(root,'.private'):stateRoot,'codex-chat','execution');
    const codexBin=process.env.PRITHA_CODEX_CHAT_CLI_BIN || process.env.CODEX_BIN || 'codex';
    this.service=new CompatibleProviderService({connectorId,root,stateRoot,privateRoot:path.join(privateRoot,connectorId),codexBin});
    this.backend=new ExternalChatGateway(attachments,{connectorId,root,stateRoot,privateRoot,executionDirectory,
      configuration:()=>({...getProviderSettings().providerPresets[connectorId],sandbox:getPrithaRuntimeSettings().codexSandbox==='read-only'?'read-only':'workspace-write'}),
      resolveConfiguration:async preset=>this.service.pinConfiguration(preset),
      preflight:async binding=>(await this.service.require(binding.executionConfig!)).capabilities,
      // A Local task verifies its own inference server before every request; the shared
      // readiness check could see another server's lease and refuse the request (2026-11-15).
      beforeRequest:connectorId==='local'?undefined:binding=>this.service.require(binding.executionConfig),
      attachmentTransport:hostFileAttachmentTransport({stateRoot,privateRoot:path.join(privateRoot,connectorId),snapshot:binding=>this.service.require(binding.executionConfig)}),
      launch:async options=>{
        if(isLightweightTransport(options.transport))return startDirectChat({...options,connectorId});
        if(connectorId==='deepseek' && options.transport==='deepseek-harness')return startDeepSeekHarnessRun(options);
        const dispatcher=new Agent({headersTimeout:options.timeoutMs,bodyTimeout:options.timeoutMs});
        try{const run=await startCompatibleRun({...options,connectorId,codexBin},{dispatcher});return {...run,completion:run.completion.finally(()=>dispatcher.close())};}
        catch(error){await dispatcher.close();throw error;}
      },
      validateText:text=>{if(parseBudgetIntent(text).kind!=='none')throw new CodexChatGatewayError('budget_control_required','Use the task budget control for budget changes.',422);},
      normalizeEvent:(attempt,event,binding)=>{const item=normalizeCliItem(attempt.chat+':'+attempt.turnId,event.item,binding.workspacePath,new Date().toISOString());return item?{item,originalText:cliItemOriginalText(event.item,item)}:null;},
    },(_modelId,preset)=>this.service.snapshot(preset || getProviderSettings().providerPresets[connectorId]));
  }
  listThreads:TaskChatBackend['listThreads']=(...args)=>this.backend.listThreads(...args);
  getThreadHistory:TaskChatBackend['historyPage']=(...args)=>this.backend.historyPage(...args);
  startTurn:TaskChatBackend['startTurn']=(...args)=>this.backend.startTurn(...args);
  resumeTurn:TaskChatBackend['startTurn']=(...args)=>this.backend.startTurn(...args);
  cancelTurn:TaskChatBackend['controlTurn']=(...args)=>this.backend.controlTurn(...args);
  resolveApproval:TaskChatBackend['answerRequest']=(...args)=>this.backend.answerRequest(...args);
  async getRuntimeHealth():Promise<TaskProviderHealth>{
    const preset=getProviderSettings().providerPresets[this.connectorId];
    const {models,account,shortlist,endpoint,discovery,...health}=await this.service.snapshot(preset);
    if(health.status!=='ready' && supportsDirectChat(this.connectorId) && preset.modelId){
      const direct=await this.service.snapshot({...preset,transport:DIRECT_CHAT_TRANSPORT});
      if(direct.status==='ready'){
        const agent=direct.models.find(row=>row.id===preset.modelId)?.tools && await this.service.snapshot({...preset,transport:DIRECT_AGENT_TRANSPORT});
        return {...health,readyTransports:agent && agent.status==='ready'?[DIRECT_AGENT_TRANSPORT,DIRECT_CHAT_TRANSPORT]:[DIRECT_CHAT_TRANSPORT]};
      }
    }
    return health;
  }
  async getSettingsSnapshot(){return this.service.snapshot(getProviderSettings().providerPresets[this.connectorId]);}
  previewRuntime:NonNullable<TaskChatBackendDriver['previewRuntime']>=preset=>this.backend.previewRuntime(preset);
  async getRateLimitsAndUsage():Promise<ProviderUsageView>{
    const snapshot=await this.service.snapshot(getProviderSettings().providerPresets[this.connectorId]),account=snapshot.account;
    if(this.connectorId==='deepseek' && account)return {available:true,source:'provider',limits:{isAvailable:account.isAvailable,remainingUsd:account.balances.USD??null,remainingCny:account.balances.CNY??null}};
    return {available:account!==null,source:account?'provider':'unavailable',limits:account?{usageUsd:account.usageUsd,limitUsd:account.limitUsd,remainingUsd:account.remainingUsd,remainingSource:account.remainingSource,isFreeTier:account.isFreeTier}:null};
  }
}
