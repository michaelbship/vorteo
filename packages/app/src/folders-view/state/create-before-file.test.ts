import { expect, it } from "vitest";
import {
  applySidebarStatePatch,
  emptySidebarState,
  type SidebarStatePatch,
  type SidebarStateSnapshot,
} from "@getpaseo/protocol/sidebar-state";
import { newFolderPatch } from "@/folders-view/model/actions";
import { readTreeState } from "@/folders-view/model/tree-wire";
import { SidebarSync, type SidebarSyncStatus } from "@/sidebar-state/sync";
import { useSidebarSyncStatus } from "@/sidebar-state/use-sidebar-sync";
import {
  createFolderCreations,
  FolderFilingRefusedError,
  type QueueEvent,
} from "./create-before-file";
import { waitForSidebarSynced } from "./sidebar-acknowledgement";

// The model's own structural create, with its editId and position hint.
const CREATE_SHED = newFolderPatch({
  tree: readTreeState({}),
  folder: {
    id: "shed",
    name: "Garden shed",
    parentId: null,
    createdAt: "2026-12-20T00:00:00.000Z",
  },
  siblingEntries: [],
  editId: "create-shed",
});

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
  const creations = createFolderCreations(
    (listener) => {
      function onStatus(status: SidebarSyncStatus): void {
        if (status === "synced") listener("synced");
      }
      statusListeners.add(onStatus);
      return () => {
        statusListeners.delete(onStatus);
      };
    },
    () => true,
  );
  await sync.refresh();

  if (!CREATE_SHED) throw new Error("The model would not make the fixture folder");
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

it("a thread is not filed in an unsent folder while the queue cannot send, or with an old snapshot", async () => {
  let emit: (event: QueueEvent) => void = () => {};
  let canSend = true;
  const creations = createFolderCreations(
    (listener) => {
      emit = listener;
      return () => {
        emit = () => {};
      };
    },
    () => canSend,
  );
  const writes: string[] = [];
  function write(name: string) {
    return () => {
      writes.push(name);
      return Promise.resolve();
    };
  }
  creations.noteCreated("shed");
  // The queue stalls (the sidebar's Host went offline) while the thread waits: the move fails
  // and reports, instead of hanging and firing later.
  const waiting = creations.fileThread("shed", write("waited"));
  emit("stalled");
  await expect(waiting).rejects.toBeInstanceOf(FolderFilingRefusedError);
  // While it cannot send, a new filing in that folder is refused at once.
  canSend = false;
  expect(creations.fileThread("shed", write("refused"))).toBeNull();
  expect(writes).toEqual([]);
  // Once the queue has sent the folder, filing goes ahead.
  canSend = true;
  const later = creations.fileThread("shed", write("filed"));
  emit("synced");
  await later;
  expect(writes).toEqual(["filed"]);
});

it("the queue's answer is a move into synced, and a waiter ends when the Host changes", async () => {
  useSidebarSyncStatus.setState({ serverId: "host-a", status: "synced", retrying: false });
  const answer = waitForSidebarSynced();
  let settled: boolean | null = null;
  void answer.acknowledged.then((value) => {
    settled = value;
    return undefined;
  });
  // Another field changes while the status stays "synced": that is not an answer.
  useSidebarSyncStatus.setState({ retrying: true });
  await Promise.resolve();
  expect(settled).toBeNull();
  useSidebarSyncStatus.setState({ status: "syncing" });
  useSidebarSyncStatus.setState({ status: "synced" });
  await Promise.resolve();
  expect(settled).toBe(true);

  const orphan = waitForSidebarSynced();
  useSidebarSyncStatus.setState({ serverId: "host-b" });
  expect(await orphan.acknowledged).toBe(false);
});

it("only a folder made here and not yet sent holds a filing", () => {
  const queue: { listener: ((event: QueueEvent) => void) | null } = { listener: null };
  const creations = createFolderCreations(
    (listener) => {
      queue.listener = listener;
      return () => {
        queue.listener = null;
      };
    },
    () => true,
  );
  expect(creations.holds("shed")).toBe(false);
  creations.noteCreated("shed");
  expect(creations.holds("shed")).toBe(true);
  expect(creations.holds("kitchen")).toBe(false);
  queue.listener?.("synced");
  expect(creations.holds("shed")).toBe(false);
});
