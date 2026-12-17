// The direct text surface receives only what the operator submits. It cannot
// read workspace files, run tools, or start a provider CLI.
export async function directChat(req, res, origin, { configure, requestModel, listModels, requestOpenAI }) {
  const send = (status, data) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(data));
  };
  if (req.method !== "POST" || req.headers.origin !== origin || !/^application\/json\b/i.test(req.headers["content-type"] || "")) {
    return send(403, { error: "Open Connect & chat in Pritha to send a message." });
  }
  const abort = new AbortController();
  res.once("close", () => abort.abort());
  try {
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 256 * 1024) return send(413, { error: "The conversation is too long. Start a new chat." });
      chunks.push(chunk);
    }
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {}
    const provider = body?.provider === undefined ? "openrouter" : body.provider;
    if (!["openai", "claude", "openrouter", "neuraldeep"].includes(provider)) return send(400, { error: "Choose an available API connection." });
    if (req.url === "/api/desktop/direct-chat/models") {
      return send(200, { models: await listModels(provider, body?.key) });
    }
    const last = Array.isArray(body?.messages) ? body.messages.at(-1) : null;
    if (last?.role !== "user" || typeof last.content !== "string" || !last.content.trim()) {
      return send(400, { error: "Enter a message to send." });
    }
    const { model, key } = body;
    // Keep the text-only role format for models that accept only user/assistant turns.
    // This preference is sent to the provider. Saved messages retain the user's wording.
    const messages = [...body.messages.slice(0, -1), {
      ...last, content: "Reply in English unless I explicitly request another language.\n\n" + last.content,
    }];
    const auth = { apiKey: key, signal: abort.signal };
    const answer = provider === "openai" ? await requestOpenAI(model, messages, auth) :
      await requestModel(configure({ childModelProvider: provider, childModelId: model }), { messages }, auth);
    const text = answer.content.filter(block => block.type === "text").map(block => block.text).join("\n\n").trim();
    if (!text) return send(502, { error: "The model returned no text. Try another message." });
    return send(200, { text });
  } catch (error) {
    const errors = {
      provider_pending_auth: [401, "Check the API key for the selected provider."],
      provider_rate_limited: [429, "The provider is rate limiting this key. Try again later."],
      provider_billing_required: [402, "Check the API billing balance for this key."],
      child_provider_configuration_invalid: [400, "Choose a model or enter its full ID for this connection."],
      provider_chat_model_invalid: [400, "Choose an OpenAI text chat model available to this key."],
      runtime_identity_mismatch: [422, "The provider returned a different model. Choose a specific model ID and retry."],
      provider_input_invalid: [400, "Check your message or start a shorter conversation."],
      provider_output_limit: [422, "The model reached its response limit. Try a shorter question."],
      provider_timeout: [504, "The provider timed out."],
    };
    const [status, message] = errors[error?.code] || [502, "The model could not finish this request. Check the model, key and provider balance."];
    if (!res.destroyed) send(status, { error: message });
  }
}
