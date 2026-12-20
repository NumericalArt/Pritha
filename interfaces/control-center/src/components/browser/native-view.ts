import { useLayoutEffect, type RefObject } from "react";

type NativeCommand =
  | { action: "display"; tab: string; href: string; request: string; rect: number[] }
  | { action: "hide" }
  | { action: "close" | "back" | "forward" | "reload"; tab: string };
export type NativePageEvent = { action: "state" | "open" | "launch"; tab: string; href: string; request?: string; back?: boolean; forward?: boolean; phase?: "loading" | "ready" | "failed"; newTab?: boolean };
export function nativeBrowser() {
  if (typeof window === "undefined") return undefined;
  return (window as Window & { webkit?: { messageHandlers?: { prithaBrowser?: { postMessage: (command: NativeCommand) => void } } } }).webkit?.messageHandlers?.prithaBrowser;
}

// The trusted Control Center owns the chrome. Only this rectangle is occupied
// by a separate, top-level WKWebView with no Control Center script handlers.
export function useNativeViewport(element: RefObject<HTMLDivElement | null>, tab: string, href: string, request: string,
  visible: boolean, bottomSheet?: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const bridge = nativeBrowser();
    const node = element.current;
    if (!bridge || !node || !visible) return;
    function position() {
      if (!node) return;
      const box = node.getBoundingClientRect();
      const sheetTop = bottomSheet?.current?.getBoundingClientRect().top ?? box.bottom;
      const availableHeight = Math.max(0, Math.min(box.bottom, sheetTop) - box.top);
      const viewport = window.visualViewport;
      const width = viewport?.width || window.innerWidth;
      const height = viewport?.height || window.innerHeight;
      const x = (box.left - (viewport?.offsetLeft || 0)) / width;
      const y = (box.top - (viewport?.offsetTop || 0)) / height;
      bridge?.postMessage({ action: "display", tab, href, request, rect: [x, y, box.width / width, availableHeight / height] });
    }
    position();
    const observer = new ResizeObserver(position);
    observer.observe(node);
    if (bottomSheet?.current) observer.observe(bottomSheet.current);
    window.addEventListener("scroll", position, true);
    window.visualViewport?.addEventListener("resize", position);
    window.visualViewport?.addEventListener("scroll", position);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", position, true);
      window.visualViewport?.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("scroll", position);
      bridge.postMessage({ action: "hide" });
    };
  }, [bottomSheet, element, href, request, tab, visible]);
}
