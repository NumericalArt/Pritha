// The direct text surface receives only what the operator submits. It cannot
// read workspace files, run tools, or start a provider CLI.
export async function directChat(req, res, origin, { configure, requestModel }) {
  const send = (status, data) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(data));
  };
  if (req.method !== "POST" || req.headers.origin !== origin || !/^application\/json\b/i.test(req.headers["content-type"] || "")) {
    return send(403, { error: "Open OpenRouter chat in Pritha to send a message." });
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
    if (!body || !Array.isArray(body.messages) || body.messages.at(-1)?.role !== "user") {
      return send(400, { error: "Enter a message to send." });
    }
    const { model, key, messages } = body;
    const configuration = configure({ childModelProvider: "openrouter", childModelId: model });
    const answer = await requestModel(configuration, { messages }, { apiKey: key, signal: abort.signal });
    return send(200, { text: answer.content[0].text });
  } catch (error) {
    const errors = {
      provider_pending_auth: [401, "Check your OpenRouter API key."],
      provider_rate_limited: [429, "OpenRouter is rate limiting this key. Try again later."],
      child_provider_configuration_invalid: [400, "Enter the full OpenRouter model ID, including its provider."],
      provider_input_invalid: [400, "Check your message or start a shorter conversation."],
      provider_output_limit: [422, "The model reached its response limit. Try a shorter question."],
      provider_timeout: [504, "The provider timed out."],
    };
    const [status, message] = errors[error?.code] || [502, "The model could not finish this request. Check the model, key and provider balance."];
    if (!res.destroyed) send(status, { error: message });
  }
}
