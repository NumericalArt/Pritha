"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ACCESS_MODE_CHANGED_EVENT, preferredAccessMode, readStoredAccessMode } from "@/lib/access-mode";
import { agentHome, resolveBrowserLink, type BrowserAgent, type BrowserEnvironment, type BrowserPage } from "@/lib/agent-browser";
import { useControlCenterStatus } from "@/components/shell/ControlCenterStatusProvider";
import { BrowserContext } from "./BrowserLinks";
import { BrowserWorkspace } from "./BrowserWorkspace";
import { nativeBrowser, type NativePageEvent } from "./native-view";

export type BrowserTab = { key: string; trail: BrowserPage[]; index: number; revision: number };
type Tabs = { items: BrowserTab[]; selected: string };
function blank(key: string): BrowserTab { return { key, trail: [], index: -1, revision: 0 }; }
export function AgentBrowserProvider({ children }: { children: ReactNode }) {
  const { status } = useControlCenterStatus();
  const [origin, setOrigin] = useState("");
  const [mode, setMode] = useState<ReturnType<typeof readStoredAccessMode>>();
  const [visible, setVisible] = useState(false);
  const [tabs, setTabs] = useState<Tabs>({ items: [blank("start")], selected: "start" });
  const opener = useRef<HTMLElement | null>(null);
  const sequence = useRef(0);
  const nativeLocations = useRef(new Map<string, string>());
  const [index, setIndex] = useState<BrowserAgent[] | null>(null);
  const [indexAccess, setIndexAccess] = useState<BrowserEnvironment["access"]>();
  const [indexError, setIndexError] = useState(false);
  const [openedAgent, setOpenedAgent] = useState<BrowserAgent>();
  const request = useRef<Promise<{ agents: BrowserAgent[]; access: BrowserEnvironment["access"] }> | null>(null);
  const environment = useMemo<BrowserEnvironment>(() => {
    const agents = index || [];
    const access = indexAccess || status.access;
    return { origin, mode: preferredAccessMode(access, mode), access,
      agents: openedAgent && !index ? [openedAgent] : agents };
  }, [origin, mode, status.access, index, indexAccess, openedAgent]);
  const prepare = useCallback(async (fresh = false): Promise<BrowserEnvironment> => {
    if (index && !fresh) return environment;
    if (!request.current) {
      setIndexError(false);
      request.current = fetch("/api/agents?view=browser", { cache: "no-store" }).then(async response => {
        if (!response.ok) throw new Error("browser_routes_unavailable");
        const result: Pick<BrowserEnvironment, "agents" | "access"> = await response.json();
        if (!Array.isArray(result.agents) || !result.access) throw new Error("browser_routes_invalid");
        setIndex(result.agents);
        setIndexAccess(result.access);
        return result;
      }).catch(error => { setIndexError(true); throw error; }).finally(() => { request.current = null; });
    }
    const result = await request.current;
    return { ...result, origin: location.origin, mode: preferredAccessMode(result.access, readStoredAccessMode()) };
  }, [environment, index]);
  useEffect(() => {
    setOrigin(location.origin);
    const refresh = () => setMode(readStoredAccessMode());
    const observed = (event: Event) => {
      const state = (event as CustomEvent<NativePageEvent>).detail;
      if (state?.action === "state" && nativeBrowser()) nativeLocations.current.set(state.tab, state.href);
    };
    refresh();
    window.addEventListener(ACCESS_MODE_CHANGED_EVENT, refresh);
    window.addEventListener("pritha:native-browser", observed);
    return () => {
      window.removeEventListener(ACCESS_MODE_CHANGED_EVENT, refresh);
      window.removeEventListener("pritha:native-browser", observed);
    };
  }, []);

  const resolve = useCallback((href: string, homeAgentId?: string, hint?: BrowserAgent) => {
    if (!environment.origin) return undefined;
    if (!index && !hint) return undefined;
    const env = hint ? { ...environment, agents: [...environment.agents.filter(a => a.id !== hint.id), hint] } : environment;
    const agent = homeAgentId && env.agents.find(item => item.id === homeAgentId);
    return agent ? agentHome(agent, env) : resolveBrowserLink(href, env);
  }, [environment, index]);
  const show = useCallback(() => {
    if (!visible) opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setVisible(true);
    void prepare().catch(() => {});
  }, [visible, prepare]);
  const open = useCallback((page: BrowserPage, resume = false, reuseWebsite = false, hint?: BrowserAgent, userGesture = true) => {
    if (hint) setOpenedAgent(hint);
    if (userGesture && !page.embed && !nativeBrowser()) {
      window.open(page.href, "_blank", "noopener,noreferrer");
      return;
    }
    const serial = ++sequence.current;
    setTabs(previous => {
      const active = previous.items.find(item => item.key === previous.selected);
      const reusable = active && (!active.trail.length || (reuseWebsite && !active.trail[active.index]?.agentId));
      const key = page.agentId ? "agent:" + page.agentId : reusable ? active.key : "web:" + serial;
      const existing = previous.items.find(item => item.key === key);
      const items = previous.items.filter(item => item.key === key || item.key !== active?.key || active.trail.length);
      const last = existing?.trail[existing.index];
      const liveHref = nativeLocations.current.get(key);
      const currentAgent = !liveHref || resolveBrowserLink(liveHref, environment)?.agentId === page.agentId;
      if (existing && last?.kind === page.kind && ((resume && currentAgent && last.connection === page.connection) || (liveHref || last.href) === page.href)) return { items, selected: key };
      const tab = existing || blank(key);
      const trail = [...tab.trail.slice(0, tab.index + 1), page];
      const updated = { key, trail, index: trail.length - 1, revision: serial };
      return { items: existing ? items.map(item => item.key === key ? updated : item) : [...items, updated], selected: key };
    });
    show();
  }, [environment, show]);
  const actions = useMemo(() => ({ show, open, resolve, prepare }), [show, open, resolve, prepare]);
  function closeTab(key: string) {
    nativeLocations.current.delete(key);
    nativeBrowser()?.postMessage({ action: "close", tab: key });
    setTabs(previous => {
      const index = previous.items.findIndex(item => item.key === key);
      const items = previous.items.filter(item => item.key !== key);
      if (!items.length) items.push(blank("start"));
      return { items, selected: previous.selected === key ? items[Math.max(0, Math.min(index, items.length - 1))].key : previous.selected };
    });
  }
  function navigate(step: number) {
    setTabs(previous => ({ ...previous, items: previous.items.map(tab => {
      if (tab.key !== previous.selected) return tab;
      return { ...tab, index: Math.max(0, Math.min(tab.trail.length - 1, tab.index + step)), revision: tab.revision + 1 };
    }) }));
  }
  return <BrowserContext.Provider value={actions}>
    {children}
    <BrowserWorkspace visible={visible} tabs={tabs.items} selected={tabs.selected} environment={environment} prepare={prepare} indexState={indexError ? "error" : index ? "ready" : "loading"}
      onDismiss={() => { setVisible(false); requestAnimationFrame(() => { if (opener.current?.isConnected) opener.current.focus({ preventScroll: true }); }); }}
      onOpen={open} onSelect={key => setTabs(previous => ({ ...previous, selected: key }))} onCloseTab={closeTab} onNavigate={navigate}
      onNew={() => {
        const key = "new:" + ++sequence.current;
        setTabs(previous => ({ items: [...previous.items, blank(key)], selected: key }));
      }} />
  </BrowserContext.Provider>;
}
