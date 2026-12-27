import { realpathSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import {sshArgs} from '../../google-antigravity/linux-control.mjs';
import {guestCommand} from '../../google-antigravity/linux-transport.mjs';
import {guestEnvironment} from '../../google-antigravity/linux-installation.mjs';
import { spawnSupervisedCli } from '../../neuraldeep/process-supervisor.mjs';
import { prithaRootEnvironment, resolvePrithaRoot, resolvePrithaStateRoot, resolvePrithaStatePathFrom } from '../paths.mjs';
import { privateStateDirectory } from '../private-state-path.mjs';
import { createProviderTemporaryDirectory, providerProcessEnvironment } from '../provider-process-environment.mjs';
import { prepareProviderSandbox } from '../provider-sandbox.mjs';
import { AcpError, digest, identifier } from './protocol.mjs';
import { checkpointRunFiles, cleanExitedRun, prepareRuntimeHome } from './runtime-home.mjs';

const inside = (parent, child) => child === parent || child.startsWith(parent + path.sep);

// The Task Chat driver supplies a host profile and a resolved worktree. Only the
// ACP peer's stdio is untrusted. Never assemble these options from a wire frame.
export function acpInstance({root: selection, stateRoot: stateSelection, cwd, profile, chatId, segmentId, modelId = null, mcpServers = [], modelEndpoint,nativeTunnelPort}) {
  if (![chatId, segmentId, profile?.id, profile?.revision, profile?.accountId].every(identifier) ||
      (modelId !== null && !identifier(modelId)) || !path.isAbsolute(cwd || '') ||
      (profile.acpModelValue !== undefined && (!modelId || !identifier(profile.acpModelValue))) ||
      !path.isAbsolute(profile.command || '') || !Array.isArray(profile.args) ||
      !profile.args.every(arg => typeof arg === 'string') ||
      (profile.describeNativeTool !== undefined && typeof profile.describeNativeTool !== 'function'))
    throw new AcpError('acp_profile_invalid');
  const root = realpathSync(resolvePrithaRoot({root: selection}));
  const selected = resolvePrithaStateRoot({root, stateRoot: stateSelection});
  const directory = privateStateDirectory(selected, resolvePrithaStatePathFrom({root, stateRoot: selected}, 'private', 'task-chat-acp'));
  const stateRoot = realpathSync(selected);
  const workspace = realpathSync(cwd);
  if (!statSync(workspace).isDirectory() || workspace === path.parse(workspace).root ||
      inside(directory, workspace) || (stateRoot !== root && inside(workspace, directory)))
    throw new AcpError('acp_workspace_invalid');
  const command = realpathSync(profile.command);
  const readOnlyRoots = (profile.readOnlyRoots ?? []).map(item => realpathSync(item));
  const args = [...profile.args];
  const identity = {root, cwd: workspace, profileId: profile.id, revision: profile.revision, accountId: profile.accountId,
    modelId, modelValue: profile.acpModelValue ?? modelId, command, args, readOnlyRoots};
  if (!Array.isArray(mcpServers) || mcpServers.length > 2) throw new AcpError('acp_mcp_invalid');
  const servers = mcpServers.map(server => {
    if (server?.type !== 'http' || !identifier(server.name)) throw new AcpError('acp_mcp_invalid');
    if (!URL.canParse(server.url)) throw new AcpError('acp_mcp_invalid');
    const url = new URL(server.url);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password || url.hash ||
        (server.token !== undefined && (typeof server.token !== 'string' || !/^[A-Za-z0-9_-]{32,256}$/.test(server.token))))
      throw new AcpError('acp_mcp_invalid');
    const headers = server.token ? [{name: 'Authorization', value: 'Bearer ' + server.token}] : [];
    return {type: 'http', name: server.name, url: url.href, headers};
  });
  identity.hostTools = servers.map(server => server.name).sort();
  if (new Set(identity.hostTools).size !== servers.length) throw new AcpError('acp_mcp_invalid');
  if (modelEndpoint && (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(modelEndpoint.url) || !URL.canParse(modelEndpoint.url) ||
      typeof modelEndpoint.token !== 'string' || !/^[a-zA-Z0-9_-]{32,256}$/.test(modelEndpoint.token) || servers.length > 1))
    throw new AcpError('acp_model_endpoint_invalid');
  if (nativeTunnelPort!==undefined && (!['google-antigravity','google-linux','cursor-grok'].includes(profile.isolation) || modelEndpoint || servers.length>1 ||
      !Number.isSafeInteger(nativeTunnelPort) || nativeTunnelPort<1 || nativeTunnelPort>65535)) throw new AcpError('acp_model_endpoint_invalid');
  if(profile.isolation) {
    if(!['google-antigravity','google-linux','cursor-grok'].includes(profile.isolation))throw new AcpError('acp_profile_invalid');
    if(profile.isolation==='google-linux' && (profile.id!=='google-antigravity-linux' || !nativeTunnelPort || command!==realpathSync(process.execPath) ||
      args.length || readOnlyRoots.length || !(profile.accountId==='diagnostic' && !modelId && !servers.length || /^[a-f0-9]{64}$/.test(profile.accountId))))
      throw new AcpError('acp_profile_invalid');
    identity.isolation=profile.isolation;
  }
  const homeKey = digest([chatId, segmentId, identity]);
  const home = path.join(privateStateDirectory(stateRoot, path.join(directory, 'homes')), homeKey);
  return {root, stateRoot, directory, home, identity, servers, chatId, segmentId, modelEndpoint,nativeTunnelPort};
}

