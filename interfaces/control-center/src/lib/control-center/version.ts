import { version } from "../../../package.json";

// Compare the running build even when someone has already updated the files on disk.
export function installedPrithaVersion() {
  const versionString = process.env.PRITHA_DESKTOP_VERSION || version;
  return versionString.startsWith("v") ? versionString : "v" + versionString;
}
