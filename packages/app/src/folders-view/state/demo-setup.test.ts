import { expect, test } from "vitest";
import { createDemoScenario } from "@/demo/scenario";
import { demoFolderSetupInput, demoFolderView } from "./demo-setup";

test("M1 the Demo's Projects, one with no Spaces included, and its Spaces are set up as its sidebar keys them", () => {
  const scenario = createDemoScenario();
  const empty = {
    ...scenario.projects[0]!,
    projectId: "demo-project-empty",
    projectKey: "demo-project-empty",
    projectDisplayName: "Granary",
    projectRootPath: "/demo/granary",
  };
  const { projects, spaces } = demoFolderSetupInput({
    projects: [...scenario.projects, empty],
    workspaces: scenario.workspaces,
    projectsRoot: null,
  });
  expect(projects.map(({ name, directory }) => [name, directory])).toEqual([
    ["Atlas", "/demo/atlas"],
    ["Observatory", "/demo/observatory"],
    ["Field Notes", "/demo/field-notes"],
    ["Harbor", "/demo/harbor"],
    ["Lexicon", "/demo/lexicon"],
    ["Relay Board", "/demo/relay-board"],
    ["Granary", "/demo/granary"],
  ]);
  const harbor = projects.find((project) => project.name === "Harbor");
  expect(spaces.filter((space) => space.projectKey === harbor?.key)).toEqual([
    {
      id: "demo-workspace-quiet-0",
      projectKey: harbor?.key,
      name: "Dock schedule",
      directory: expect.stringMatching(/^\/demo\/harbor/),
      pinned: false,
    },
  ]);
  expect(spaces).toHaveLength(9);
  expect(spaces.filter((space) => space.pinned)).toEqual([]);
});

test("N2 and M7: the Demo's folders follow today's list by Space: its filter, its order, and no Space without a thread", () => {
  const scenario = createDemoScenario();
  const input = demoFolderSetupInput({ ...scenario, projectsRoot: null });
  const spacesOf = (name: string) => {
    const key = input.projects.find((project) => project.name === name)!.key;
    return input.spaces.filter((space) => space.projectKey === key).map(({ id }) => id);
  };
  // Today's list, filtered, shows Observatory before Atlas, and Harbor; Field Notes is filtered
  // out. Harbor's Space holds no thread.
  const spaceRank = new Map([
    ...spacesOf("Observatory").map((id) => [id, 0] as const),
    ...spacesOf("Atlas").map((id) => [id, 1] as const),
    ...spacesOf("Harbor").map((id) => [id, 2] as const),
  ]);
  const view = demoFolderView(input, {
    spaceRank,
    spacesWithThreads: new Set([
      ...spacesOf("Atlas"),
      ...spacesOf("Observatory"),
      ...spacesOf("Field Notes"),
    ]),
  });
  expect(view.projects.map(({ name }) => name)).toEqual(["Observatory", "Atlas"]);
  expect(new Set(view.spaces.map(({ id }) => id))).toEqual(
    new Set([...spacesOf("Observatory"), ...spacesOf("Atlas")]),
  );
});
