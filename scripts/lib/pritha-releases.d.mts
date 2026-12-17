export function prithaReleaseDirectory(): string;
export type PrithaRelease = {
  tag: string;
  notes: string;
  page: string;
  kind: "mac" | "windows" | "linux" | "source" | "release";
  url: string;
};
export type PrithaReleaseCheck = {
  installedVersion: string;
  checkedAt: number;
  nextCheckAt: number;
  failed: boolean;
  release: PrithaRelease | null;
  snoozedUntil: number | null;
};
export function checkPrithaRelease(options: {
  directory: string; installedVersion: string; desktop: boolean; manual?: boolean;
}): Promise<PrithaReleaseCheck>;
export function deferPrithaRelease(options: {
  directory: string; installedVersion: string; tag: string;
}): number | null;
