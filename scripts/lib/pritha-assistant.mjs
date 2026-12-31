import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import path from "node:path";
import { atomicWriteFile, withFileLock } from "./atomic-file.mjs";
import { childProviderConfiguration, requestChildModel } from "./child-model-client.mjs";
import { desktopChatModels, requestOpenAIText } from "./desktop-chat-models.mjs";
import { privateStateFile } from "./private-state-path.mjs";
import { readBoundedRegularFile } from "./safe-file-read.mjs";
import { readProviderSettingsInput } from "./provider-settings-api.mjs";
import { TEXT_FUNCTIONS, TEXT_TRANSPORTS, isTextFunction, isTextTransport } from "./assistant-text-routes.mjs";
import { savedAssistantRoute } from "./task-assignments.mjs";
import { ProviderConfigurationError } from "./provider-profile.mjs";

const providers = new Set(Object.keys(TEXT_TRANSPORTS));
const modelId = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,191}$/;
const reply = (value, status = 200) => Response.json(value, { status, headers: { "cache-control": "no-store" } });
const errors = {
  input: [400, "Check the connection and your message."],
  provider_input_invalid: [400, "Check your message and try again."],
  provider_content_type_invalid: [415, "Open the assistant in this Control Center."],
  provider_input_timeout: [408, "The request timed out. Try again."],
  provider_pending_auth: [401, "The provider rejected the API key. Check the key and its model access."],
  missing_key: [400, "Enter the API key issued by the selected provider."],
  missing_settings_key: [400, "There is no usable API key for this provider in Settings. Enter a key to connect."],
  provider_rate_limited: [429, "The provider rate limit was reached. Try again later."],
  provider_billing_required: [402, "Check the API balance on your provider account."],
  no_free_model: [422, "No free chat model is available for this key. Choose another provider or turn off Free models only."],
  no_model: [422, "This account has no compatible chat model. Check model access with the provider."],
  changed: [409, "The assistant connection changed. Review the current connection and try again."],
  direct_credential_unavailable: [400, "The connection saved for Connect & Chat is unavailable. Review its assignment in Settings."],
  help_credential_unavailable: [400, "The connection saved for Help is unavailable. Review the Help assignment in Settings or use the offline guide."],
  provider_input_too_large: [413, "The message is too long. Shorten it and try again."],
  provider_timeout: [504, "The provider timed out. Your question is still here."],
  provider_credential_access_denied: [403, "Allow access to the saved provider key in Settings or enter a new key."],
  provider_output_limit: [422, "The model reached its response limit. Try a shorter question."],
  state: [503, "The saved assistant connection could not be read or changed."],
};
function fail(code) { throw Object.assign(new Error(code), { code }); }