export async function launchAcp(instance, journal, {beforeStart, onEvidence,profile,guestExecutor} = {}) {
  const {root, stateRoot, directory, identity, servers, modelEndpoint,nativeTunnelPort} = instance;
  if(identity.isolation==='google-linux'){
    if(!guestExecutor || guestExecutor.paths!==profile.paths)throw new AcpError('acp_profile_invalid');
    const p=guestExecutor.paths;
    const mode=servers.length?'acp':'catalogue';
    const args=guestCommand({mode,segment:path.basename(instance.home),proxy:nativeTunnelPort,mcp:servers.length?Number(new URL(servers[0].url).port):0,expected:identity.accountId});
    return spawnSupervisedCli('/usr/bin/ssh',sshArgs(p,args),{cwd:'/',env:guestEnvironment(p),
      beforeStart:async evidence=>{journal.checkpoint(evidence);await beforeStart?.(evidence);},
      onEvidence:evidence=>{journal.checkpoint(evidence);onEvidence?.(evidence);}});
  }
  const temporary = createProviderTemporaryDirectory({provider: 'acp', stateRoot});
  let plan;
  let starting = false;
  try {
    const home = prepareRuntimeHome(instance, journal);
    const settings=profile?.prepareHome?.(home) ?? [];
    // Grok starts its managed child in the advertised cwd. Only the host MCP
    // tools operate on the real worktree, including when a session resumes.
    if(identity.isolation==='cursor-grok')instance.peerCwd=privateStateDirectory(home,path.join(home,'workspace'));
    const ports=[...(nativeTunnelPort?[nativeTunnelPort]:[]),...[...(modelEndpoint?[modelEndpoint]:[]),...servers].map(server=>Number(new URL(server.url).port))];
    const grokAgentSocket = identity.isolation === 'cursor-grok' ? path.join(temporary, 'grok.sock') : undefined;
    plan = prepareProviderSandbox({root, stateRoot, privateRoot: directory, command: identity.command,
      args: identity.args, cwd: instance.peerCwd ?? identity.cwd, temporary, readRoots: [home], writeRoots: [home],
      readOnlyRoots: [...identity.readOnlyRoots,...settings], loopbackPorts:ports,grokAgentSocket,runtime:identity.isolation==='google-antigravity'?'google-acp':identity.isolation==='cursor-grok'?'grok-acp':undefined});
    const env = providerProcessEnvironment({provider: 'acp', root, stateRoot, temporary});
    Object.assign(env, prithaRootEnvironment(root), {HOME: home});
    if(identity.isolation==='google-antigravity')env.GODEBUG='netdns=go';
    if(identity.isolation==='cursor-grok')env.NO_PROXY=env.no_proxy='127.0.0.1,localhost,::1';
    if(grokAgentSocket)env.GROK_AGENT_HOST_SOCKET=grokAgentSocket;
    if(nativeTunnelPort)env.HTTPS_PROXY=env.https_proxy=env.HTTP_PROXY=env.http_proxy='http://127.0.0.1:'+nativeTunnelPort;
    if (modelEndpoint) Object.assign(env, {PRITHA_MODEL_BASE_URL: modelEndpoint.url, PRITHA_MODEL_CAPABILITY: modelEndpoint.token});
    checkpointRunFiles(journal, temporary, plan.planPath);
    starting = true;
    return await spawnSupervisedCli(plan.command, plan.args, {cwd: instance.peerCwd ?? identity.cwd, env,
      beforeStart: async evidence => { journal.checkpoint(evidence); await beforeStart?.(evidence); },
      onEvidence: evidence => { journal.checkpoint(evidence); onEvidence?.(evidence); }});
  } catch (error) {
    if (!starting || error.processTreeExited === true) {
      cleanExitedRun(instance, journal);
      if (plan) rmSync(plan.planPath, {force: true});
      rmSync(temporary, {recursive: true, force: true});
    }
    throw error;
  }
}
