import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { SidebarViewMode } from "@/folders-view/directories/view-mode";
import type { SidebarStructure } from "@/folders-view/model/structure";
import type { SidebarGroupMode } from "@/stores/sidebar-view-store";
import { SidebarListSwitch } from "./sidebar-list-switch";

type Drawn = "today" | "folders" | "byDirectory" | "loading";

const cases: {
  name: string;
  structure: SidebarStructure;
  groupMode?: SidebarGroupMode;
  viewMode?: SidebarViewMode;
  drawn: Drawn;
}[] = [
  { name: "T1 draws the folder sidebar only", structure: "folders", drawn: "folders" },
  {
    name: "T2 draws today's sidebar without rendering the folder sidebar",
    structure: "today",
    drawn: "today",
  },
  { name: "T4 draws the loading sidebar only", structure: "loading", drawn: "loading" },
  {
    name: "T5 draws By directory in place of the folder list",
    structure: "folders",
    viewMode: "directory",
    drawn: "byDirectory",
  },
  {
    name: "T6 draws today's sidebar while grouped by status, even where folders are drawn",
    structure: "folders",
    groupMode: "status",
    viewMode: "directory",
    drawn: "today",
  },
];

it.each(cases)("$name", ({ structure, groupMode = "project", viewMode = "folders", drawn }) => {
  const rendered: Drawn[] = [];

  function Sidebar({ kind }: { kind: Drawn }) {
    rendered.push(kind);
    return <div data-sidebar={kind} />;
  }

  renderToStaticMarkup(
    createElement(SidebarListSwitch, {
      structure,
      groupMode,
      viewMode,
      today: createElement(Sidebar, { kind: "today" }),
      folders: createElement(Sidebar, { kind: "folders" }),
      byDirectory: createElement(Sidebar, { kind: "byDirectory" }),
      loading: createElement(Sidebar, { kind: "loading" }),
    }),
  );

  expect(rendered).toEqual([drawn]);
});
