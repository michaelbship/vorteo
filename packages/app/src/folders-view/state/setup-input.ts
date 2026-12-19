import type { SetupProject, SetupSpace } from "@/folders-view/model/setup";
import { buildWorkspaceStructureProjects } from "@/projects/workspace-structure";
import type { ProjectDescriptor, WorkspaceDescriptor } from "@/stores/session-store";

export interface RawDaemon {
  serverId: string;
  projectsRoot?: string | null;
  projects: Iterable<ProjectDescriptor>;
  workspaces: Iterable<WorkspaceDescriptor>;
}

interface SetupInput {
  serverId: string;
  daemons: readonly RawDaemon[];
  offlineServerIds?: ReadonlySet<string>;
}

interface SetupProjection {
  projects: SetupProject[];
  spaces: SetupSpace[];
}

export function setupInputForDaemon({
  serverId,
  daemons,
  offlineServerIds,
}: SetupInput): SetupProjection | null {
  const daemon = daemons.find((entry) => entry.serverId === serverId);
  if (!daemon) return { projects: [], spaces: [] };

  const allWorkspaces = Array.from(daemon.workspaces);
  const workspaces = allWorkspaces.filter(
    (workspace) =>
      !(
        workspace.background ||
        workspace.factoryMembership ||
        workspace.projectSystem ||
        workspace.systemMembership
      ),
  );
  for (const workspace of workspaces) {
    const owner = workspace.projectMembership?.environmentOwner;
    if (owner && offlineServerIds?.has(owner.serverId)) return null;
  }
  const sessions = daemons.map((entry) =>
    entry === daemon ? { ...entry, workspaces: allWorkspaces } : entry,
  );
  const structure = buildWorkspaceStructureProjects({ sessions });
  const projectBySpace = new Map(
    structure.flatMap((project) => project.workspaceKeys.map((key) => [key, project] as const)),
  );
  const projects = new Map<string, SetupProject>();
  const spaces: SetupSpace[] = [];
  for (const workspace of workspaces) {
    const project = projectBySpace.get(`${serverId}:${workspace.id}`);
    if (!project) continue;

    const { viewKey, projectName } = project;
    spaces.push({
      id: workspace.id,
      projectKey: viewKey,
      name: workspace.name,
      directory: workspace.workspaceDirectory,
      pinned: Boolean(workspace.pinnedAt) || workspace.standing === true,
    });
    if (!projects.has(viewKey)) {
      projects.set(viewKey, {
        key: viewKey,
        name: projectName,
        directory: workspace.projectRootPath,
      });
    }
  }

  return { projects: [...projects.values()], spaces };
}
