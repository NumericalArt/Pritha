"use client";

import { ArrowDownToLine, ExternalLink, RotateCw, X } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { PrithaRelease, PrithaReleaseCheck } from "../../../../../scripts/lib/pritha-releases.mjs";
import "./release-updates.css";

const endpoint = "/api/pritha-release";
const day = 24 * 60 * 60 * 1000;
const updateActions = {
  mac: ["Download for macOS", "When your work is saved, quit Pritha. Open the disk image, drag Pritha into Applications, choose Replace and reopen it."],
  windows: ["Download for Windows", "When your work is saved, quit Pritha, open the installer and launch Pritha again from Start."],
  linux: ["Download for Debian / Ubuntu", "When your work is saved, quit Pritha. Open the .deb in your software installer, install the update and reopen Pritha."],
  source: ["Download source ZIP", "For a source installation, extract the ZIP into a separate folder and keep the original folder with your data and edits. To use Pritha without a terminal, choose a desktop installer for your computer. The desktop app creates its own workspace."],
  release: ["View downloads on GitHub", "Open the release to check the available downloads for your system."],
} as const;

type Updates = {
  data: PrithaReleaseCheck | null;
  busy: boolean;
  error: string;
  review: () => void;
  refresh: () => void;
  later: () => void;
};
const UpdatesContext = createContext<Updates | null>(null);
function useUpdates() {
  const value = useContext(UpdatesContext);
  if (!value) throw new Error("Missing Pritha release context.");
  return value;
}

function ReleaseDetails({ release, close }: { release: PrithaRelease; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { data, busy, error, later } = useUpdates();
  const [label, instructions] = updateActions[release.kind];
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return (
    <dialog ref={dialog} className="release-dialog" aria-labelledby="pritha-release-title"
      onCancel={event => { event.preventDefault(); close(); }}>
      <div className="release-heading">
        <h2 id="pritha-release-title">Pritha {release.tag}</h2>
        <button type="button" className="outline-button" onClick={close} aria-label="Close release details"><X size={18} /></button>
      </div>
      <h3>What’s new</h3>
      <div className="release-notes" tabIndex={0}>{release.notes || "The publisher did not include release notes."}</div>
      {release.kind !== "release" && <a className="release-link" href={release.page} target="_blank" rel="noopener noreferrer">{release.kind === "source" ? "Desktop installers on GitHub" : "Full release on GitHub"} <ExternalLink size={14} /></a>}
      <p>{instructions}</p>
      {data?.failed && <p role="status">Showing the last release Pritha could verify. GitHub is currently unavailable.</p>}
      {error && <p role="status">{error}</p>}
      <div className="release-actions">
        <a className="primary-action-button" href={release.url} target="_blank" rel="noopener noreferrer"><ArrowDownToLine size={16} /> {label}</a>
        <button type="button" className="outline-button" onClick={later} disabled={busy}>Remind me tomorrow</button>
      </div>
    </dialog>
  );
}

export function PrithaUpdatesProvider({ children }: { children: React.ReactNode }) {
  const [data, setData] = useState<PrithaReleaseCheck | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reviewing, setReviewing] = useState(false);
  const [nextCheck, setNextCheck] = useState(0);
  const working = useRef(false);

  const refresh = useCallback(async (manual: boolean) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(manual ? endpoint + "?action=check" : endpoint,
        { method: manual ? "POST" : "GET", cache: "no-store" });
      if (!response.ok) throw new Error();
      const result: PrithaReleaseCheck = await response.json();
      setData(result);
      setNextCheck(Math.min(result.nextCheckAt, result.snoozedUntil ?? Infinity));
      if (manual && result.release) setReviewing(true);
      if (!result.release) setReviewing(false);
    } catch {
      setError("Pritha could not check for releases. Try again when the connection is available.");
      setNextCheck(Date.now() + day);
    } finally {
      working.current = false;
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    const checkWhenDue = () => {
      if (!document.hidden && Date.now() >= nextCheck) void refresh(false);
    };
    const timer = window.setTimeout(checkWhenDue, Math.max(0, nextCheck - Date.now()) + 25);
    document.addEventListener("visibilitychange", checkWhenDue);
    window.addEventListener("focus", checkWhenDue);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", checkWhenDue);
      window.removeEventListener("focus", checkWhenDue);
    };
  }, [nextCheck, refresh]);

  async function later() {
    if (!data?.release || working.current) return;
    working.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(endpoint + "?action=later&tag=" + encodeURIComponent(data.release.tag), { method: "POST" });
      if (!response.ok) throw new Error();
      const { until } = await response.json() as { until: number };
      setData({ ...data, snoozedUntil: until });
      setNextCheck(Math.min(data.nextCheckAt, until));
      setReviewing(false);
    } catch {
      setError("Pritha could not save the reminder. Check for updates and try again.");
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  return <UpdatesContext.Provider value={{ data, busy, error, review: () => setReviewing(true), refresh: () => void refresh(true), later }}>
    {children}
    {reviewing && data?.release && <ReleaseDetails release={data.release} close={() => setReviewing(false)} />}
  </UpdatesContext.Provider>;
}

export function PrithaReleaseNotice() {
  const { data, busy, error, review, later } = useUpdates();
  if (!data?.release || data.snoozedUntil) return null;
  return <section className="release-notice" aria-label="Pritha update available">
    <strong role="status">Pritha {data.release.tag} is available</strong>
    <div className="release-actions">
      <button className="outline-button" type="button" onClick={review}>Review update</button>
      <button className="release-link" type="button" onClick={later} disabled={busy}>Remind me tomorrow</button>
    </div>
    {error && <span role="status">{error}</span>}
  </section>;
}

export function PrithaUpdateSettings() {
  const { data, busy, error, refresh, review } = useUpdates();
  let status = "Pritha checks GitHub once a day while Control Center is open.";
  if (data?.release) {
    status = "Pritha " + data.release.tag + " is available.";
    if (data.snoozedUntil) status += " Reminder set for " + new Date(data.snoozedUntil).toLocaleString() + ".";
  } else if (data && !data.failed) {
    status = "No newer stable release is available.";
  }
  if (data?.failed) status += " GitHub could not be checked. Try again later.";
  return <section className="settings-section" aria-label="Pritha updates">
    <div className="section-header"><span className="section-icon"><ArrowDownToLine size={22} /></span>
      <div><h2>Pritha updates</h2><p>{data ? "Installed " + data.installedVersion : "Stable releases from GitHub"}</p></div>
    </div>
    <div className="settings-rowline">
      <div role="status"><span>{error || status}</span></div>
      <div className="release-actions">
        {data?.release && <button className="outline-button" type="button" onClick={review}>View release</button>}
        <button className="outline-button" type="button" onClick={refresh} disabled={busy}><RotateCw size={15} /> {busy ? "Checking…" : "Check for updates"}</button>
      </div>
    </div>
  </section>;
}
