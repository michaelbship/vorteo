/**
 * @vitest-environment jsdom
 */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectsFolderRow } from "@/add-project-flow/folder-browser";
import { ProjectsFolderRowView } from "./add-project-flow-projects-folder";

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const ROW: ProjectsFolderRow = {
  id: "folder:/work/site",
  title: "site",
  target: {} as ProjectsFolderRow["target"],
  path: "/work/site",
  git: true,
  projectId: null,
  action: "enter",
  canAdd: true,
};

describe("ProjectsFolderRowView", () => {
  it("keeps Add beside the row's own button, each with its own press and name", () => {
    const onSelect = vi.fn();
    const onAdd = vi.fn();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const view = render(
      <ProjectsFolderRowView row={ROW} active disabled={false} onSelect={onSelect} onAdd={onAdd} />,
    );

    // React Native Web renders a button role as a <button>, which may not contain another.
    expect(view.container.querySelector("button button")).toBeNull();
    const open = screen.getByRole("button", { name: "Open folder site" });
    const add = screen.getByRole("button", { name: "Add site as project" });
    expect(open.contains(add)).toBe(false);
    expect(open.tabIndex).toBe(0);

    fireEvent.click(add);
    expect([onAdd.mock.calls.length, onSelect.mock.calls.length]).toEqual([1, 0]);
    fireEvent.click(open);
    fireEvent.click(screen.getByText("site"));
    expect([onAdd.mock.calls.length, onSelect.mock.calls.length]).toEqual([1, 2]);
    expect(errorSpy).not.toHaveBeenCalled();
  });
});
