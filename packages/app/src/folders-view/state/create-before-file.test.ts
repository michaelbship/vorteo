import { expect, it } from "vitest";
import {
  applySidebarStatePatch,
  emptySidebarState,
  type SidebarStatePatch,
  type SidebarStateSnapshot,
} from "@getpaseo/protocol/sidebar-state";
import { SidebarSync, type SidebarSyncStatus } from "@/sidebar-state/sync";
import { createFolderCreations } from "./create-before-file";

const CREATE_SHED: SidebarStatePatch = {
  treeFolders: {
    shed: {
      id: "shed",
      name: "Garden shed",
      parentId: null,
      createdAt: "2026-12-20T00:00:00.000Z",
    },
  },
};

it("M4b: files a thread in a folder made here only after the queue has sent the folder", async () => {
  const events: string[] = [];
  const folderSent = Promise.withResolvers<void>();
  const hostAnswers = Promise.withResolvers<void>();
  const statusListeners = new Set<(status: SidebarSyncStatus) => void>();
  let remote: SidebarStateSnapshot = { revision: 1, state: emptySidebarState() };
  let local = emptySidebarState();
  let saved: SidebarStatePatch[] = [];
  const sync = new SidebarSync({
    pendingKey: `create-before-file-${Math.random()}`,
    read: async () => remote,
    async change(change) {
      if (change.type !== "patch") throw new Error("Unexpected initialize");
      events.push("folder sent");
      folderSent.resolve();
      await hostAnswers.promise;
      remote = {
        revision: remote.revision + 1,
        state: applySidebarStatePatch(remote.state ?? emptySidebarState(), change.patch),
      };
      return remote;
    },
    readLocal: () => local,
    applyLocal(state) {
      local = state;
    },
    loadPending: async () => saved,
    async savePending(patches) {
      saved = patches;
    },
    status(status) {
      for (const listener of statusListeners) listener(status);
    },
  });
  const creations = createFolderCreations((listener) => {
    function onStatus(status: SidebarSyncStatus): void {
      if (status === "synced") listener();
    }
    statusListeners.add(onStatus);
    return () => {
      statusListeners.delete(onStatus);
    };
  });
  await sync.refresh();

  sync.record(CREATE_SHED);
  creations.noteCreated("shed");
  const filed = creations.fileThread("shed", async () => {
    events.push("thread filed");
  });
  await folderSent.promise;

  expect(events).toEqual(["folder sent"]);
  hostAnswers.resolve();
  await filed;
  expect(events).toEqual(["folder sent", "thread filed"]);
  expect(remote.state?.treeFolders?.shed?.name).toBe("Garden shed");
});
