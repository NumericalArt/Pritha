"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { MessageCircleQuestion, X } from "lucide-react";
import { screenForPath, screens } from "@/lib/assistant-guide";
import { SetupGuide } from "@/app/task-chat/direct/SetupGuide";
import { AssistantConversation } from "./AssistantPanel";
import { useAssistant } from "./AssistantProvider";
import styles from "@/app/task-chat/direct/direct.module.css";

const HelpContext = createContext<() => void>(() => {});
export function HelpButton({ mobile = false }: { mobile?: boolean }) {
  const open = useContext(HelpContext);
  return <button type="button" className={mobile ? "mobile-nav-item" : "nav-item"} onClick={open} aria-haspopup="dialog">
    <span className={mobile ? "mobile-nav-icon" : "nav-icon"}><MessageCircleQuestion aria-hidden size={mobile ? 21 : 20} /></span>
    <span>Help</span>
  </button>;
}

export function PageHelp({ children, desktop }: { children: ReactNode; desktop: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const path = usePathname();
  const router = useRouter();
  const screen = screenForPath(path);
  const assistant = useAssistant();
  useEffect(() => { if (open && !dialog.current?.open) dialog.current?.showModal(); }, [open]);
  function close() { dialog.current?.close(); setOpen(false); }
  return <HelpContext.Provider value={() => setOpen(true)}>
    {children}
    {open && <dialog ref={dialog} className={styles.helpDialog} aria-labelledby="pritha-page-help" onClose={() => setOpen(false)}>
      <div className={styles.helpHeading}><h2 id="pritha-page-help">Help for {screens[screen].title}</h2>
        <button type="button" className="outline-button" autoFocus aria-label="Close Help" onClick={close}><X size={18} /></button></div>
      <p>{screens[screen].guide}</p>
      {assistant.connection && <AssistantConversation screen={screen} />}
      <details open={!assistant.connection} className={styles.guideDetails}><summary>Offline setup guide</summary>
        <SetupGuide screen={screen} connect={provider => {
          close();
          router.push(provider === "codex" ? (desktop ? "/task-chat/direct?connect=codex" : "/settings") :
            "/task-chat/direct?assistantProvider=" + provider);
        }} /></details>
      <Link className={assistant.connection ? "outline-button" : "primary-action-button"} href="/task-chat/direct?connect=help" onClick={close}>
        {assistant.connection ? "Manage assistant connection" : "Set up your assistant"}</Link>
    </dialog>}
  </HelpContext.Provider>;
}
