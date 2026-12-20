import { expect, test } from "vitest";
import { createDemoScenario } from "@/demo/scenario";
import { demoFolderSetupInput } from "./demo-setup";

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
