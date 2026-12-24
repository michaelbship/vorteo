import { planFolderSetup, type SetupProject, type SetupSpace } from "./setup";
import { readTreeState, type TreeState } from "./tree-wire";
import { applySidebarStatePatch, emptySidebarState } from "@getpaseo/protocol/sidebar-state";

export interface DemoFolderTreeInput {
  serverId: string;
  at: string;
  projects: readonly SetupProject[];
  spaces: readonly SetupSpace[];
}

/**
 * The folder tree the Demo draws. The Demo has no Host, so nothing is stored: the tree is what
 * the set-up would make from the Demo's made-up Projects and Spaces, built the same way a real
 * Host's is, and its threads are filed by the same rule.
 */
export function buildDemoFolderTree(input: DemoFolderTreeInput): TreeState {
  const patch = planFolderSetup({
    ...input,
    // Applied here and never sent, so any id will do.
    editId: "demo-set-up",
    tree: { treeSetup: {} },
    existing: {
      sidebarFolders: {},
      itemFolder: {},
      childOrder: {},
      projectOrder: input.projects.map((project) => project.key),
      workspaceOrderByProject: {},
    },
  });
  return readTreeState(patch ? applySidebarStatePatch(emptySidebarState(), patch) : null);
}
