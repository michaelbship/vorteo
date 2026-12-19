import { describe, expect, it } from "vitest";
import { folderMenuItems } from "./folder-menu-model";

describe("folderMenuItems", () => {
  it.each([
    [false, false, ["rename", "move", "pin", "set-place", "remove"]],
    [false, true, ["rename", "move", "pin", "set-place", "clear-place", "remove"]],
    [true, false, ["rename", "move", "unpin", "set-place", "remove"]],
    [true, true, ["rename", "move", "unpin", "set-place", "clear-place", "remove"]],
  ])("orders actions when pinned=%s and hasPlace=%s", (pinned, hasPlace, expected) => {
    expect(folderMenuItems({ pinned, hasPlace })).toEqual(expected);
  });
});