function readConnection(stateRoot, target, createDirectory = false) {
  const file = privateStateFile(stateRoot, target, { createDirectory });
  if (!file) return { file, connection: null };
  let contents;
  try { contents = readBoundedRegularFile(file, { allowedRoots: [stateRoot], maxBytes: 24000 }).text; }
  catch (error) { if (error.code === "ENOENT") return { file, connection: null }; fail("state"); }
  try {
    const [profile, credential] = contents.trimEnd().split("\n");
    if (!profile.startsWith("PRITHA_ASSISTANT_PROFILE=") || !credential.startsWith("PRITHA_ASSISTANT_API_KEY=")) fail("state");
    const connection = JSON.parse(profile.slice("PRITHA_ASSISTANT_PROFILE=".length));
    connection.key = JSON.parse(credential.slice("PRITHA_ASSISTANT_API_KEY=".length));
    if (!providers.has(connection.provider) || !modelId.test(connection.model) || typeof connection.id !== "string" ||
        typeof connection.key !== "string" || !["entered", "settings"].includes(connection.source)) fail("state");
    return { file, connection };
  } catch { fail("state"); }
}
function metadata(connection) {
  if (!connection) return null;
  const { id, provider, model, source } = connection;
  return { id, provider, model, source, ...(source === "assignment" ? { transport: connection.transport } : {}) };
}
function expectConnection(connection, expectedId) {
  if ((connection?.id ?? null) !== expectedId) fail("changed");
}
function replaceConnection(stateRoot, target, expectedId, next) {
  try {
    const { file } = readConnection(stateRoot, target, true);
    return withFileLock(file, () => {
      expectConnection(readConnection(stateRoot, target).connection, expectedId);
      if (next) {
        atomicWriteFile(file, "PRITHA_ASSISTANT_PROFILE=" + JSON.stringify(metadata(next)) +
          "\nPRITHA_ASSISTANT_API_KEY=" + JSON.stringify(next.key) + "\n");
      } else {
        rmSync(file, { force: true });
      }
      return metadata(next);
    });
  } catch (error) { if (error.code === "changed") throw error; fail("state"); }
}
function keyFor(connection, settingsKey) {
  const key = connection.source === "settings" ? settingsKey(connection.provider) : connection.key;
  if (typeof key !== "string" || !/^[\x21-\x7e]{1,8192}$/.test(key.trim())) {
    fail(connection.source === "settings" ? "missing_settings_key" : "missing_key");
  }
  return key.trim();
}
function acceptsModel(provider, id) {
  if (typeof id !== "string" || !modelId.test(id)) return false;
  if (provider === "openai") return true; // The OpenAI catalog already selects text chat models.
  try { return Boolean(childProviderConfiguration({ childModelProvider: provider, childModelId: id })); }
  catch { return false; }
}
async function requestReply(provider, model, messages, auth) {
  const result = provider === "openai" ? await requestOpenAIText(model, messages, auth)
    : await requestChildModel(childProviderConfiguration({ childModelProvider: provider, childModelId: model }), { messages }, auth);
  return result.content.filter(block => block.type === "text").map(block => block.text).join("\n\n").trim();
}

export async function assistantTextCatalog(functionId, provider, transport, { stateRoot, privateRoot = path.join(stateRoot, "private"), settingsKey, listModels = desktopChatModels }) {
  const { label, errorPrefix } = TEXT_FUNCTIONS[functionId];
  if (!isTextTransport(provider, transport))
    throw new ProviderConfigurationError(errorPrefix + "_assignment_invalid", "Choose a supported " + label + " provider and text transport.");
  try {
    let credential = "settings", key = settingsKey(provider);
    if (!key) {
      const { connection } = readConnection(stateRoot, path.join(privateRoot, "pritha-assistant", ".env.local"));
      if (connection?.provider !== provider || connection.source !== "entered") fail(errorPrefix + "_credential_unavailable");
      credential = connection.id;
      key = keyFor(connection, settingsKey);
    }
    const models = (await listModels(provider, key)).filter(row => acceptsModel(provider, row.id));
    return { models, credential };
  } catch (error) {
    const message = error.code === errorPrefix + "_credential_unavailable" ? "Connect this provider in Settings or Connect & chat to list its text models."
      : errors[error.code]?.[1] || "The model catalog is unavailable. Check this provider’s connection.";
    throw new ProviderConfigurationError(errorPrefix + "_catalog_unavailable", message);
  }
}

