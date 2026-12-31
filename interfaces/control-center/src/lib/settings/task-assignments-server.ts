import {createHash} from 'node:crypto';
import {realpathSync} from 'node:fs';
import {userInfo} from 'node:os';
import {conversationWorkspace} from '../../../../../scripts/lib/task-conversations.mjs';
import {assignmentView,saveAssignment,saveConsent,summaryAssignment,taskAssignment,voiceDelegateAssignment,type AssignmentPatch,type ConsentPatch,type ConsentScope} from '../../../../../scripts/lib/task-assignments.mjs';
import {ContextSummaryTransport} from '../../../../../scripts/lib/context-summary-transport.mjs';
import {readProviderSettingsInput} from '../../../../../scripts/lib/provider-settings-api.mjs';
import {getCodexChatGateway} from '../codex-chat/gateway';
import {resolvePrithaRoot,resolvePrithaStateRoot,resolvePrithaStatePath} from '../pritha-paths';
import {getProviderSettingsDocument,providerSettingsStore,providerSettingsErrorResponse} from './provider-settings-server';
import {ProviderConfigurationError,TASK_TRANSPORTS,isProviderConnectorId,voiceTaskTransports} from './provider-profile';
import {nativeVoiceTaskTransportAvailable} from '../realtime/pritha-runtime';
import {assistantTextCatalog} from '../../../../../scripts/lib/pritha-assistant.mjs';
import {assistantTextRoute,isTextFunction} from '../../../../../scripts/lib/assistant-text-routes.mjs';
import {assistantConnectionOptions} from './assistant-connection-server';

function summaryTransport() {
  return new ContextSummaryTransport({root:resolvePrithaRoot(),stateRoot:resolvePrithaStateRoot(),privateRoot:resolvePrithaStatePath('private','task-chat')});
}
function operatorIdentity() {
  const stateRoot=resolvePrithaStateRoot();
  // This Control Center authenticates a single instance operator. Peers of that instance share that identity.
  return createHash('sha256').update(JSON.stringify([realpathSync(stateRoot),userInfo().uid])).digest('hex');
}
export function summaryRuntime() {
  return {actor:operatorIdentity(),store:providerSettingsStore(),transport:summaryTransport()};
}
async function scopeFor(chat?:string):Promise<ConsentScope> {
  const root=resolvePrithaRoot(),actor=operatorIdentity();
  const project=chat ? await getCodexChatGateway().contextConsentProject(chat) : conversationWorkspace(root,root).project;
  return {actor,project,chat};
}
type Patch=AssignmentPatch|ConsentPatch;
const reply=(data:unknown)=>Response.json({ok:true,data},{headers:{'Cache-Control':'no-store'}});

async function voiceTaskCatalog(provider:unknown, transport:string|null, modelId?:string) {
  if (!isProviderConnectorId(provider) || !transport || !voiceTaskTransports(provider).includes(transport))
    throw new ProviderConfigurationError('voice_assignment_invalid','Choose a supported Voice Control task transport.');
  if (provider==='codex' && !await nativeVoiceTaskTransportAvailable(transport))
    throw new ProviderConfigurationError('voice_transport_unavailable','The selected Codex transport is unavailable for Voice Control tasks.');
  const previewTransport=provider==='codex' ? TASK_TRANSPORTS.codex : transport;
  const preview=await getCodexChatGateway().runtimeStatus(undefined,{connectorId:provider,transport:previewTransport,
    modelId:modelId ?? getProviderSettingsDocument().settings.providerPresets[provider].modelId});
  if (preview.connectorId!==provider || (preview.selected.transport || TASK_TRANSPORTS[provider])!==previewTransport
      || (modelId && (preview.availability!=='ready' || preview.selected.modelId!==modelId || !preview.models.some(row=>row.id===modelId))))
    throw new ProviderConfigurationError('voice_assignment_unavailable','Choose a model available on the selected Voice Control task transport.');
  return {models:preview.models.map(row=>({id:row.id}))};
}

export async function assignmentRequest(request:Request,chat?:string) {
  try {
    const transport=summaryTransport();
    const params=new URL(request.url).searchParams;
    const catalog=params.get('models');
    if (!chat && request.method==='GET' && catalog==='voice.delegate')
      return reply(await voiceTaskCatalog(params.get('provider'),params.get('transport')));
    if (!chat && request.method==='GET' && isTextFunction(catalog)) {
      const {models}=await assistantTextCatalog(catalog,params.get('provider'),params.get('transport'),assistantConnectionOptions());
      return reply({models});
    }
    if (!chat && request.method==='GET' && params.get('models')==='summary')
      return reply({models:await transport.models()});
    const scope=await scopeFor(chat),store=providerSettingsStore();
    const {document,settings}=getProviderSettingsDocument();
    const current=assignmentView(document,scope);
    const profileDefault={connectorId:settings.activeConnectorId,transport:TASK_TRANSPORTS[settings.activeConnectorId],
      modelId:settings.providerPresets[settings.activeConnectorId].modelId};
    if (request.method==='GET') return reply({...current,profileDefault});
    let patch:Patch;
    try { patch=await readProviderSettingsInput(request) as Patch; } catch { throw new ProviderConfigurationError('task_assignment_invalid','Send a bounded JSON settings update.'); }
    if (patch.expectedRevision!==current.revision) throw new ProviderConfigurationError('context_review_conflict','Settings changed in another window. Reload the current values before saving.');
    if ('level' in patch) {
      if (chat ? patch.level==='global' : patch.level==='thread') throw new ProviderConfigurationError('context_consent_invalid','The consent scope is unavailable here.');
      const evidence=patch.mode==='automatic' ? await transport.evidence(current.summary) : undefined;
      return reply(saveConsent(store,scope,patch,evidence));
    }
    if (chat) throw new ProviderConfigurationError('task_assignment_invalid','Change function assignments in Settings.');
    if (patch.function==='voice.delegate') {
      const route=voiceDelegateAssignment(patch.route);
      if (route) await voiceTaskCatalog(route.connectorId,route.transport,route.modelId);
      return reply(saveAssignment(store,scope,patch));
    }
    if (patch.function==='task.chat') {
      const route=taskAssignment(patch.route);
      if (route) {
        const preview=await getCodexChatGateway().runtimeStatus(undefined,{connectorId:route.connectorId,modelId:route.modelId,transport:route.transport});
        if (preview.availability!=='ready' || preview.connectorId!==route.connectorId || preview.selected.modelId!==route.modelId || (preview.selected.transport || TASK_TRANSPORTS[route.connectorId])!==route.transport || !preview.models.some(row=>row.id===route.modelId))
          throw new ProviderConfigurationError('task_assignment_unavailable','Choose the exact model of a ready Task Chat connection.');
      }
      return reply(saveAssignment(store,scope,patch));
    }
    if (isTextFunction(patch.function)) {
      const route=assistantTextRoute(patch.function,patch.route);
      const evidence=route ? await assistantTextCatalog(patch.function,route.connectorId,route.transport,assistantConnectionOptions()) : undefined;
      return reply(saveAssignment(store,scope,patch,evidence));
    }
    const route=summaryAssignment(patch.route);
    return reply(saveAssignment(store,scope,patch,route ? await transport.evidence(route) : undefined));
  } catch (error) {
    return providerSettingsErrorResponse(error);
  }
}
