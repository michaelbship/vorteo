interface OwnerSpaceFields {
  background?: boolean;
  factoryMembership?: unknown;
  projectSystem?: unknown;
  systemMembership?: unknown;
}

/** A Space the owner works in, as the folder set-up counts them: not Factory's or the system's. */
export function isOwnerSpace(workspace: OwnerSpaceFields): boolean {
  return !(
    workspace.background ||
    workspace.factoryMembership ||
    workspace.projectSystem ||
    workspace.systemMembership
  );
}

/**
 * Whether a daemon has a directory now: one of the owner's Spaces is there, or a registered
 * Project's root is, even with no Space open in it.
 */
export function hasOwnerDirectory(
  path: string,
  workspaces: Iterable<OwnerSpaceFields & { workspaceDirectory: string; projectRootPath?: string }>,
  projects: Iterable<{ projectRootPath: string }>,
): boolean {
  for (const workspace of workspaces) {
    if (!isOwnerSpace(workspace)) continue;
    if (workspace.workspaceDirectory === path || workspace.projectRootPath === path) return true;
  }
  for (const project of projects) if (project.projectRootPath === path) return true;
  return false;
}
