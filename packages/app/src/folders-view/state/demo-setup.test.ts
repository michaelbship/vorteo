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

test("N2 the Demo's folders follow today's Demo list's Project order", () => {
  const scenario = createDemoScenario();
  const unordered = demoFolderSetupInput({ ...scenario, projectsRoot: null });
  const byName = [...unordered.projects].sort((left, right) => left.name.localeCompare(right.name));
  const { projects } = demoFolderSetupInput({
    ...scenario,
    projectsRoot: null,
    order: byName.slice(0, -1).map(({ key }) => key),
  });
  // The Project today's list does not name keeps its place after the named ones.
  expect(projects.map(({ name }) => name)).toEqual([
    "Atlas",
    "Field Notes",
    "Harbor",
    "Lexicon",
    "Observatory",
    "Relay Board",
  ]);
});
