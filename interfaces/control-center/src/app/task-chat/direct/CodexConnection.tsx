"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { RuntimeStatus } from "@/lib/codex-chat/types";
import styles from "./direct.module.css";

export function CodexConnection() {
  const [runtime, setRuntime] = useState<RuntimeStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [loginUrl, setLoginUrl] = useState("");
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  const check = useCallback(async (login = false) => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller; setBusy(true); setError("");
    try {
      const response = await fetch(login ? "/api/desktop/codex-login" : "/api/codex-chat/v1/runtime?connectorId=codex", {
        ...(login ? { method: "POST", headers: { "content-type": "application/json" }, body: "{}" } : {}),
        cache: "no-store", signal: controller.signal,
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message || "Codex is unavailable.");
      if (login) setLoginUrl(result.data.url);
      else {
        setRuntime(result.data);
        if (result.data.desktopCodexAccount === "connected") setLoginUrl("");
      }
    } catch (cause) {
      if (!controller.signal.aborted) { setRuntime(null); setLoginUrl(""); setError(cause instanceof Error ? cause.message : "Codex could not be checked."); }
    } finally { if (active.current === controller) { active.current = null; setBusy(false); } }
  }, []);
  useEffect(() => {
    void check();
    const onFocus = () => void check();
    window.addEventListener("focus", onFocus);
    return () => { active.current?.abort(); active.current = null; window.removeEventListener("focus", onFocus); };
  }, [check]);
  const account = runtime?.desktopCodexAccount;
  const warning = runtime?.providers.find(p => p.providerId === runtime.effectiveProvider)?.warning;
  return <div className={styles.form}>
    <p>Use your installed Codex app or CLI with this Pritha profile. Sign in through your browser to start a Task Chat.</p>
    <p role="status">{error || (busy ? "Checking Codex…" : account === "connected" && runtime?.availability === "ready"
      ? "Codex is connected." : warning || "Install a compatible Codex application, or choose an API connection above.")}</p>
    <div className={styles.actions}>
      {account === "connected" && runtime?.availability === "ready" && <a className="primary-action-button" href="/task-chat?newProvider=codex">Write to Codex</a>}
      {loginUrl ? <a href={loginUrl} target="_blank" rel="noreferrer" className="primary-action-button">Continue in browser</a>
        : account === "sign-in" && <button type="button" disabled={busy} className="primary-action-button" onClick={() => void check(true)}>Sign in with ChatGPT</button>}
      <button type="button" disabled={busy} className="outline-button" onClick={() => void check()}>Check connection</button>
    </div>
  </div>;
}
