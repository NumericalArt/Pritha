export type { AssistantConnection, AssistantProvider } from "../../../../scripts/lib/pritha-assistant.mjs";
export const connections = {
  openai: { label: "OpenAI · API", name: "OpenAI", keys: "https://platform.openai.com/api-keys" },
  claude: { label: "Claude · Anthropic API", name: "Claude", keys: "https://platform.claude.com/settings/keys" },
  openrouter: { label: "OpenRouter · API", name: "OpenRouter", keys: "https://openrouter.ai/settings/keys" },
  neuraldeep: { label: "NeuralDeep · API", name: "NeuralDeep", keys: "https://neuraldeep.ru" },
} as const;

export const screens = {
  connect: {
    title: "Connect & chat",
    guide: "Ask the offline guide about setup. To activate your Pritha assistant, choose the service that issued your API key and select Activate assistant. Choose a direct chat provider, transport and model in Settings under Function assignments. Use Continue in Task Chat when you need files or tools.",
  },
  agents: {
    title: "Agents",
    guide: "Open an agent card to see its purpose, verification and service controls. Choose Browser to find an agent or open a report. Back to Agents returns to your list. An empty list is normal on a fresh installation. Start a Local factory conversation in Task Chat to create an agent.",
  },
  agent: {
    title: "Agent details",
    guide: "Review this agent’s Contract, verification and service status on its card. A verified API agent can offer Try this agent. Check the service status and the requirements shown beside a disabled control.",
  },
  tasks: {
    title: "Task Chat",
    guide: "Choose a workspace and a ready provider, write a request and attach files in the composer. Queue holds a follow-up until the current turn finishes. Steer now is available on supported models. After an interrupted send, Check history looks up the original message.",
  },
  voice: {
    title: "Voice",
    guide: "Choose a voice connection and allow microphone access when you start a session. If the connection needs setup, open Settings and review the voice provider. Opening Help leaves your voice controls in place.",
  },
  settings: {
    title: "Settings",
    guide: "Open Providers to review model access, sign-in requirements and readiness for Task Chat. Under Function assignments, choose the provider, transport and model for Connect & Chat and Page Help independently. Under General, Pritha updates checks for new releases. Use Connect & chat to manage your shared assistant.",
  },
  knowledge: {
    title: "Knowledge",
    guide: "Enter a word or phrase in Search local knowledge, then open a result to read its source. Try bootstrap to find setup instructions. Search works offline.",
  },
  dev: {
    title: "Dev",
    guide: "Use the read-only diagnostics to inspect the Control Center, runtime and health checks. Open Settings to change a connection.",
  },
  home: {
    title: "Pritha",
    guide: "Use Connect & chat for setup and help, Task Chat for files and tools, and Agents to inspect your agents. Open Settings to check provider readiness.",
  },
} as const;

export type Screen = keyof typeof screens;
export function screenForPath(path: string): Screen {
  if (path === "/task-chat/direct") return "connect";
  if (path.startsWith("/agents/") && path !== "/agents/") return "agent";
  switch (path.split("/")[1]) {
    case "agents": return "agents";
    case "task-chat": case "codex": return "tasks";
    case "voice": return "voice";
    case "settings": return "settings";
    case "knowledge": return "knowledge";
    case "dev": return "dev";
    default: return "home";
  }
}

export function assistantGuide(screen: unknown, currentPageOnly = false) {
  const page = typeof screen === "string" && Object.hasOwn(screens, screen) ? screens[screen as Screen] : screens.home;
  return [
    "You are the Pritha assistant. Answer in English unless the user asks for another language. Give short, concrete steps using the controls in this guide. If a screen, setting or live status is unknown, say so. You can explain the UI and suggest Continue in Task Chat for files or actions. Never request an API key in chat.",
    "Current screen: " + page.title,
    ...(currentPageOnly ? [page.guide] : Object.values(screens).map(entry => entry.title + ": " + entry.guide)),
  ].join("\n");
}
