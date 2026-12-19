import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { SidebarStructure } from "@/folders-view/model/structure";
import { SidebarListSwitch } from "./sidebar-list-switch";

const cases: { name: string; structure: SidebarStructure }[] = [
  { name: "T1 draws the folder sidebar only", structure: "folders" },
  { name: "T2 draws today's sidebar without rendering the folder sidebar", structure: "today" },
  { name: "T4 draws the loading sidebar only", structure: "loading" },
];

it.each(cases)("$name", ({ structure }) => {
  const rendered: SidebarStructure[] = [];

  function Sidebar({ kind }: { kind: SidebarStructure }) {
    rendered.push(kind);
    return <div data-sidebar={kind} />;
  }

  renderToStaticMarkup(
    createElement(SidebarListSwitch, {
      structure,
      today: createElement(Sidebar, { kind: "today" }),
      folders: createElement(Sidebar, { kind: "folders" }),
      loading: createElement(Sidebar, { kind: "loading" }),
    }),
  );

  expect(rendered).toEqual([structure]);
});
