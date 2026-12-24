import type { SidebarWorkspaceEntry } from "@/hooks/sidebar-workspaces-view-model";
import { placeDirectories } from "@/folders-view/list/controls-model";
import type { SidebarSyncStatus } from "@/sidebar-state/sync";
import { shortenPath } from "@/utils/shorten-path";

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
 * folder's place dialog offers them. A stored place no longer among them is still listed, so the
 * menu shows what is set.
 */
export function startingPlaceChoices(
  entries: Iterable<ChoiceEntry>,
  noneLabel: string,
  current: string | null = null,
): StartingPlaceChoice[] {
  // One daemon's Spaces never share a label across daemons, so the daemon name is never used.
  const byIndex = new Map(Array.from(entries, (entry, index) => [String(index), entry]));
  const directories = placeDirectories(byIndex, (serverId) => serverId).map(({ path, label }) => ({
    path,
    label: label.trim() || shortenPath(path),
  }));
  const counts = new Map<string, number>();
  for (const { label } of directories) counts.set(label, (counts.get(label) ?? 0) + 1);
  const choices: StartingPlaceChoice[] = [
    { path: null, label: noneLabel },
    // Two directories under one label are told apart by their paths.
    ...directories.map(({ path, label }) => ({
      path,
      label: (counts.get(label) ?? 0) > 1 ? `${label} · ${shortenPath(path)}` : label,
    })),
  ];
  if (current !== null && !choices.some((choice) => choice.path === current)) {
    choices.push({ path: current, label: shortenPath(current) });
  }
  return choices;
}

export type StartingPlaceSave = "saved" | "waiting" | "not-saved";

/**
 * After a choice is sent: saved once the sidebar has answered and keeps it, not saved when the
 * answer holds something else (the Host refused or stripped it), and waiting until then.
 */
export function startingPlaceSaveState(input: {
  status: SidebarSyncStatus | "local";
  stored: string | null;
  chosen: string | null;
}): StartingPlaceSave {
  if (input.status !== "synced") return "waiting";
  return input.stored === input.chosen ? "saved" : "not-saved";
}
