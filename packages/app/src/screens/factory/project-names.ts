import { useMemo } from "react";
import { projectNameForWorkspace } from "@/hooks/sidebar-workspaces-view-model";
import {
  useSessionStore,
  type ProjectDescriptor,
  type WorkspaceDescriptor,
} from "@/stores/session-store";

const namesByWorkspaces = new WeakMap<
  ReadonlyMap<string, WorkspaceDescriptor>,
  ReadonlyMap<string, string>
>();

/**
 * The sidebar's name for each project on one host: the first workspace of the project names it.
 *
 * Factory cards look a name up per project from store selectors that run on every session-store
 * write. Finding the first matching workspace each time copied the host's workspace map per
 * lookup. Index the map once; the store replaces it when a workspace changes, and chat writes
 * leave it alone. Keep the first match in map order, and keep the index per host: the same
 * project id can name different projects on two hosts.
 */
function firstWorkspaceNames(
  workspaces: ReadonlyMap<string, WorkspaceDescriptor>,
): ReadonlyMap<string, string> {
  let names = namesByWorkspaces.get(workspaces);
  if (!names) {
    const first = new Map<string, string>();
    for (const workspace of workspaces.values()) {
      if (!first.has(workspace.projectId))
        first.set(workspace.projectId, projectNameForWorkspace(workspace));
    }
    names = first;
    namesByWorkspaces.set(workspaces, names);
  }
  return names;
}

/** The maps of one host that decide its project names. */
export interface ProjectNameSources {
  workspaces: ReadonlyMap<string, WorkspaceDescriptor>;
  projects: ReadonlyMap<string, ProjectDescriptor>;
}

/** A project's display name on its host, or undefined when the host does not know the project. */
export function hostProjectName(
  host: ProjectNameSources | undefined,
  projectId: string,
): string | undefined {
  if (!host) return undefined;
  const fromWorkspace = firstWorkspaceNames(host.workspaces).get(projectId);
  if (fromWorkspace !== undefined) return fromWorkspace;
  const project = host.projects.get(projectId);
  return project?.projectCustomName ?? project?.projectDisplayName;
}

export type ProjectNameLookup = (serverId: string, projectId: string) => string | undefined;

function sameSources(
  previous: ReadonlyMap<string, ProjectNameSources>,
  sessions: Readonly<Record<string, ProjectNameSources>>,
): boolean {
  let count = 0;
  for (const serverId in sessions) {
    const before = previous.get(serverId);
    const now = sessions[serverId];
    if (!before || before.workspaces !== now.workspaces || before.projects !== now.projects)
      return false;
    count += 1;
  }
  return count === previous.size;
}

/**
 * A store selector for the name lookup across hosts. It returns the same function until some
 * host's workspace or project map is replaced, or a host comes or goes. Chat writes replace the
 * sessions object without touching those maps, and must not hand subscribers a new lookup.
 */
export function createProjectNameLookupSelector(): (
  sessions: Readonly<Record<string, ProjectNameSources>>,
) => ProjectNameLookup {
  let hosts = new Map<string, ProjectNameSources>();
  let lookup: ProjectNameLookup | null = null;

  return function selectProjectNameLookup(sessions) {
    if (lookup && sameSources(hosts, sessions)) return lookup;
    const next = new Map<string, ProjectNameSources>();
    for (const serverId in sessions) {
      const { workspaces, projects } = sessions[serverId];
      next.set(serverId, { workspaces, projects });
    }
    hosts = next;
    lookup = function projectName(serverId, projectId) {
      return hostProjectName(next.get(serverId), projectId);
    };
    return lookup;
  };
}

/** The sidebar's display name for a project on a host. */
export function useProjectNames(): ProjectNameLookup {
  // Selecting the sessions object itself handed out a new lookup on every chat write, which
  // rebuilt every Factory entry. The selector keeps one lookup until a name source changes.
  const selectLookup = useMemo(createProjectNameLookupSelector, []);
  return useSessionStore((store) => selectLookup(store.sessions));
}
