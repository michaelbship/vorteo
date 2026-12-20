import { describe, expect, test } from "vitest";
import { createDemoScenario } from "@/demo/scenario";
import { demoFolderSetupInput } from "./demo-setup";

describe("the Demo's Projects and Spaces as the folder set-up reads them", () => {
  const { projects, spaces } = demoFolderSetupInput(createDemoScenario());
  const harbor = projects.find((project) => project.name === "Harbor");

  test("M1 a Demo Project becomes a set-up Project, named as the sidebar names it, placed at its root", () => {
    expect(harbor).toEqual({ key: expect.any(String), name: "Harbor", directory: "/demo/harbor" });
  });

  test("M2 a Demo Space becomes a set-up Space in its Project, with its name and directory", () => {
    expect(spaces.filter((space) => space.projectKey === harbor?.key)).toEqual([
      {
        id: "demo-workspace-quiet-0",
        projectKey: harbor?.key,
        name: "Dock schedule",
        directory: expect.stringMatching(/^\/demo\/harbor/),
        pinned: false,
      },
    ]);
  });

  test("M3 every Demo Project and Space is set up once, and none is pinned", () => {
    expect(projects.map((project) => project.name)).toEqual([
      "Atlas",
      "Observatory",
      "Field Notes",
      "Harbor",
      "Lexicon",
      "Relay Board",
    ]);
    expect(spaces).toHaveLength(9);
    expect(spaces.filter((space) => space.pinned)).toEqual([]);
  });
});
