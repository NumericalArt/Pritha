import { MobileShell } from "./MobileShell";
import { Sidebar } from "./Sidebar";
import { PrithaRealtimeProvider } from "@/components/voice/usePrithaRealtime";
import { getControlCenterOverview } from "@/lib/control-center/server";
import { ControlCenterStatusProvider } from "./ControlCenterStatusProvider";
import { PrithaReleaseNotice, PrithaUpdatesProvider } from "./PrithaReleaseUpdates";
import { AssistantProvider } from "@/components/assistant/AssistantProvider";
import { PageHelp } from "@/components/assistant/PageHelp";

import { AgentBrowserProvider } from "@/components/browser/AgentBrowser";

export async function AppShell({ children }: { children: React.ReactNode }) {
  const initialStatus = await getControlCenterOverview();
  const desktop = process.env.PRITHA_DESKTOP === "1";

  return (
    <PrithaRealtimeProvider>
      <ControlCenterStatusProvider initialStatus={initialStatus}>
        <AgentBrowserProvider>
        <AssistantProvider>
          <PageHelp desktop={desktop}>
            <div className="app-shell">
              <Sidebar desktop={desktop} />
              <PrithaUpdatesProvider>
                <div className="content-shell">
                  <MobileShell />
                  <main className="app-main"><PrithaReleaseNotice />{children}</main>
                </div>
              </PrithaUpdatesProvider>
            </div>
          </PageHelp>
        </AssistantProvider>
        </AgentBrowserProvider>
      </ControlCenterStatusProvider>
    </PrithaRealtimeProvider>
  );
}
