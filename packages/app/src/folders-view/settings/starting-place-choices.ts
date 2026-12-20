import type { SidebarWorkspaceEntry } from "@/hooks/sidebar-workspaces-view-model";
import { placeDirectories } from "@/folders-view/list/place-directories";

export interface StartingPlaceChoice {
  /** Null clears the starting place. */
  path: string | null;
  label: string;
}

type ChoiceEntry = Pick<
  SidebarWorkspaceEntry,
  "serverId" | "workspaceDirectory" | "workspaceDirectoryLabel"
>;

/**
 * "None" first, then each distinct directory of the daemon's Spaces, labelled and ordered as the
 * folder's place dialog offers them.
 */
export function startingPlaceChoices(
  entries: Iterable<ChoiceEntry>,
  noneLabel: string,
): StartingPlaceChoice[] {
  return [
    { path: null, label: noneLabel },
    ...placeDirectories(entries).map(({ path, label }) => ({ path, label })),
  ];
}
