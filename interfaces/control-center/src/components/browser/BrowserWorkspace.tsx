"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, ExternalLink, Globe, Info, Layers, Plus, RotateCw, Search, X } from "lucide-react";
import { addressUrl, agentHome, connectionOptions, resolveBrowserLink, webUrl, type BrowserAgent, type BrowserAgentDetail, type BrowserEnvironment, type BrowserPage } from "@/lib/agent-browser";
import { AgentIcon, iconForAgent } from "@/components/agents/AgentIcon";
import { AgentStatusContent } from "@/components/agents/AgentStatusContent";
import { AgentInteraction } from "@/components/agents/AgentInteraction";
import { useControlCenterStatus } from "@/components/shell/ControlCenterStatusProvider";
import type { BrowserTab } from "./AgentBrowser";
import { nativeBrowser, useNativeViewport, type NativePageEvent } from "./native-view";
import styles from "./Browser.module.css";

type Props = {
  prepare: (fresh?: boolean) => Promise<BrowserEnvironment>;
  indexState: "loading" | "error" | "ready";
  visible: boolean; tabs: BrowserTab[]; selected: string; environment: BrowserEnvironment;
  onDismiss: () => void; onNew: () => void; onCloseTab: (key: string) => void; onSelect: (key: string) => void;
  onNavigate: (step: number) => void; onOpen: (page: BrowserPage, resume?: boolean, reuseWebsite?: boolean) => void;
};

function agentActivity(agent: BrowserAgentDetail, entries: ReturnType<typeof useControlCenterStatus>["status"]["operatorActivity"]) {
  const events = entries.filter(entry => entry.agentId === agent.id && entry.action !== "check" && entry.action !== "fleet-manual-audit")
    .map(entry => ({ time: entry.timestamp, label: entry.action.replaceAll("_", " ") + " · " + entry.result.replaceAll("_", " ") }));
  const delivery = agent.lifecycle.delivery;
  if (delivery.updatedAt) events.push({ time: delivery.updatedAt, label: "Build " + delivery.status.replaceAll("_", " ") });
  const acceptance = agent.resultReadiness?.acceptance;
  if (acceptance?.at) events.push({ time: acceptance.at, label: "Acceptance " + acceptance.status.replaceAll("_", " ") });
  return events.filter(event => Number.isFinite(Date.parse(event.time))).sort((a, b) => Date.parse(b.time) - Date.parse(a.time))[0];
}

function UnavailableRoute({ agent, page, environment, prepare, onOpen }: {
  agent: BrowserAgent; prepare: Props["prepare"]; page: BrowserPage; environment: BrowserEnvironment; onOpen: (page: BrowserPage) => void;
}) {
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState("");
  const [recovered, setRecovered] = useState<BrowserPage>();
  const external = connectionOptions(agent, page, environment).find(option => option.connection === "External");
  async function retry() {
    setChecking(true);
    setRecovered(undefined);
    try {
      const env = await prepare(true);
      const updated = env.agents.find(item => item.id === agent.id);
      if (!updated) { setMessage("This agent is no longer in this instance."); return; }
      const target = (page.requestedHref && resolveBrowserLink(page.requestedHref, env)) || agentHome(updated, env);
      if (target.agentId !== agent.id) setMessage("The agent no longer has this address.");
      else if (target.kind === "unavailable") setMessage("The route is still unavailable.");
      else if (target.embed || nativeBrowser()) onOpen(target);
      else {
        setMessage("The route is available.");
        setRecovered(target);
      }
    } catch { setMessage("Could not refresh the agent’s connection."); }
    finally { setChecking(false); }
  }
  return <div className={styles.notice}>
    <h2>{page.connection} route {recovered ? "available" : "unavailable"}</h2>
    {!recovered && <p>{agent.name} has no configured route for this device.</p>}
    <button type="button" disabled={checking} onClick={() => void retry()}>{checking ? "Checking…" : "Retry"}</button>
    {external && <button type="button" onClick={() => onOpen(external)}>Use external address</button>}
    <p role="status">{message}</p>
    {recovered && <a href={recovered.href} target="_blank" rel="noopener noreferrer">Open in new tab</a>}
  </div>;
}

