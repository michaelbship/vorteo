import type { SidebarStatusKeyState } from "./sidebar-agent-state";

export function shouldRenderSyncedStatusLoader(input: {
  bucket: SidebarStatusKeyState | null | undefined;
}): boolean {
  return input.bucket === "running";
}
