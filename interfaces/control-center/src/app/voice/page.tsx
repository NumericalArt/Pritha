"use client";
import {VoiceControlPage} from "@/components/voice/VoiceControlPage";
import {useControlCenterStatus} from "@/components/shell/ControlCenterStatusProvider";

export default function VoicePage() {
  const {status}=useControlCenterStatus();
  return <VoiceControlPage status={status}/>;
}
