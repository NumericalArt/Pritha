"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ControlCenterOverview } from "@/lib/control-center/types";

type StatusContextValue = {
  status: ControlCenterOverview;
  refreshing: boolean;
  error: string | null;
  refresh: () => Promise<ControlCenterOverview>;
};

const StatusContext = createContext<StatusContextValue | null>(null);

export function ControlCenterStatusProvider({ initialStatus, children }: { initialStatus: ControlCenterOverview; children: React.ReactNode }) {
  const [status, setStatus] = useState(initialStatus);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef<Promise<ControlCenterOverview> | null>(null);

  const active = useRef<AbortController | null>(null);
  useEffect(() => {
    setStatus(previous => previous.generatedAt > initialStatus.generatedAt ? previous : initialStatus);
  }, [initialStatus]);

  const refresh = useCallback((fresh = false) => {
    if (!fresh && inFlight.current) return inFlight.current;
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setRefreshing(true);
    const request = fetch(fresh ? "/api/status?view=overview&fresh=1" : "/api/status?view=overview", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("status_unavailable");
        return response.json() as Promise<ControlCenterOverview>;
      })
      .then((next) => {
        if (!controller.signal.aborted) {
          setStatus(previous => previous.generatedAt > next.generatedAt ? previous : next);
          setError(null);
        }
        return next;
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError("Control Center status could not refresh.");
        throw cause;
      })
      .finally(() => {
        if (active.current === controller) {
          inFlight.current = null;
          active.current = null;
          setRefreshing(false);
        }
      });
    inFlight.current = request;
    return request;
  }, []);

  useEffect(() => {
    const onFocus = () => void refresh().catch(() => undefined);
    const onOnline = () => void refresh().catch(() => undefined);
    const onRequestedRefresh = () => void refresh(true).catch(() => undefined);
    const onVisibility = () => {
      if (document.visibilityState === "visible") onFocus();
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onOnline);
    window.addEventListener("pritha:status-refresh", onRequestedRefresh);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active.current?.abort();
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("pritha:status-refresh", onRequestedRefresh);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [refresh]);

  const value = useMemo(() => ({ status, refreshing, error, refresh }), [error, refresh, refreshing, status]);
  return <StatusContext.Provider value={value}>{children}</StatusContext.Provider>;
}

export function useControlCenterStatus() {
  const value = useContext(StatusContext);
  if (!value) throw new Error("useControlCenterStatus must be used inside ControlCenterStatusProvider");
  return value;
}
