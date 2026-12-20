import { shortenPath } from "@/utils/shorten-path";

export interface StartingPlaceChoice {
  /** Null clears the starting place. */
  path: string | null;
  label: string;
}

interface ChoiceWorkspace {
  workspaceDirectory: string;
  worktreeSlug?: string | null;
}

/**
 * "None" first, then each distinct directory of the daemon's Spaces, by label. A directory is
 * labelled as the folder's place dialog labels it: its worktree slug, else its shortened path.
 */
export function startingPlaceChoices(
  workspaces: Iterable<ChoiceWorkspace>,
  noneLabel: string,
): StartingPlaceChoice[] {
  const byPath = new Map<string, string>();
  for (const { workspaceDirectory, worktreeSlug } of workspaces) {
    if (workspaceDirectory.length === 0 || byPath.has(workspaceDirectory)) continue;
    byPath.set(workspaceDirectory, worktreeSlug ?? shortenPath(workspaceDirectory));
  }
  const directories = [...byPath]
    .map(([path, label]) => ({ path, label }))
    .sort((left, right) => left.label.localeCompare(right.label));
  return [{ path: null, label: noneLabel }, ...directories];
}
