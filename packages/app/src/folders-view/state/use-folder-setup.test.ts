import { SidebarFolderPatchError } from "@getpaseo/protocol/sidebar-folders";
import {
  applySidebarStatePatch,
  emptySidebarState,
  type SidebarStatePatch,
  type SidebarStateSnapshot,
} from "@getpaseo/protocol/sidebar-state";
import { SidebarSync, type SidebarSyncStatus } from "@/sidebar-state/sync";
import type { TreePatch } from "@/folders-view/model/tree-wire";
import { expect, it } from "vitest";
import { commitFolderSetup, daemonsReadyForSetup, refusedSetups } from "./use-folder-setup";

const ready: Parameters<typeof daemonsReadyForSetup>[0] = {
  structure: "folders",
  demo: false,
  hostSnapshotApplied: true,
  treeSetup: {},
  loaded: { "host-a": true, "host-b": true },
  connected: new Set(["host-a", "host-b"]),
};

it("waits for an unhydrated daemon before setting up any connected daemon", () => {
  const loaded = { ...ready.loaded, "host-b": false };
  expect(daemonsReadyForSetup({ ...ready, loaded })).toEqual([]);
});

it("does not wait for a disconnected daemon or set one up", () => {
  const loaded = { ...ready.loaded, "host-c": false };
  expect(daemonsReadyForSetup({ ...ready, loaded })).toEqual(["host-a", "host-b"]);
});

it("skips the daemons already set up for the current authority", () => {
  expect(
    daemonsReadyForSetup({
      ...ready,
      treeSetup: { "host-a": { at: "2026-01-01T00:00:00.000Z" } },
    }),
  ).toEqual(["host-b"]);
});

it("does not set up when the existing sidebar is selected", () => {
  expect(daemonsReadyForSetup({ ...ready, structure: "today" })).toEqual([]);
});

it("does not set up a demo or before the Host’s sidebar snapshot", () => {
  expect(daemonsReadyForSetup({ ...ready, demo: true })).toEqual([]);
  expect(daemonsReadyForSetup({ ...ready, hostSnapshotApplied: false })).toEqual([]);
});

it("rethrows an unexpected setup write error", () => {
  const failure = new Error("Unexpected write failure");
  expect(() =>
    commitFolderSetup({}, () => {
      throw failure;
    }),
  ).toThrow(failure);
});

it("leaves a malformed setup retryable and accepts the next successful write", () => {
  const failure = new SidebarFolderPatchError("folder", "own_parent");
  expect(
    commitFolderSetup({}, () => {
      throw failure;
    }),
  ).toBe(false);
  const commits: TreePatch[] = [];
  expect(
    commitFolderSetup({}, (patch) => {
      commits.push(patch);
    }),
  ).toBe(true);
  expect(commits).toEqual([{}]);
});

const SETUP: SidebarStatePatch = {
  editId: "setup-edit",
  createIfAbsent: {
    "host-a": {
      at: "2026-12-20T00:00:00.000Z",
      treeFolders: {
        kitchen: {
          id: "kitchen",
          name: "Oak St Kitchen",
          parentId: null,
          createdAt: "2026-12-20T00:00:00.000Z",
        },
      },
    },
  },
};

/** A sidebar Host that answers each change at its current revision, applying it or not. */
async function sendSetup(hostApplies: boolean) {
  let remote: SidebarStateSnapshot = { revision: 1, state: emptySidebarState() };
  let local = emptySidebarState();
  const statuses: SidebarSyncStatus[] = [];
  const sync = new SidebarSync({
    pendingKey: `setup-answer-${Math.random()}`,
    read: async () => remote,
    async change(change) {
      if (change.type !== "patch") throw new Error("Unexpected initialize");
      if (hostApplies && remote.state) {
        remote = {
          revision: remote.revision + 1,
          state: applySidebarStatePatch(remote.state, change.patch),
        };
      }
      return remote;
    },
    readLocal: () => local,
    applyLocal(state) {
      local = state;
    },
    loadPending: async () => [],
    async savePending() {},
    status(status) {
      statuses.push(status);
    },
  });
  await sync.refresh();
  local = applySidebarStatePatch(local, SETUP);
  sync.record(SETUP);
  await sync.refresh();
  return { treeSetup: local.treeSetup ?? {}, lastStatus: statuses.at(-1) };
}

it("M3: a set-up the Host refused at the same revision is reported once the queue says synced", async () => {
  const refused = await sendSetup(false);
  expect(refused.lastStatus).toBe("synced");
  expect(refusedSetups(["host-a"], refused.treeSetup)).toEqual(["host-a"]);

  const taken = await sendSetup(true);
  expect(refusedSetups(["host-a"], taken.treeSetup)).toEqual([]);
});

it("waits for a reconnect before setting up a daemon whose set-up the Host refused", () => {
  expect(daemonsReadyForSetup({ ...ready, refused: new Set(["host-a"]) })).toEqual(["host-b"]);
});
