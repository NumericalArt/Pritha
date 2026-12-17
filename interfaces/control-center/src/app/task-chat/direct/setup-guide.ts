// Shipped with the desktop UI so a clean install can answer setup questions offline.
const answers = {
  start: "For a first text conversation, choose OpenRouter, OpenAI, Claude or NeuralDeep in Connection. If you already have an API key, select its provider. For a free model, start with OpenRouter. You can also browse Knowledge offline. What would you like to connect?",
  keys: "Choose the service that issued your key in Connection. For an OpenAI project key, choose OpenAI · API. For an Anthropic workspace key, choose Claude · Anthropic API. Paste the key in the password field, click Find models, pick a text model and press Send. The provider handles any API charges.",
  openrouter: "1. Choose OpenRouter · API and open Get an API key. Sign in or create an OpenRouter account and create a personal API key.\n2. Paste it into the OpenRouter API key field. Select Only free models, then Find models. Choose a specific model whose ID ends in :free. Free requests have provider limits.\n3. Type your message and press Send. If no free model is listed, try again later.",
  openai: "1. Choose OpenAI · API. Get an API key opens the OpenAI Platform keys page. An existing OpenAI project key works if its project has API access and billing.\n2. Paste the key in OpenAI API key, click Find models and choose a text chat model.\n3. Write a message and press Send. For a ChatGPT account sign-in, choose Codex · App Server instead.",
  claude: "1. Choose Claude · Anthropic API. Use a developer API key from an Anthropic workspace with API billing, or click Get an API key to create one.\n2. Enter it in Claude API key, click Find models and choose a Claude model.\n3. Write a message and press Send. For tools, configure Claude Code in Settings → Providers.",
  neuraldeep: "Choose NeuralDeep · API. Enter your NeuralDeep key in its API key field, click Find models, choose a text model and press Send. Get an API key opens the provider’s site. You can check task access separately in Settings → Providers.",
  codex: "Choose Codex · App Server. This uses a compatible installed Codex app or CLI. Click Check connection. If sign-in is needed, click Sign in with ChatGPT, finish in the browser, then return and check the connection again. Write to Codex opens Task Chat once this desktop profile is ready.",
  local: "Knowledge and this setup guide work offline. Local model tasks on macOS need a supported model, a configured local model server and a compatible Codex CLI. Once these are installed, select the configured model source in Settings → Providers → Local and check its readiness for Task Chat.",
  tasks: "Use Connect & chat to discuss your idea. When you need files or tools, click Continue in Task Chat. Review the conversation in the draft and select a ready task provider and workspace before sending. If none is ready, open Settings → Providers to see its runtime and sign-in requirements. Return to Task Chat in this window to resume the draft.",
  troubleshooting: "If the key is rejected, check that it belongs to the provider selected in Connection and re-enter it in the password field. If Find models returns no usable model, check model access and API billing in that account. For a rate limit, wait for the provider’s quota to reset. For a task runtime or sign-in error, open Settings → Providers.",
  control: "Knowledge searches the local library offline. Agents shows the agents in this installation and can be empty on first launch. Settings → Providers shows which task connections are ready. Voice needs a configured voice provider and microphone access. Dev shows diagnostics.",
};

export type Topic = keyof typeof answers;
// The v1 session format includes the language of the original guide turn.
export type GuideTurn = { question: string; topic: Topic; language: "en" | "ru" };
export const answerFor = (turn: GuideTurn) => answers[turn.topic];
export function isGuideTurn(value: GuideTurn) {
  return value && typeof value.question === "string" && Object.hasOwn(answers, value.topic) &&
    (value.language === "en" || value.language === "ru");
}

export function guideTurn(question: string, previous?: GuideTurn): GuideTurn {
  const rules: [RegExp, Topic][] = [
    [/401|403|402|429|reject|invalid|rate.limit|quota|error|fail|ошиб|лимит|отклон|не работает|не находит/i, "troubleshooting"],
    [/openrouter|open router|опенроут|free|бесплат/i, "openrouter"],
    [/anthropic|claude|антропик|клод/i, "claude"],
    [/neuraldeep|нейралдип/i, "neuraldeep"],
    [/codex|chatgpt|кодекс/i, "codex"],
    [/openai|open ai|опенай/i, "openai"],
    [/local model|ollama|lm studio|локальн\S* модел/i, "local"],
    [/task chat|\bfiles?\b|\btools?\b|workspace|файл|инструмент|задач|перенес|перенос/i, "tasks"],
    [/knowledge|offline|no internet|without internet|офлайн|без интернет|нет интернет|библиотек/i, "control"],
    [/(?:no |without |don['’]t have |do not have ).{0,30}(?:\bkeys?\b|\baccounts?\b)|(?:нет|без).{0,30}(?:ключ|аккаунт)|(?:ключ\S*|аккаунт\S*)\s+нет/i, "openrouter"],
    [/control center|settings|voice|agents|diagnostic|голос|агент|настроек/i, "control"],
  ];
  const match = rules.find(([pattern]) => pattern.test(question));
  const followup = /key|model|where|next|ключ|модел|дальше|куда|где/i.test(question);
  const topic = match?.[1] ?? (followup && previous && previous.topic !== "start" ? previous.topic :
    /key|ключ/i.test(question) ? "keys" : "start");
  return { question, topic, language: "en" };
}
