import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "../../interfaces/control-center/node_modules/typescript/lib/typescript.js";

export async function fixtureModules(locations = {}) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "pritha-chat-evolution-"));
  const root = locations.root || path.join(tmp, "project");
  const state = locations.state || path.join(tmp, "state");
  mkdirSync(root,{recursive:true}); mkdirSync(state,{recursive:true});
  writeFileSync(path.join(tmp, "paths.mjs"), `export const resolvePrithaRoot=()=>${JSON.stringify(root)}; export const resolvePrithaStateRoot=()=>${JSON.stringify(state)};`);
  writeFileSync(path.join(tmp, "app-server.mjs"), "export class AppServerConnection {} export class CodexRuntimeManager {}");
  writeFileSync(path.join(tmp, "voice-links.mjs"), "export const queueVoiceTaskChatIndexRefresh=()=>{}; export const reconcileVoiceTaskChatLink=async()=>{}; export const voiceTaskChatIndexStatus=()=>({state:'ready'});");
  for (const name of ["history-reader", "attachment-policy", "attachment-store", "copy-response", "storage-identity", "native-thread-errors", "normalize", "desktop-account", "native-turn-coordinator", "native-control", "native-requests", "private-store", "goal-control", "budget-intent", "operation-runtime", "native-factory", "native-voice-backend", "gateway", "../private-json"]) {
    const source = readFileSync(`interfaces/control-center/src/lib/codex-chat/${name === "gateway" ? "native-gateway" : name}.ts`, "utf8");
    const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText
      .replaceAll('"@/lib/pritha-paths"', '"./paths.mjs"')
      .replaceAll('"@/lib/private-json"', '"./private-json.mjs"')
      .replaceAll('"../../../../../scripts/lib/chat-attachment-store.mjs"', JSON.stringify(pathToFileURL(path.resolve("scripts/lib/chat-attachment-store.mjs")).href))
      .replaceAll('"../../../../../scripts/lib/task-workspace.mjs"', JSON.stringify(pathToFileURL(path.resolve("scripts/lib/task-workspace.mjs")).href))
    .replaceAll('"../../../../../scripts/lib/execution-channel.mjs"', JSON.stringify(pathToFileURL(path.resolve("scripts/lib/execution-channel.mjs")).href))
      .replaceAll('"../../../../../scripts/lib/execution-coordinator.mjs"', JSON.stringify(pathToFileURL(path.resolve("scripts/lib/execution-coordinator.mjs")).href))
      .replace(/["']\.\.\/\.\.\/\.\.\/\.\.\/\.\.\/scripts\/lib\/chat-subject\.mjs["']/g, JSON.stringify(pathToFileURL(path.resolve("scripts/lib/chat-subject.mjs")).href))
      .replaceAll('"../../../../../scripts/agents-mother/task-delivery.mjs"', JSON.stringify(pathToFileURL(path.resolve("scripts/agents-mother/task-delivery.mjs")).href))
      .replaceAll('"../../../../../scripts/agents-mother/phase-usage.mjs"', JSON.stringify(pathToFileURL(path.resolve("scripts/agents-mother/phase-usage.mjs")).href))
      .replaceAll('"../../../../../scripts/agents-mother/operation-decisions.mjs"', JSON.stringify(pathToFileURL(path.resolve("scripts/agents-mother/operation-decisions.mjs")).href))
      .replaceAll('"../../../../../scripts/agents-mother/execution-backends.mjs"', JSON.stringify(pathToFileURL(path.resolve("scripts/agents-mother/execution-backends.mjs")).href))
      .replace(/["']\.\.\/\.\.\/\.\.\/\.\.\/\.\.\/(scripts\/[^"']+\.mjs)["']/g,(_,file)=>JSON.stringify(pathToFileURL(path.resolve(file)).href))
      .replace(/from ["']\.\/(.*?)["']/g, (_, file) => `from "./${file.endsWith('.mjs') ? file : file + '.mjs'}"`);
    writeFileSync(path.join(tmp, `${path.basename(name)}.mjs`), output);
  }
  return { tmp, root, state, load: (name) => import(pathToFileURL(path.join(tmp, `${name}.mjs`)).href), cleanup: () => rmSync(tmp, { recursive: true, force: true }) };
}
