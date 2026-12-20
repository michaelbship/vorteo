import { DEMO_SERVER_ID, type createDemoScenario } from "@/demo/scenario";
import type { SetupProject, SetupSpace } from "@/folders-view/model/setup";
import { normalizeProjectDescriptor, normalizeWorkspaceDescriptor } from "@/stores/session-store";
import { setupInputForDaemon } from "./setup-input";

type DemoScenario = ReturnType<typeof createDemoScenario>;

interface DemoFolderSetupInput {
  projects: SetupProject[];
  spaces: SetupSpace[];
}

/**
 * The Demo's made-up Projects and Spaces as the folder set-up reads a real daemon's, through the
 * same projection, so the Demo's folders are keyed and named as its existing sidebar shows them.
 */
export function demoFolderSetupInput(
  scenario: Pick<DemoScenario, "projects" | "workspaces">,
): DemoFolderSetupInput {
  const input = setupInputForDaemon({
    serverId: DEMO_SERVER_ID,
    daemons: [
      {
        serverId: DEMO_SERVER_ID,
        projects: scenario.projects.map(normalizeProjectDescriptor),
        workspaces: scenario.workspaces.map(normalizeWorkspaceDescriptor),
      },
    ],
  });
  // Null means a Space's owner is offline, which the Demo's single made-up daemon never is.
  return input ?? { projects: [], spaces: [] };
}
