import type { PlaceDirectory } from "@/folders-view/dialogs/set-place-dialog";
import type { SidebarWorkspaceEntry } from "@/hooks/sidebar-workspaces-view-model";

type PlaceEntry = Pick<
  SidebarWorkspaceEntry,
  "serverId" | "workspaceDirectory" | "workspaceDirectoryLabel"
>;

/**
 * One entry for each daemon and directory among the Spaces, labelled as the sidebar labels a
 * Space's directory, and sorted by label. The set-place dialog and the Starting place card both
 * offer directories through this.
 */
export function placeDirectories(entries: Iterable<PlaceEntry>): PlaceDirectory[] {
  const byKey = new Map<string, PlaceDirectory>();
  for (const entry of entries) {
    const key = JSON.stringify([entry.serverId, entry.workspaceDirectory]);
    if (byKey.has(key)) continue;
    byKey.set(key, {
      serverId: entry.serverId,
      path: entry.workspaceDirectory,
      label: entry.workspaceDirectoryLabel,
    });
  }
  return [...byKey.values()].sort((left, right) => left.label.localeCompare(right.label));
}