function useBrowserDetail(id?: string) {
  const [result, setResult] = useState<{ id: string; agent?: BrowserAgentDetail; failed?: boolean }>();
  const [revision, retry] = useState(0);
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    setResult({ id });
    void fetch("/api/agents/" + encodeURIComponent(id) + "?view=browser", { cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error("agent_detail_unavailable");
        const { agent }: { agent: BrowserAgentDetail } = await response.json();
        if (agent.id !== id) throw new Error("agent_identity_changed");
        if (!controller.signal.aborted) setResult({ id, agent });
      }).catch(() => { if (!controller.signal.aborted) setResult({ id, failed: true }); });
    return () => controller.abort();
  }, [id, revision]);
  return { state: result?.id === id ? result : undefined, retry: () => retry(previous => previous + 1) };
}

function DetailNotice({ failed, retry }: { failed?: boolean; retry: () => void }) {
  return <div className={styles.notice} role="status">{failed
    ? <>Agent details are unavailable. <button type="button" onClick={retry}>Retry</button></>
    : "Loading agent details…"}</div>;
}

export function BrowserWorkspace({ visible, tabs, selected, environment: env, indexState, prepare, onOpen, onSelect, onNew, onCloseTab, onNavigate, onDismiss }: Props) {
  const { status } = useControlCenterStatus();
  const dialog = useRef<HTMLDialogElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const infoPanel = useRef<HTMLElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const frames = useRef(new Map<string, HTMLIFrameElement>());
  const [observed, setObserved] = useState<Record<string, NativePageEvent>>({});
  const [ready, setReady] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const [compact, setCompact] = useState(false);
  const [overflow, setOverflow] = useState(false);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 767px)");
    const update = () => setCompact(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const tab = tabs.find(item => item.key === selected)!;
  const page = tab.trail[tab.index];
  const native = Boolean(nativeBrowser());
  const webContent = page?.kind === "agent" || page?.kind === "website";
  const nativePage = native && webContent;
  const requestId = (item: BrowserTab) => item.revision + ":" + item.index;
  function observation(item: BrowserTab) {
    const event = observed[item.key];
    return native && event?.request === requestId(item) ? event : undefined;
  }
  const actual = nativePage ? observation(tab) : undefined;
  const currentUrl = actual?.href || page?.href || "";
  const findAgent = (id?: string) => env.agents.find(agent => agent.id === id);
  function agentFor(item: BrowserTab) {
    const requested = item.trail[item.index];
    const href = observation(item)?.href;
    if (native && href && requested?.kind === "agent" && href !== requested.href) {
      if (resolveBrowserLink(href, env)?.agentId !== requested.agentId) return undefined;
    }
    return findAgent(requested?.agentId);
  }
  function tabName(item: BrowserTab) {
    const requested = item.trail[item.index];
    return agentFor(item)?.name || webUrl(observation(item)?.href || requested?.href)?.host || "New tab";
  }
  const agent = agentFor(tab);
  const inspectTab = tabs.find(item => item.key === info);
  const inspected = inspectTab && agentFor(inspectTab);
  const inspectedState = inspectTab && observation(inspectTab);
  const inspectedPage = inspectTab?.trail[inspectTab.index];
  const alternatives = inspected && inspectedPage ? connectionOptions(inspected, inspectedPage, env).filter(item => item.connection !== inspectedPage.connection) : [];
  const selectedDetail = useBrowserDetail(visible && page?.kind === "status" ? agent?.id : undefined);
  const infoDetail = useBrowserDetail(visible && inspected?.id !== selectedDetail.state?.id && !(page?.kind === "status" && agent?.id === inspected?.id) ? inspected?.id : undefined);
  const infoResult = inspected && (inspected.id === selectedDetail.state?.id ? selectedDetail : infoDetail);
  const detail = infoResult?.state?.agent;
  const last = detail && agentActivity(detail, status.operatorActivity);
  const query = (editing || "").trim();
  const url = addressUrl(query);
  const matches = env.agents.filter(a => a.name.toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => Number(tabs.some(t => t.key === "agent:" + b.id)) - Number(tabs.some(t => t.key === "agent:" + a.id)) || a.name.localeCompare(b.name));
  const webSearch = query && !url && !/^(?:[./~\\]|[a-z][\w+.-]*:)/i.test(query) ? "https://duckduckgo.com/?q=" + encodeURIComponent(query) : undefined;
  const suggestions = editing !== null && (query.length > 0 || !page);
  const showNative = Boolean(visible && nativePage && !picker && !suggestions && actual?.phase !== "failed");
  useNativeViewport(viewport, selected, page?.href || "", requestId(tab), showNative, compact && inspected ? infoPanel : undefined);

  useLayoutEffect(() => {
    if (visible && !dialog.current?.open) dialog.current?.showModal();
    if (!visible && dialog.current?.open) dialog.current.close();
  }, [visible]);
  useLayoutEffect(() => {
    const node = strip.current;
    if (!node || compact || !visible) return;
    const measure = () => setOverflow(node.scrollWidth > node.clientWidth + 1);
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(node);
    return () => resize.disconnect();
  }, [compact, tabs, visible]);
  useEffect(() => {
    setEditing(null); setPicker(false);
    if (visible && !page) address.current?.focus();
  }, [selected, page, visible]);
  useEffect(() => {
    function nativeEvent(event: Event) {
      const next = (event as CustomEvent<NativePageEvent>).detail;
      if (!next || !nativeBrowser()) return;
      if (next.action === "launch") {
        event.preventDefault();
        const target = resolveBrowserLink(next.href, env);
        if (target) onOpen(target);
        else {
          const url = webUrl(next.href);
          if (url?.origin === env.origin && /^\/(?:$|(?:agents|voice|task-chat|codex|settings|knowledge|dev)(?:\/|$))/.test(url.pathname)) location.assign(url.href);
          else if (url) onOpen({ href: url.href, kind: "website", connection: "External", embed: false });
        }
        return;
      }
      if (!tabs.some(item => item.key === next.tab)) return;
      if (next.action === "state") {
        setObserved(previous => ({ ...previous, [next.tab]: next }));
      } else if (next.action === "open" && visible && next.tab === selected) {
        const target = resolveBrowserLink(next.href, env);
        if (target) onOpen(target, false, !next.newTab);
        else if (webUrl(next.href)) onOpen({ href: next.href, kind: "website", connection: "External", embed: false }, false, !next.newTab);
      }
    }
    function readyEvent(event: MessageEvent) {
      if (event.data?.type !== "pritha:browser-ready") return;
      const item = tabs.find(t => frames.current.get(t.key)?.contentWindow === event.source);
      const current = item?.trail[item.index];
      if (item && current?.embed && webUrl(current.href)?.origin === event.origin) {
        setReady(previous => ({ ...previous, [item.key]: current.href + ":" + item.revision }));
      }
    }
    window.addEventListener("pritha:native-browser", nativeEvent);
    window.addEventListener("message", readyEvent);
    return () => {
      window.removeEventListener("pritha:native-browser", nativeEvent);
      window.removeEventListener("message", readyEvent);
    };
  }, [env, onOpen, selected, tabs, visible]);
  function choose(target: BrowserPage, resume = false) {
    setEditing(null); setPicker(false); setInfo(null);
    onOpen(target, resume, true);
  }
  function visit(href: string) {
    const target = resolveBrowserLink(href, env);
    if (target) choose(target);
    else if (webUrl(href)?.origin === env.origin) { onDismiss(); location.assign(href); }
  }
  function navigate(step: number) {
    if (!nativePage) return onNavigate(step);
    nativeBrowser()?.postMessage({ action: step === 0 ? "reload" : step < 0 ? "back" : "forward", tab: selected });
    if (actual?.phase === "failed") setObserved(old => ({ ...old, [selected]: { ...actual, phase: "loading" } }));
  }
  function inspect(key: string) { setPicker(false); setEditing(null); setInfo(info === key ? null : key); }
  function closeTab(key: string) {
    if (info === key) setInfo(null);
    setObserved(old => { const next = { ...old }; delete next[key]; return next; });
    setReady(old => { const next = { ...old }; delete next[key]; return next; });
    onCloseTab(key);
  }

  function pageContent(item: BrowserTab) {
    const dest = item.trail[item.index];
    if (!dest && !visible) return null;
    if (!dest && indexState !== "ready") return <div className={styles.notice} role="status">
      {indexState === "error" ? <>Agent addresses are unavailable. <button type="button" onClick={() => void prepare(true).catch(() => {})}>Retry</button></> : "Loading agent addresses…"}
    </div>;
    if (!dest) return <div className={styles.start}><h2>Open an agent</h2>
      {env.agents.length ? env.agents.map(a =>
        <button type="button" key={a.id} onClick={() => choose(agentHome(a, env), true)}><AgentIcon type={iconForAgent(a)}/><span>{a.name}</span><ArrowRight size={15}/></button>
      ) : <p>Enter a URL or search the web above.</p>}</div>;
    const owner = findAgent(dest.agentId);
    if (dest.agentId && !owner) return <p className={styles.notice}>This agent is no longer in this instance.</p>;
    if (owner) {
      if (dest.kind === "unavailable") return <UnavailableRoute agent={owner} page={dest} environment={env} prepare={prepare} onOpen={choose}/>;
      if (dest.kind === "interaction") return <AgentInteraction agentId={owner.id}/>;
      if (dest.kind === "status") return item.key === selected && visible
        ? selectedDetail.state?.agent ? <AgentStatusContent agent={selectedDetail.state.agent}/>
          : <DetailNotice failed={selectedDetail.state?.failed} retry={selectedDetail.retry}/> : null;
    }
    if (native) {
      if (item.key !== selected) return null;
      return <div ref={viewport} className={styles.viewport}>{actual?.phase === "failed" && <div className={styles.notice}>
        <h2>Page unavailable</h2><p>Could not reach {webUrl(currentUrl)?.host} from this device.</p>
        <button type="button" onClick={() => navigate(0)}>Retry</button>
        {owner && <button type="button" onClick={() => inspect(item.key)}>Connection options</button>}
      </div>}</div>;
    }
    const verified = dest.kind === "agent" && resolveBrowserLink(dest.href, dest.connection === "Local" ? { ...env, mode: "localhost" } : env);
    if (verified && verified.kind === "agent" && verified.agentId === dest.agentId && verified.href === dest.href && verified.embed) {
      const sandbox = webUrl(dest.href)?.origin === env.origin ? "allow-scripts allow-forms" :
        "allow-scripts allow-forms allow-same-origin allow-popups allow-popups-to-escape-sandbox";
      return <iframe key={item.revision} ref={node => { if (node) frames.current.set(item.key, node); else frames.current.delete(item.key); }}
        title={tabName(item)} src={dest.href} referrerPolicy="no-referrer" sandbox={sandbox}/>;
    }
    return <a className={styles.notice} href={dest.href} target="_blank" rel="noopener noreferrer">Open in new tab</a>;
  }

  function tabControls(item: BrowserTab) {
    const owner = agentFor(item);
    const name = tabName(item);
    return <div key={item.key} className={styles.tab} data-active={item.key === selected}>
      <button type="button" className={styles.tabName} aria-pressed={item.key === selected} aria-label={"Switch to " + name} title={name}
        onClick={() => { setInfo(null); setPicker(false); onSelect(item.key); }}>
        {owner ? <AgentIcon type={iconForAgent(owner)} /> : <Globe size={16} />}<span>{name}</span>
      </button>
      {owner && <button type="button" aria-label={"Agent info for " + name} aria-pressed={info === item.key} onClick={() => inspect(item.key)}><Info size={15}/></button>}
      <button type="button" aria-label={"Close " + name} onClick={() => closeTab(item.key)}><X size={14}/></button>
    </div>;
  }
  const source = visible && typeof location !== "undefined" ? location.pathname.split("/")[1] : "";
  const sourceName = source === "task-chat" || source === "codex" ? "Task Chat" : source === "agents" ? "Agents" : "Control Center";
  return <dialog ref={dialog} className={styles.dialog} aria-label="Agent Browser" onCancel={event => {
    event.preventDefault();
    if (inspected) setInfo(null); else if (picker) setPicker(false); else onDismiss();
  }}>
    <header className={styles.header}><h1><Globe size={20}/> Browser</h1>
      <button type="button" onClick={onDismiss}><ArrowLeft size={15}/> Back to {sourceName}</button></header>
    <div className={styles.tabBar}>
      <div ref={strip} className={styles.desktopTabs} aria-label="Open tabs">{tabs.map(tabControls)}</div>
      <div className={styles.mobileBar}><strong>{tabName(tab)}</strong>
        {agent && <button type="button" aria-label="Current agent info" onClick={() => inspect(selected)}><Info size={18}/></button>}
        <button type="button" aria-label={"Open tabs, " + tabs.length} aria-expanded={picker} onClick={() => { setInfo(null); setPicker(!picker); }}><Layers size={16}/>{tabs.length}</button>
      </div>
      {!compact && overflow && <button type="button" aria-label={"Open tabs, " + tabs.length} aria-expanded={picker}
        onClick={() => { setInfo(null); setPicker(!picker); }}><Layers size={16}/>{tabs.length}</button>}
      <button type="button" aria-label="New tab" onClick={() => { setInfo(null); setPicker(false); onNew(); }}><Plus size={19}/></button>
    </div>
    {picker && <div className={styles.picker} aria-label="Tab list">{tabs.map(tabControls)}</div>}
    <div className={styles.toolbar}>
      <button type="button" aria-label="Go back" disabled={nativePage ? !actual?.back : tab.index <= 0} onClick={() => navigate(-1)}><ArrowLeft size={17}/></button>
      <button type="button" aria-label="Go forward" disabled={nativePage ? !actual?.forward : tab.index >= tab.trail.length - 1} onClick={() => navigate(1)}><ArrowRight size={17}/></button>
      <button type="button" aria-label="Reload page" disabled={!page} onClick={() => navigate(0)}><RotateCw size={16}/></button>
      <form className={styles.address} onSubmit={event => {
        event.preventDefault();
        if (url) visit(url.href);
        else if (query && matches.length) choose(agentHome(matches[0], env), true);
        else if (webSearch) visit(webSearch);
      }}>
        {page ? <span>{agent ? page.connection : "Web"}</span> : <Search size={16}/>}
        <input ref={address} type="text" disabled={indexState !== "ready"} aria-label="Address or search" placeholder="Find an agent, enter a URL, or search the web"
          title={!native && webContent ? "Last address opened in this tab" : undefined}
          value={editing ?? currentUrl} onFocus={event => { event.currentTarget.select(); }} onChange={event => setEditing(event.target.value)} autoComplete="off" spellCheck={false}
          onKeyDown={event => { if (event.key === "Escape" && editing !== null) { event.preventDefault(); event.stopPropagation(); setEditing(null); } }}/>
      </form>
      {!native && webContent && <a className={styles.external} href={page.href} target="_blank" rel="noopener noreferrer" aria-label="Open in new tab" title="Open in new tab"><ExternalLink size={17}/><span>Open in new tab</span></a>}
    </div>
    {suggestions && <div className={styles.picks} aria-label="Search suggestions">
      {url && <button type="button" onClick={() => visit(url.href)}>Open {url.host}</button>}
      {matches.map(a => <button type="button" key={a.id} onClick={() => choose(agentHome(a, env), true)}><AgentIcon type={iconForAgent(a)}/>{a.name}</button>)}
      {webSearch && <button type="button" onClick={() => visit(webSearch)}><Search size={15}/> Search the web for “{query}”</button>}
      <button type="button" onClick={() => setEditing(null)}>Dismiss</button>
    </div>}
    <div className={styles.body}>
      <div className={styles.pages}>
        {tabs.map(item => <section key={item.key} className={styles.page} hidden={selected !== item.key}
          aria-label={tabName(item) + " page"}>{pageContent(item)}</section>)}
      </div>
      {inspected && inspectedPage && inspectTab && <aside ref={infoPanel} className={styles.info} aria-label="Agent info">
        <div className={styles.infoHead}><span>Agent info</span><button type="button" aria-label="Close agent info" onClick={() => setInfo(null)}><X size={17}/></button></div>
        <h2>{inspected.name}</h2>{detail ? <p>{detail.mission}</p> : infoResult && <DetailNotice failed={infoResult.state?.failed} retry={infoResult.retry}/>}
        <dl>{detail?.versionStatus === "ready" && <><dt>Version</dt><dd>{detail.version}</dd></>}
          <dt>Runtime</dt><dd>{inspected.readiness.status === "stopped" ? "Stopped" : inspected.ui.activity === "active" ? "Running" : detail?.readiness.summary || "Unconfirmed"}</dd>
          <dt>Connection</dt><dd>{inspectedPage.connection}{alternatives.map(item =>
            <button type="button" key={item.connection} onClick={() => choose(item)}>Use {item.connection}</button>)}</dd>
          <dt>This device</dt><dd>{inspectedPage.kind === "unavailable" || inspectedState?.phase === "failed" ? "Unreachable" :
            inspectedState?.phase === "ready" || ready[inspectTab.key] === inspectedPage.href + ":" + inspectTab.revision ? "Reachable" : "Unconfirmed"}</dd>
          <dt>Last activity</dt><dd>{last ? <>{last.label}<br/><time dateTime={last.time}>{new Date(last.time).toLocaleString()}</time></> : "No activity recorded"}</dd>
        </dl><Link href={"/agents/" + encodeURIComponent(inspected.id)} onClick={onDismiss}>View in Agents</Link>
      </aside>}
    </div>
  </dialog>;
}
