import { expect, it } from "vitest";
import { heldActions, holdFolderSidebarActions } from "./held-actions";

it("declines every folder edit while setup is waiting for the Host", () => {
  const actions = heldActions();
  const folderId = "folder";
  const thread = { serverId: "host", threadId: "thread" };
  expect(actions.newFolder({ parentId: null, name: "Work" })).toBe(null);
  expect(actions.renameFolder(folderId, "Work")).toBe(false);
  expect(actions.removeFolder(folderId)).toBe(false);
  expect(actions.moveFolder({ folderId, targetFolderId: null })).toBe(false);
  expect(actions.moveThread({ thread, targetFolderId: null })).toBe(null);
  expect(actions.setFolderPinned({ folderId, pinned: true })).toBe(false);
  expect(actions.setFolderCollapsed({ folderId, collapsed: true })).toBe(false);
  expect(actions.setFolderPlace(folderId, { serverId: "host", path: "/work" })).toBe(false);
});

it("uses the current hold even from a callback captured before setup started", () => {
  const input = { folderId: "folder", collapsed: true };
  let writes = 0;
  let held = false;
  const actions = holdFolderSidebarActions(
    {
      ...heldActions(),
      setFolderCollapsed() {
        writes += 1;
        return true;
      },
    },
    () => held,
  );
  const toggle = actions.setFolderCollapsed;

  held = true;
  expect(toggle(input)).toBe(false);
  expect(writes).toBe(0);
  held = false;
  expect(toggle(input)).toBe(true);
  expect(writes).toBe(1);
});
