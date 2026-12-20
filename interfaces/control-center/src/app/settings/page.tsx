"use client";
import {SettingsControlPage} from "@/components/settings/SettingsControlPage";
import {useControlCenterStatus} from "@/components/shell/ControlCenterStatusProvider";

export default function SettingsPage() {
  const {status}=useControlCenterStatus();
  return <SettingsControlPage access={status.access} status={status}/>;
}
