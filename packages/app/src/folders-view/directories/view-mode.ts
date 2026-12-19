import { commitSidebarPatch } from "@/sidebar-state/local";

export type SidebarViewMode = "folders" | "directory";

export function readSidebarViewMode(value: string | undefined): SidebarViewMode {
  return value === "directory" ? "directory" : "folders";
}

export function setSidebarViewMode(mode: SidebarViewMode): void {
  commitSidebarPatch({ sidebarViewMode: mode });
}
