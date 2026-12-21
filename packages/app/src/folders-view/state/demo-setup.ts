import { DEMO_SERVER_ID, type createDemoScenario } from "@/demo/scenario";
import type { SetupProject, SetupSpace } from "@/folders-view/model/setup";
import { buildWorkspaceStructureProjects } from "@/projects/workspace-structure";
import { normalizeProjectDescriptor, normalizeWorkspaceDescriptor } from "@/stores/session-store";
import { setupInputForDaemon, type RawDaemon } from "./setup-input";

type DemoScenario = ReturnType<typeof createDemoScenario>;

interface DemoFolderSetupInput {
  projects: SetupProject[];
  spaces: SetupSpace[];
}

/**
 * The Demo's made-up Projects and Spaces as the folder set-up reads a real daemon's, through the
 * same projection and with the Projects folder the Demo advertises, so the Demo's folders are
 * keyed and named as its existing sidebar shows them. The Demo also keeps a Project that has no
 * Space yet, as its own sidebar lists it, under its root directory.
 */
export function demoFolderSetupInput(
  scenario: Pick<DemoScenario, "projects" | "workspaces"> & {
    projectsRoot: string | null;
    /** Today's Demo list's Project keys, in its order; the folders follow it. */
    order?: readonly string[];
  },
): DemoFolderSetupInput {
  const daemon: RawDaemon = {
    serverId: DEMO_SERVER_ID,
    projectsRoot: scenario.projectsRoot,
    projects: scenario.projects.map(normalizeProjectDescriptor),
    workspaces: scenario.workspaces.map(normalizeWorkspaceDescriptor),
  };
  // Null means a Space's owner is offline, which the Demo's single made-up daemon never is.
  const input = setupInputForDaemon({ serverId: DEMO_SERVER_ID, daemons: [daemon] }) ?? {
    projects: [],
    spaces: [],
  };
  const keys = new Set(input.projects.map(({ key }) => key));
  const rootOf = new Map(
    scenario.projects.map((project) => [project.projectKey, project.projectRootPath]),
  );
  const empty: SetupProject[] = [];
  for (const project of buildWorkspaceStructureProjects({ sessions: [daemon] })) {
    if (keys.has(project.viewKey)) continue;
    const directory = project.projectKey === null ? null : (rootOf.get(project.projectKey) ?? null);
    empty.push({ key: project.viewKey, name: project.projectName, directory });
  }
  const projects = [...input.projects, ...empty];
  return { projects: orderLikeToday(projects, scenario.order ?? []), spaces: input.spaces };
}

/** Projects in today's list's order; any it does not name keep their place after it. */
function orderLikeToday(projects: SetupProject[], order: readonly string[]): SetupProject[] {
  const rank = new Map(order.map((key, index) => [key, index]));
  const last = order.length;
  return projects
    .map((project, index) => ({ project, index, rank: rank.get(project.key) ?? last }))
    .sort((left, right) => left.rank - right.rank || left.index - right.index)
    .map(({ project }) => project);
}

/**
 * What the Demo's folder list draws: only the Projects today's Demo list shows (it follows the
 * sidebar's project filters), and only Spaces that hold a thread, so the Demo draws no empty
 * folders for its quiet Projects. A Project left with no Space is left out.
 */
export function demoFolderView(
  input: DemoFolderSetupInput,
  shown: { projects: ReadonlySet<string>; spacesWithThreads: ReadonlySet<string> },
): DemoFolderSetupInput {
  const spaces = input.spaces.filter(
    (space) => shown.projects.has(space.projectKey) && shown.spacesWithThreads.has(space.id),
  );
  const withSpaces = new Set(spaces.map((space) => space.projectKey));
  return { projects: input.projects.filter(({ key }) => withSpaces.has(key)), spaces };
}
