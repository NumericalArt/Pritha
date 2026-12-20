"use client";

import { createContext, useContext, type AnchorHTMLAttributes, type ReactNode } from "react";
import { resolveBrowserLink, type BrowserAgent, type BrowserEnvironment, type BrowserPage } from "@/lib/agent-browser";
import { nativeBrowser } from "./native-view";

type BrowserActions = {
  show: () => void;
  open: (page: BrowserPage, resume?: boolean, reuseWebsite?: boolean, hint?: BrowserAgent, userGesture?: boolean) => void;
  prepare: (fresh?: boolean) => Promise<BrowserEnvironment>;
  resolve: (href: string, homeAgentId?: string, hint?: BrowserAgent) => BrowserPage | undefined;
};
export const BrowserContext = createContext<BrowserActions | null>(null);
export function useBrowserActions() { return useContext(BrowserContext); }

export function BrowserLauncher({ children, className }: { children: ReactNode; className: string }) {
  const browser = useContext(BrowserContext);
  return <button type="button" className={className} aria-haspopup="dialog" onClick={browser?.show}>{children}</button>;
}

type LinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; homeAgentId?: string; agentHint?: BrowserAgent };
export function BrowserLink({ href, homeAgentId, agentHint, children, ...props }: LinkProps) {
  const browser = useContext(BrowserContext);
  const page = browser?.resolve(href, homeAgentId, agentHint);
  return <a {...props} href={page?.href || href} target={page || /^https?:/i.test(href) ? "_blank" : props.target} rel="noopener noreferrer"
    onPointerEnter={event => { props.onPointerEnter?.(event); if (!page) void browser?.prepare().catch(() => {}); }}
    onFocus={event => { props.onFocus?.(event); if (!page) void browser?.prepare().catch(() => {}); }}
    onClick={event => {
      props.onClick?.(event);
      if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !browser) return;
      const target = browser.resolve(href, homeAgentId, agentHint);
      if (!target) {
        if (!/^https?:\/\//i.test(href) && !href.startsWith("/agents/")) return;
        event.preventDefault();
        void browser.prepare().then(env => {
          const resolved = resolveBrowserLink(href, env);
          if (resolved) browser.open(resolved, Boolean(homeAgentId), false, undefined, false);
          else if (new URL(href, location.origin).origin === location.origin) location.assign(href);
        }).catch(browser.show);
        return;
      }
      if (!target.embed && !nativeBrowser()) {
        event.currentTarget.href = target.href;
        event.currentTarget.target = "_blank";
        return;
      }
      event.preventDefault();
      browser.open(target, Boolean(homeAgentId), false, agentHint);
    }}>{children}</a>;
}
