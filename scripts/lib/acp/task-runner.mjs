import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { openAcpClient } from './client.mjs';
import { ProviderHostTools } from '../provider-host-tools.mjs';
import { listenProviderToolServer } from '../provider-tool-server.mjs';

const fail = code => Object.assign(new Error('The ACP Task Chat turn could not complete.'), {code});
const sessionId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export async function startAcpTaskRun(options, {connectorId, segmentId, profile, connect, streamText=false}) {
  const {root, stateRoot, cwd, privateRoot, model, timeoutMs, hostExecutionContext: context} = options;
  if (options.transport!==segmentId || !context || context.factory || options.factorySubject || options.tokenBudget!==undefined ||
      options.baseUrl!==undefined || (options.resume && !sessionId.test(options.resume)) ||
      typeof options.prompt!=='string' || !options.prompt.trim() || Buffer.byteLength(options.prompt)>256000 ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs<1 || timeoutMs>3600000) throw fail('provider_input_invalid');
  if (options.hostAttachments || options.attachmentManifest || options.images?.length) throw fail('provider_attachments_unverified');
  if (options.signal?.aborted) throw fail('operator_cancel');
  const identity = createHash('sha256').update(JSON.stringify([realpathSync(stateRoot), realpathSync(cwd), context.chatId,
    profile.id, profile.revision, profile.accountId, model, options.effort || 'default'])).digest('hex');
  const trees = new Map(), controller = new AbortController();
  const proof = () => ({kind:'provider-process-set', version:1, trees:[...trees].map(([id,evidence]) => ({id,evidence}))});
  const recordTree = (id, evidence) => { trees.set(id,evidence); options.onEvidence?.(proof()); };
  let client, server, transport, stopReason, ready = false, promptStarted = false, closed = false, toolIndex = 0;
  const emit = async event => {
    await options.onRawChunk?.(Buffer.from(JSON.stringify(event) + '\n'));
    await options.onEvent?.(event);
  };
  const hostTools = new ProviderHostTools({...context, root, cwd, stateRoot, privateRoot, connectorId,
    sandbox:options.sandbox, signal:controller.signal, approve:options.approve, onProcessEvidence:recordTree});
  const stop = reason => {
    if (closed || stopReason) return false;
    stopReason = reason;
    controller.abort();
    options.cancelPendingApprovals?.();
    client?.cancel();
    return true;
  };
  const abort = () => stop('operator_cancel');
  options.signal?.addEventListener('abort',abort,{once:true});
  const timer = setTimeout(() => stop('provider_timeout'),timeoutMs);
  const close = async () => {
    closed = true;
    ready = false;
    clearTimeout(timer);
    options.signal?.removeEventListener('abort',abort);
    controller.abort();
    options.cancelPendingApprovals?.();
    const [acp, tools, mcp, modelProxy] = await Promise.allSettled([client?.close(),hostTools.close(),server?.close(),transport?.close?.()]);
    return acp.status === 'fulfilled' && tools.status === 'fulfilled' && tools.value.processTreeExited === true &&
      mcp.status === 'fulfilled' && modelProxy.status === 'fulfilled';
  };
  try {
    server = await listenProviderToolServer({hostTools:{definitions:hostTools.definitions, call:async (tool,args) => {
      if (!ready || !promptStarted || controller.signal.aborted) throw fail('provider_turn_inactive');
      const item = {id:'mcp_' + ++toolIndex, type:'mcp_tool_call', server:'pritha', tool, arguments:args};
      await emit({type:'item.started',item:{...item,status:'in_progress'}});
      try {
        const result = await hostTools.call(tool,args);
        await emit({type:'item.completed',item:{...item,status:result.isError?'failed':'completed',result}});
        return result;
      } catch (error) {
        await emit({type:'item.completed',item:{...item,status:'failed',error:{message:'The host tool could not complete.'}}});
        throw error;
      }
    }}});
    const check = async () => {
      if (!ready || controller.signal.aborted) throw fail(stopReason || 'provider_turn_inactive');
      await options.beforeRequest?.();
    };
    transport = await connect({tools:hostTools.definitions.map(tool=>'mcp__pritha__'+tool.name),check,signal:controller.signal});
    let partial='',lastPublished=0;
    client = await openAcpClient({...transport.clientOptions,root,stateRoot,cwd,profile:transport.profile ?? profile,modelId:model,expectedSessionId:options.resume,
      onUpdate:streamText?({text})=>{
        partial+=text;
        const now=Date.now();
        if(now-lastPublished>=250){
          options.onEvent?.({type:lastPublished?'item.updated':'item.started',item:{type:'agent_message',id:'answer',status:'in_progress',text:partial}});
          lastPublished=now;
        }
      }:undefined,
      mcpServers:[{type:'http',name:'pritha',url:server.url,token:server.token}],
      chatId:context.chatId,segmentId,turnTimeoutMs:Math.min(timeoutMs,600000),
      beforeStart:async evidence => {
        if (controller.signal.aborted) throw fail(stopReason);
        trees.set('acp',evidence);
        await options.beforeStart?.({identity,evidence:proof(),model,sessionId:options.resume || null});
      },onEvidence:evidence=>recordTree('acp',evidence)});
    if (!sessionId.test(client.sessionId) || !options.resume && client.restoration !== 'new') throw fail('runtime_identity_mismatch');
    await emit({type:'thread.started',thread_id:client.sessionId});
    const completion = (async () => {
      let errorCode = null, deliveryUnconfirmed = false;
      try {
        if (controller.signal.aborted) throw fail(stopReason);
        ready = true;
        await transport.beforePrompt?.(check);
        promptStarted = true;
        const turn = await client.prompt({turnId:context.turnId,phase:'task-chat',text:options.prompt,signal:controller.signal});
        ready = false;
        transport.verifyTurn?.(turn);
        if (turn.stopReason !== 'end_turn') throw fail(stopReason || 'provider_turn_incomplete');
        if (turn.text) await emit({type:'item.completed',item:{type:'agent_message',id:'answer',text:turn.text}});
        await emit({type:'turn.completed',usage:transport.usage?.() ?? null});
      } catch (error) {
        deliveryUnconfirmed = error.code === 'acp_reconciliation_required';
        errorCode = deliveryUnconfirmed ? error.code : stopReason || transport.failure?.() || error.code || 'provider_runtime_failed';
      }
      const exited = await close();
      return {ok:!errorCode && exited,errorCode:exited?errorCode:'provider_process_exit_unconfirmed',sessionId:client.sessionId,
        model,identity,usage:transport.usage?.() ?? null,processTreeExited:exited,deliveryUnconfirmed,promptNotSent:!promptStarted};
    })();
    return {completion,stop:abort,identity};
  } catch (error) {
    const exited = await close();
    error.processTreeExited = error.processTreeExited !== false && exited;
    // Setup has no permission to contact the model or invoke a workspace tool.
    error.promptNotSent = true;
    throw error;
  }
}