export async function prithaAssistantRequest(request, { stateRoot, privateRoot = path.join(stateRoot, "private"), settingsKey, guide, store, listModels = desktopChatModels, chat = requestReply }) {
  const target = path.join(privateRoot, "pritha-assistant", ".env.local");
  let functionId = request.headers.get("x-pritha-function");
  function effective(doc) {
    const saved = functionId && savedAssistantRoute(doc ?? {}, functionId);
    if (!saved) return readConnection(stateRoot, target).connection;
    return { id: functionId + ":" + saved.id, provider: saved.route.connectorId, transport: saved.route.transport,
      model: saved.route.modelId, source: "assignment", credential: saved.credential };
  }
  const current = () => effective(functionId ? store?.read() : undefined);
  function credentialFor(connection) {
    if (connection.source !== "assignment") return keyFor(connection, settingsKey);
    if (connection.credential === "settings") return keyFor({provider: connection.provider, source: "settings"}, settingsKey);
    const legacy = readConnection(stateRoot, target).connection;
    if (legacy?.id !== connection.credential || legacy.provider !== connection.provider || legacy.source !== "entered") fail(TEXT_FUNCTIONS[functionId].errorPrefix + "_credential_unavailable");
    return keyFor(legacy, settingsKey);
  }
  try {
    if (functionId !== null && !isTextFunction(functionId)) fail("input");
    if (functionId && !store) fail("state");
    if (request.method === "GET") return reply({ connection: metadata(current()) });
    let origin;
    try { origin = new URL(request.headers.get("origin")); } catch { /* Missing or invalid browser origin. */ }
    const protocol = request.headers.get("x-forwarded-proto")?.split(",")[0].trim() || new URL(request.url).protocol.slice(0, -1);
    if (request.method !== "POST" || !origin || !["http:", "https:"].includes(origin.protocol) || origin.protocol !== protocol + ":" ||
        origin.host !== request.headers.get("host") || ![null, "same-origin"].includes(request.headers.get("sec-fetch-site"))) {
      return reply({ error: "Open the assistant in this Control Center." }, 403);
    }
    const input = await readProviderSettingsInput(request, 256 * 1024);
    // Older Connect & Chat tabs still carry their shared connection ID.
    if (!functionId && store && input.action === "ask" && input.screen === "connect") functionId = "text.direct";
    if (functionId && (input.action !== "ask" || Object.keys(input).some(k => !["action","connectionId","messages","screen"].includes(k)))) fail("input");
    const connection = current();
    expectConnection(connection, input.connectionId);
    if (input.action === "activate") {
      const provider = input.provider;
      if (!providers.has(provider) || !["entered", "settings"].includes(input.source)) fail("input");
      const key = keyFor({ provider, key: input.key, source: input.source }, settingsKey);
      const rows = await listModels(provider, key);
      const freeOnly = provider === "openrouter" && input.freeOnly !== false;
      const model = rows.find(row => acceptsModel(provider, row.id) && (!freeOnly || row.id.endsWith(":free")))?.id;
      if (!model) fail(freeOnly ? "no_free_model" : "no_model");
      const next = { id: randomUUID(), provider, model, source: input.source, key: input.source === "entered" ? key : "" };
      return reply({ connection: replaceConnection(stateRoot, target, input.connectionId, next) });
    }
    if (!connection) fail("changed");
    if (input.action === "disconnect") return reply({ connection: replaceConnection(stateRoot, target, input.connectionId, null) });
    const messages = input.messages;
    if (input.action !== "ask" || !Array.isArray(messages) || !messages.length || messages.length > 99 ||
        messages.at(-1)?.role !== "user" || messages.some(m => !m || !["user", "assistant"].includes(m.role) ||
        typeof m.content !== "string" || !m.content.trim() || Object.keys(m).some(k => k !== "role" && k !== "content"))) fail("input");
    const last = messages.at(-1);
    const turns = functionId === "text.direct" && connection.source === "assignment" ? messages : [...messages.slice(0, -1), { role: "user", content: guide(input.screen, connection.source === "assignment") + "\n\nUser question:\n" + last.content }];
    function dispatch(destination) {
      expectConnection(destination, input.connectionId);
      return chat(destination.provider, destination.model, turns, { apiKey: credentialFor(destination), signal: request.signal, transport: destination.transport });
    }
    const text = await (functionId && store ? store.inspectLocked(doc => ({ result: dispatch(effective(doc)) })).result : dispatch(connection));
    expectConnection(current(), input.connectionId);
    if (typeof text !== "string" || !text.trim()) fail("provider_unavailable");
    return reply({ text });
  } catch (error) {
    const code = error?.code;
    const [status, message] = Object.hasOwn(errors, code) ? errors[code] : [502, "The assistant could not complete this request. Check the connection or use the offline guide."];
    return reply({ error: message }, status);
  }
}
