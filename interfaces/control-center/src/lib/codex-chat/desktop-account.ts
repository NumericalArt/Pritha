type AccountConnection = { request(method: string, params: unknown): Promise<unknown> };
export type DesktopCodexAccount = "connected" | "sign-in" | "unknown";

export async function readDesktopCodexAccount(connection: AccountConnection): Promise<DesktopCodexAccount> {
  const result = await connection.request("account/read", { refreshToken: false }) as {
    account?: { type?: string } | null; requiresOpenaiAuth?: boolean;
  } | null;
  if (result?.account?.type || result?.requiresOpenaiAuth === false) return "connected";
  if (result?.account === null && result.requiresOpenaiAuth === true) return "sign-in";
  return "unknown";
}

export async function startDesktopCodexLogin(connection: AccountConnection): Promise<string> {
  const result = await connection.request("account/login/start", { type: "chatgpt" }) as {
    type?: string; authUrl?: string;
  } | null;
  if (result?.type === "chatgpt" && typeof result.authUrl === "string") {
    const url = new URL(result.authUrl);
    if (url.origin === "https://auth.openai.com" && !url.username && !url.password) return url.href;
  }
  throw new Error("Codex did not return an OpenAI sign-in page.");
}

export const desktopAccountMessage = {
  "sign-in": "Sign in to Codex for this Pritha installation.",
  unknown: "Pritha could not verify the Codex account. Check the connection and try again.",
};
