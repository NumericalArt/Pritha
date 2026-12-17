// Shipped with the desktop UI so a clean install can answer setup questions offline.
const answers = {
  start: {
    en: "For a first text conversation, choose OpenRouter, OpenAI, Claude or NeuralDeep in Connection. If you already have an API key, select its provider. For a free model, start with OpenRouter. You can also browse Knowledge offline. What would you like to connect?",
    ru: "Для первого текстового разговора выберите OpenRouter, OpenAI, Claude или NeuralDeep в списке Connection. Если ключ уже есть, выберите выдавшего его провайдера. Для бесплатной модели начните с OpenRouter. Раздел Knowledge доступен без интернета. Что хотите подключить?",
  },
  keys: {
    en: "Choose the service that issued your key in Connection. For an OpenAI project key, choose OpenAI · API. For an Anthropic workspace key, choose Claude · Anthropic API. Paste the key in the password field, click Find models, pick a text model and press Send. The provider handles any API charges.",
    ru: "В списке Connection выберите сервис, который выдал ключ. Для ключа проекта OpenAI выберите OpenAI · API, для ключа рабочего пространства Anthropic — Claude · Anthropic API. Вставьте ключ в защищённое поле, нажмите Find models, выберите текстовую модель и нажмите Send. Расходы на API учитываются у провайдера.",
  },
  openrouter: {
    en: "1. Choose OpenRouter · API and open Get an API key. Sign in or create an OpenRouter account and create a personal API key.\n2. Paste it into the OpenRouter API key field. Select Only free models, then Find models. Choose a specific model whose ID ends in :free. Free requests have provider limits.\n3. Type your message and press Send. If no free model is listed, try again later.",
    ru: "1. Выберите OpenRouter · API и нажмите Get an API key. Войдите или создайте аккаунт OpenRouter, затем создайте личный API-ключ.\n2. Вставьте его в поле OpenRouter API key. Включите Only free models и нажмите Find models. Выберите конкретную модель с окончанием :free. У бесплатных запросов есть лимиты.\n3. Напишите сообщение и нажмите Send. Если бесплатных моделей нет в списке, попробуйте позже.",
  },
  openai: {
    en: "1. Choose OpenAI · API. Get an API key opens the OpenAI Platform keys page. An existing OpenAI project key works if its project has API access and billing.\n2. Paste the key in OpenAI API key, click Find models and choose a text chat model.\n3. Write a message and press Send. For a ChatGPT account sign-in, choose Codex · App Server instead.",
    ru: "1. Выберите OpenAI · API. Ссылка Get an API key откроет страницу ключей OpenAI Platform. Подойдёт существующий ключ проекта с доступом к API и оплатой запросов.\n2. Вставьте его в OpenAI API key, нажмите Find models и выберите текстовую модель.\n3. Напишите сообщение и нажмите Send. Для входа с аккаунтом ChatGPT выберите Codex · App Server.",
  },
  claude: {
    en: "1. Choose Claude · Anthropic API. Use a developer API key from an Anthropic workspace with API billing, or click Get an API key to create one.\n2. Enter it in Claude API key, click Find models and choose a Claude model.\n3. Write a message and press Send. For tools, configure Claude Code in Settings → Providers.",
    ru: "1. Выберите Claude · Anthropic API. Подойдёт API-ключ разработчика из рабочего пространства Anthropic с оплатой API. Создать ключ можно через Get an API key.\n2. Вставьте ключ в Claude API key, нажмите Find models и выберите модель Claude.\n3. Напишите сообщение и нажмите Send. Для инструментов настройте Claude Code в Settings → Providers.",
  },
  neuraldeep: {
    en: "Choose NeuralDeep · API. Enter your NeuralDeep key in its API key field, click Find models, choose a text model and press Send. Get an API key opens the provider’s site. You can check task access separately in Settings → Providers.",
    ru: "Выберите NeuralDeep · API. Вставьте свой ключ NeuralDeep в поле API key, нажмите Find models, выберите текстовую модель и нажмите Send. Get an API key откроет сайт провайдера. Доступ для задач проверяется в Settings → Providers.",
  },
  codex: {
    en: "Choose Codex · App Server. This uses a compatible installed Codex app or CLI. Click Check connection. If sign-in is needed, click Sign in with ChatGPT, finish in the browser, then return and check the connection again. Write to Codex opens Task Chat once this desktop profile is ready.",
    ru: "Выберите Codex · App Server. Нужен установленный совместимый Codex или Codex CLI. Нажмите Check connection. При необходимости нажмите Sign in with ChatGPT и завершите вход в браузере. Вернитесь и повторите проверку. После подключения Write to Codex откроет Task Chat.",
  },
  local: {
    en: "Knowledge and this setup guide work offline. Local model tasks on macOS need a supported model, a configured local model server and a compatible Codex CLI. Once these are installed, select the configured model source in Settings → Providers → Local and check its readiness for Task Chat.",
    ru: "Knowledge и этот справочник работают без сети. Для задач с локальной моделью на macOS нужны модель, настроенный локальный сервер модели и совместимый Codex CLI. После установки выберите настроенный источник модели в Settings → Providers → Local и проверьте его готовность к Task Chat.",
  },
  tasks: {
    en: "Use Connect & chat to discuss your idea. When you need files or tools, click Continue in Task Chat. Review the conversation in the draft and select a ready task provider and workspace before sending. If none is ready, open Settings → Providers to see its runtime and sign-in requirements. Return to Task Chat in this window to resume the draft.",
    ru: "Обсудите идею в Connect & chat. Когда понадобятся файлы или инструменты, нажмите «Продолжить в Task Chat» (Continue in Task Chat). Проверьте текст черновика, выберите готового провайдера задач и рабочую папку. Если подключение ещё не готово, откройте Settings → Providers, чтобы увидеть требования к программе и входу. Вернитесь в Task Chat в этом окне к сохранённому черновику.",
  },
  troubleshooting: {
    en: "If the key is rejected, check that it belongs to the provider selected in Connection and re-enter it in the password field. If Find models returns no usable model, check model access and API billing in that account. For a rate limit, wait for the provider’s quota to reset. For a task runtime or sign-in error, open Settings → Providers.",
    ru: "Если ключ отклонён, проверьте, что в Connection выбран выдавший его провайдер, и введите ключ в защищённое поле. Если Find models не находит моделей, проверьте доступ и баланс API в аккаунте. При ограничении частоты дождитесь восстановления квоты. Ошибки подключения для задач показаны в Settings → Providers.",
  },
  control: {
    en: "Knowledge searches the local library offline. Agents shows the agents in this installation and can be empty on first launch. Settings → Providers shows which task connections are ready. Voice needs a configured voice provider and microphone access. Dev shows diagnostics.",
    ru: "Knowledge ищет по локальной библиотеке без интернета. В Agents видны агенты этой установки, при первом запуске список может быть пуст. В Settings → Providers можно проверить подключения для задач. Для Voice нужны голосовой провайдер и доступ к микрофону. В Dev доступна диагностика.",
  },
};

export type Topic = keyof typeof answers;
export type GuideTurn = { question: string; topic: Topic; language: "en" | "ru" };
export const answerFor = (turn: GuideTurn) => answers[turn.topic][turn.language];
export function isGuideTurn(value: GuideTurn) {
  return value && typeof value.question === "string" && Object.hasOwn(answers, value.topic) &&
    (value.language === "en" || value.language === "ru");
}

export function guideTurn(question: string, previous?: GuideTurn): GuideTurn {
  const language = /[а-яё]/i.test(question) ? "ru" : /\b(how|what|why|where|can|connect|please)\b/i.test(question) ? "en" : previous?.language ?? "en";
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
  return { question, language, topic };
}
