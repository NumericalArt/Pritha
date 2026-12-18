import { MobileShell } from "./MobileShell";
import { Sidebar } from "./Sidebar";
import { PrithaRealtimeProvider } from "@/components/voice/usePrithaRealtime";
import { controlCenterStatusForClient, getControlCenterStatus } from "@/lib/control-center/server";
import { ControlCenterStatusProvider } from "./ControlCenterStatusProvider";
import { PrithaReleaseNotice, PrithaUpdatesProvider } from "./PrithaReleaseUpdates";
import { AssistantProvider } from "@/components/assistant/AssistantProvider";
import { PageHelp } from "@/components/assistant/PageHelp";

export async function AppShell({ children }: { children: React.ReactNode }) {
  const initialStatus = controlCenterStatusForClient(await getControlCenterStatus());
  const desktop = process.env.PRITHA_DESKTOP === "1";

  return (
    <PrithaRealtimeProvider>
      <ControlCenterStatusProvider initialStatus={initialStatus}>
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
      </ControlCenterStatusProvider>
    </PrithaRealtimeProvider>
  );
}
