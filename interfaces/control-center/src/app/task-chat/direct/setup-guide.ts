// Shipped with the desktop UI so a clean install can answer setup questions offline.
import { screens, type Screen } from "@/lib/assistant-guide";
const answers = {
  start: "For a first conversation, stay in the offline guide or choose the service that issued your key under Assistant provider. Use Activate assistant to keep it available from Help. OpenRouter can use a free model with your own account.",
  keys: "Select the service that issued your key under Assistant provider. Paste it in Assistant API key, then select Activate assistant. If you already configured a compatible key in this installation, select Use a key from Settings. The provider handles any API charges.",
  openrouter: "Sign in or create an OpenRouter account using the API key link, then create a personal API key. Select OpenRouter under Assistant provider, enter the key and keep Free models only selected. Activate assistant selects an available model ending in :free. Free requests have provider limits.",
  openai: "Choose OpenAI under Assistant provider. An existing OpenAI project key works if its project has API access and billing. Follow the API key link if needed, paste it in Assistant API key and select Activate assistant.",
  claude: "Choose Anthropic (Claude) under Assistant provider. Use an Anthropic developer key from a workspace with API billing, or follow the key link to create one. Paste it in Assistant API key and select Activate assistant. For tools, configure Claude Code in Settings → Providers.",
  neuraldeep: "Choose NeuralDeep under Assistant provider, enter the key from your NeuralDeep account and select Activate assistant. Pritha selects an available chat model. Settings → Providers shows readiness for tools in Task Chat.",
  codex: "In Desktop, expand Other chat connections and choose Codex · App Server. Click Check connection for your installed Codex app or CLI. If prompted, click Sign in with ChatGPT, finish in the browser, then return and check the connection again. Write to Codex opens Task Chat. In a source installation, open Settings → Providers to check Codex readiness.",
  local: "This setup guide works offline. In Desktop you can also search Knowledge offline. Local model tasks on macOS need a supported model, a configured local model server and a compatible Codex CLI. Select the configured model source in Settings → Providers → Local and check its readiness for Task Chat.",
  tasks: "Use Connect & chat to discuss your idea. When you need files or tools, click Continue in Task Chat. Review the conversation in the draft and select a ready task provider and workspace before sending. If none is ready, open Settings → Providers to see its runtime and sign-in requirements. Return to Task Chat in this window to resume the draft.",
  troubleshooting: "If activation fails, check that Assistant provider matches the service that issued the key. If the account has no compatible model, check model access and billing with the provider. Keep Free models only selected for free OpenRouter chat. If you reach a rate limit, wait for the provider’s quota to reset. For Task Chat runtime or sign-in errors, open Settings → Providers.",
  control: "Agents shows the agents in this installation. Settings → Providers shows task connection readiness. Voice uses a configured voice provider and microphone access. Dev shows diagnostics. Help explains the screen you are on. In Desktop, Knowledge also searches your local library offline.",
};

export type Topic = keyof typeof answers;
// The v1 session format includes the language of the original guide turn.
export type GuideTurn = { question: string; topic: Topic; language: "en" | "ru"; screen?: Screen };
export const answerFor = (turn: GuideTurn) => turn.screen && Object.hasOwn(screens, turn.screen) ? screens[turn.screen].guide : answers[turn.topic];
export function isGuideTurn(value: GuideTurn) {
  return value && typeof value.question === "string" && Object.hasOwn(answers, value.topic) &&
    (value.language === "en" || value.language === "ru");
}

export function guideTurn(question: string, previous?: GuideTurn, screen?: Screen): GuideTurn {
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
  if (screen && /this (?:page|screen)|what can I do here|эт(?:ой|от|ом) (?:страниц|экран)/i.test(question)) return { question, topic: "control", language: "en", screen };
  const match = rules.find(([pattern]) => pattern.test(question));
  const followup = /key|model|where|next|ключ|модел|дальше|куда|где/i.test(question);
  const topic = match?.[1] ?? (followup && previous && previous.topic !== "start" ? previous.topic :
    /key|ключ/i.test(question) ? "keys" : "start");
  return { question, topic, language: "en", ...(!match && topic === "start" && screen ? { screen } : {}) };
}
