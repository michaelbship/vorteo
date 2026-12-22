import { describe, expect, it } from "vitest";
import {
  folderMenuItems,
  guardFolderRemoval,
  placeOptions,
  submitFolderRename,
} from "./folder-menu-model";

describe("folderMenuItems", () => {
  it.each([
    [false, false, false, false, ["rename", "move", "pin", "set-place", "remove"]],
    [false, true, false, false, ["rename", "move", "pin", "set-place", "clear-place", "remove"]],
    [true, false, false, false, ["rename", "move", "unpin", "set-place", "remove"]],
    [true, true, false, false, ["rename", "move", "unpin", "set-place", "clear-place", "remove"]],
    [false, false, true, false, ["focus", "rename", "move", "pin", "set-place", "remove"]],
    [
      false,
      false,
      true,
      true,
      ["focus", "project-settings", "rename", "move", "pin", "set-place", "remove"],
    ],
  ])(
    "orders actions when pinned=%s, hasPlace=%s, canFocus=%s and projectSettings=%s",
    (pinned, hasPlace, canFocus, projectSettings, expected) => {
      expect(folderMenuItems({ pinned, hasPlace, canFocus, projectSettings })).toEqual(expected);
    },
  );
});

describe("removing a folder from its menu", () => {
  it("M1 a second press while the confirmation is open asks nothing more and removes once", async () => {
    const answers: ((yes: boolean) => void)[] = [];
    const removed: string[] = [];
    const remove = guardFolderRemoval({
      confirm: () => new Promise<boolean>((resolve) => answers.push(resolve)),
      remove: () => {
        removed.push("oak");
        return true;
      },
      onFailed: () => removed.push("failed"),
    });
    const presses = [remove(), remove()];
    expect(answers).toHaveLength(1);
    for (const answer of answers) answer(true);
    await Promise.all(presses);
    expect(removed).toEqual(["oak"]);
    const later = remove();
    expect(answers).toHaveLength(2);
    answers[1]?.(false);
    await later;
    expect(removed).toEqual(["oak"]);
  });
});

const oak = { id: "oak", name: "Oak St Kitchen", parentId: null, createdAt: "" };

describe("renaming a folder", () => {
  it("N1 a name that only gains spaces closes without a write; a new name is written trimmed", () => {
    const writes: string[] = [];
    let saved = false;
    function renameFolder(_id: string, name: string) {
      writes.push(name);
      return saved;
    }
    expect(submitFolderRename({ folder: oak, typed: " Oak St Kitchen ", renameFolder })).toBe(
      "close",
    );
    expect(writes).toEqual([]);
    expect(submitFolderRename({ folder: oak, typed: " Oak St Pantry ", renameFolder })).toBe(
      "failed",
    );
    saved = true;
    expect(submitFolderRename({ folder: oak, typed: " Oak St Pantry ", renameFolder })).toBe(
      "close",
    );
    expect(writes).toEqual(["Oak St Pantry", "Oak St Pantry"]);
  });
});

describe("the preferred-place choices", () => {
  const listed = { serverId: "host", path: "/redwood/oak", label: "Oak St Kitchen" };

  it("N3 a stored place no longer listed is still offered, so the field shows it", () => {
    const stored = { serverId: "host", path: "/redwood/old-kitchen" };
    expect(placeOptions([listed], stored).map((option) => option.directory)).toEqual([
      { ...stored, label: "/redwood/old-kitchen" },
      listed,
    ]);
    expect(placeOptions([listed], { serverId: "host", path: "/redwood/oak" })).toHaveLength(1);
  });
});
