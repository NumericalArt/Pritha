"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { MessageCircleQuestion, X } from "lucide-react";
import { screenForPath, screens, type Screen } from "@/lib/assistant-guide";
import { SetupGuide } from "@/app/task-chat/direct/SetupGuide";
import { AssistantConversation } from "./AssistantPanel";
import { PageAssistantProvider, useAssistant } from "./AssistantProvider";
import styles from "@/app/task-chat/direct/direct.module.css";

const HelpContext = createContext<(trigger: HTMLButtonElement) => void>(() => {});
export function HelpButton({ mobile = false }: { mobile?: boolean }) {
  const open = useContext(HelpContext);
  return <button type="button" className={mobile ? "mobile-nav-item" : "nav-item"} onClick={event => open(event.currentTarget)} aria-haspopup="dialog">
    <span className={mobile ? "mobile-nav-icon" : "nav-icon"}><MessageCircleQuestion aria-hidden size={mobile ? 21 : 20} /></span>
    <span>Help</span>
  </button>;
}

export function PageHelp({ children, desktop }: { children: ReactNode; desktop: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const path = usePathname();
  const screen = screenForPath(path);
  useEffect(() => { if (open && !dialog.current?.open) dialog.current?.showModal(); }, [open]);
  function show(button: HTMLButtonElement) {
    trigger.current = button;
    setOpen(true);
  }
  function close() { dialog.current?.close(); }
  function onClose() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
    trigger.current = null;
  }
  return <HelpContext.Provider value={show}>
    {children}
    <PageAssistantProvider active={open}>{open && <dialog ref={dialog} className={styles.helpDialog} aria-labelledby="pritha-page-help" onClose={onClose}>
      <div className={styles.helpHeading}><h2 id="pritha-page-help">Help for {screens[screen].title}</h2>
        <button type="button" className="outline-button" autoFocus aria-label="Close Help" onClick={close}><X size={18} /></button></div>
      <p>{screens[screen].guide}</p>
      <HelpContents screen={screen} close={close} desktop={desktop} />
    </dialog>}</PageAssistantProvider>
  </HelpContext.Provider>;
}

function HelpContents({ screen, close, desktop }: { screen: Screen; close: () => void; desktop: boolean }) {
  const assistant = useAssistant();
  const router = useRouter();
  const assigned = assistant.connection?.source === "assignment";
  return <>
      {assistant.connection ? <AssistantConversation screen={screen} /> : assistant.error && <p role="status">{assistant.error}</p>}
      <details open={!assistant.connection} className={styles.guideDetails}><summary>Offline setup guide</summary>
        <SetupGuide screen={screen} connect={provider => {
          close();
          router.push(provider === "codex" ? (desktop ? "/task-chat/direct?connect=codex" : "/settings") :
            "/task-chat/direct?assistantProvider=" + provider);
        }} /></details>
      <Link className={assistant.connection ? "outline-button" : "primary-action-button"} href={assigned ? "/settings#providers" : "/task-chat/direct?connect=help&manage=assistant"} onClick={close}>
        {assigned ? "Manage Page Help assignment" : assistant.connection ? "Manage assistant connection" : "Set up your assistant"}</Link>
  </>;
}
