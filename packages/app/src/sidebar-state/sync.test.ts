import { expect, test } from "vitest";
import {
  applySidebarStatePatch,
  emptySidebarState,
  type SidebarStateChange,
  type SidebarStatePatch,
  type SidebarStateSnapshot,
} from "@getpaseo/protocol/sidebar-state";
import { SidebarSync, type SidebarSyncStatus } from "./sync";
import { createSidebarOutbox, splitThreadFolderPatch } from "./thread-folder-sync";

test("reconnect adopts remote state without uploading stale cache and retains offline edits", async () => {
  let remote: SidebarStateSnapshot = {
    revision: 4,
    state: { ...emptySidebarState(), projectOrder: ["b", "a"], collapsedProjects: { b: true } },
  };
  let local = { ...emptySidebarState(), projectOrder: ["stale"] };
  let online = true;
  let saved: SidebarStatePatch[] = [];
  let status: SidebarSyncStatus = "loading";
  const writes: SidebarStatePatch[] = [];
  const sync = new SidebarSync({
    pendingKey: "existing-sync-tests",
    read: async () => {
      if (!online) throw new Error("offline");
      return remote;
    },
    change: async (change) => {
      if (!online) throw new Error("offline");
      if (change.type !== "patch") throw new Error("must not initialize existing state");
      writes.push(change.patch);
      remote = {
        revision: remote.revision + 1,
        state: applySidebarStatePatch(remote.state!, change.patch),
      };
      return remote;
    },
    readLocal: () => local,
    applyLocal: (state) => {
      local = state;
    },
    loadPending: async () => [],
    savePending: async (patches) => {
      saved = patches;
    },
    status: (value) => {
      status = value;
    },
  });
  await sync.refresh();
  expect(local.projectOrder).toEqual(["b", "a"]);
  expect(writes).toEqual([]);
  online = false;
  sync.record({ collapsedProjects: { a: true } });
  await sync.refresh();
  expect(status).toBe("pending");
  expect(saved).toEqual([{ collapsedProjects: { a: true } }]);
  remote = { revision: 5, state: { ...remote.state!, projectOrder: ["a", "b"] } };
  online = true;
  await sync.refresh();
  expect(local.projectOrder).toEqual(["a", "b"]);
  expect(local.collapsedProjects).toEqual({ a: true, b: true });
  expect(saved).toEqual([]);
  expect(status).toBe("synced");
});

test("reload restores queued edits and a failed local save can be retried", async () => {
  let local = emptySidebarState();
  let failSave = true;
  let remote = { ...emptySidebarState(), projectOrder: ["second", "first"] };
  let stored: SidebarStatePatch[] = [{ collapsedProjects: { first: true } }];
  const statuses: SidebarSyncStatus[] = [];
  const sync = new SidebarSync({
    pendingKey: "existing-sync-tests",
    read: async () => ({ revision: 1, state: remote }),
    change: async (change) => {
      if (change.type !== "patch") throw new Error("Unexpected initialize");
      remote = applySidebarStatePatch(remote, change.patch);
      return { revision: 2, state: remote };
    },
    readLocal: () => local,
    applyLocal: (state) => {
      local = state;
    },
    loadPending: async () => stored,
    savePending: async (patches) => {
      if (failSave) throw new Error("Storage full");
      stored = patches;
    },
    status: (status) => {
      statuses.push(status);
    },
  });
  sync.record({ collapsedProjects: { second: true } });
  await sync.refresh();
  expect(statuses.at(-1)).toBe("pending");
  expect(stored).toEqual([{ collapsedProjects: { first: true } }]);
  failSave = false;
  await sync.refresh();
  expect(local.collapsedProjects).toEqual({ first: true, second: true });
  expect(local.projectOrder).toEqual(["second", "first"]);
  expect(stored).toEqual([]);
  expect(statuses.at(-1)).toBe("synced");
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("a stopped instance's late acknowledgement cannot erase remounted offline edits", async () => {
  const acknowledgement = deferred<SidebarStateSnapshot>();
  const sent = deferred<void>();
  const oldPatch = { projectOrder: ["old"] };
  const newPatch = { projectOrder: ["new"] };
  let saved: SidebarStatePatch[] = [];
  let remote = emptySidebarState();
  let online = true;
  const ports = {
    pendingKey: "late-acknowledgement",
    read: async () => {
      if (!online) throw new Error("offline");
      return { revision: 1, state: remote };
    },
    change: async (change: SidebarStateChange) => {
      if (change.type !== "patch") throw new Error("Unexpected initialize");
      if (remote.projectOrder.length > 0) {
        remote = applySidebarStatePatch(remote, change.patch);
        return { revision: 3, state: remote };
      }
      // The request was sent. Stopping the client does not cancel the server's write.
      remote = applySidebarStatePatch(remote, oldPatch);
      sent.resolve();
      return acknowledgement.promise;
    },
    readLocal: emptySidebarState,
    applyLocal: () => {},
    loadPending: async () => saved,
    savePending: async (patches: SidebarStatePatch[]) => {
      saved = patches;
    },
    status: () => {},
  };
  const old = new SidebarSync(ports);
  old.record(oldPatch);
  const oldRefresh = old.refresh();
  await sent.promise;
  old.stop();
  online = false;
  const replacement = new SidebarSync(ports);
  replacement.record(newPatch);
  await replacement.refresh();
  expect(saved).toEqual([oldPatch, newPatch]);
  acknowledgement.resolve({ revision: 2, state: remote });
  await oldRefresh;
  expect(remote.projectOrder).toEqual(["old"]);
  expect(saved).toEqual([oldPatch, newPatch]);
  replacement.stop();
  const reloaded = new SidebarSync(ports);
  reloaded.record({ collapsedPinned: true });
  await reloaded.refresh();
  expect(saved).toEqual([oldPatch, newPatch, { collapsedPinned: true }]);
  online = true;
  await reloaded.refresh();
  expect(remote.projectOrder).toEqual(["new"]);
  expect(remote.collapsedPinned).toBe(true);
  expect(saved).toEqual([]);
  reloaded.stop();
});

test("remount loads after both in-flight and queued saves from the stopped instance", async () => {
  const saving = deferred<void>();
  const releaseSave = deferred<void>();
  let saved: SidebarStatePatch[] = [];
  let writes = 0;
  let loads = 0;
  const oldPatch = { projectOrder: ["old"] };
  const queuedPatch = { collapsedPinned: true };
  const newPatch = { projectOrder: ["new"] };
  const ports = {
    pendingKey: "pending-save-remount",
    read: async () => {
      throw new Error("offline");
    },
    change: async () => {
      throw new Error("offline");
    },
    readLocal: emptySidebarState,
    applyLocal: () => {},
    loadPending: async () => {
      loads++;
      return saved;
    },
    savePending: async (patches: SidebarStatePatch[]) => {
      if (++writes === 1) {
        saving.resolve();
        await releaseSave.promise;
      }
      saved = patches;
    },
    status: () => {},
  };
  const old = new SidebarSync(ports);
  old.record(oldPatch);
  await saving.promise;
  old.record(queuedPatch);
  const oldRefresh = old.refresh();
  old.stop();
  const replacement = new SidebarSync(ports);
  replacement.record(newPatch);
  const replacementRefresh = replacement.refresh();
  await Promise.resolve();
  expect(loads).toBe(1);
  releaseSave.resolve();
  await Promise.all([oldRefresh, replacementRefresh]);
  expect(saved).toEqual([oldPatch, queuedPatch, newPatch]);
  old.record({ projectOrder: ["stopped"] });
  await old.refresh();
  expect(saved).toEqual([oldPatch, queuedPatch, newPatch]);
  replacement.stop();
});

test("edits recorded before hydration survive stop and load into the next instance", async () => {
  const hydration = deferred<SidebarStatePatch[]>();
  const retained = { collapsedPinned: true };
  const early = { projectOrder: ["early"] };
  const later = { projectOrder: ["later"] };
  let saved: SidebarStatePatch[] = [retained];
  let loads = 0;
  const ports = {
    pendingKey: "stop-before-hydration",
    read: async () => {
      throw new Error("offline");
    },
    change: async () => {
      throw new Error("offline");
    },
    readLocal: emptySidebarState,
    applyLocal: () => {},
    loadPending: async () => (++loads === 1 ? hydration.promise : saved),
    savePending: async (patches: SidebarStatePatch[]) => {
      saved = patches;
    },
    status: () => {},
  };
  const old = new SidebarSync(ports);
  old.record(early);
  old.stop();
  const replacement = new SidebarSync(ports);
  replacement.record(later);
  hydration.resolve([retained]);
  await replacement.refresh();
  expect(saved).toEqual([retained, early, later]);
  replacement.stop();
});

test("conditional read passes current revision and handles notModified without clearing local state", async () => {
  const remoteState = { ...emptySidebarState(), projectOrder: ["alpha", "beta"] };
  let local = emptySidebarState();
  let applyCount = 0;
  let changeCount = 0;
  const seenRevisions: Array<number | undefined> = [];
  const statuses: SidebarSyncStatus[] = [];
  const sync = new SidebarSync({
    pendingKey: "conditional-read-test",
    read: async (ifNoneMatchRevision) => {
      seenRevisions.push(ifNoneMatchRevision);
      if (ifNoneMatchRevision === 7) {
        return { revision: 7, state: null, notModified: true };
      }
      return { revision: 7, state: remoteState };
    },
    change: async () => {
      changeCount++;
      return { revision: 8, state: local };
    },
    readLocal: () => local,
    applyLocal: (state) => {
      applyCount++;
      local = state;
    },
    loadPending: async () => [],
    savePending: async () => {},
    status: (value) => {
      statuses.push(value);
    },
  });
  await sync.refresh();
  expect(seenRevisions).toEqual([undefined]);
  expect(local.projectOrder).toEqual(["alpha", "beta"]);
  expect(applyCount).toBe(1);
  expect(statuses.at(-1)).toBe("synced");

  await sync.refresh();
  expect(seenRevisions).toEqual([undefined, 7]);
  expect(local.projectOrder).toEqual(["alpha", "beta"]);
  expect(applyCount).toBe(1);
  expect(changeCount).toBe(0);
  expect(statuses.at(-1)).toBe("synced");
  sync.stop();
});

test("applyRemoteSnapshot updates local state immediately and preserves pending edits", async () => {
  let local = emptySidebarState();
  let status: SidebarSyncStatus = "loading";
  const sync = new SidebarSync({
    pendingKey: "push-snapshot-test",
    read: async () => ({
      revision: 2,
      state: { ...emptySidebarState(), projectOrder: ["initial"] },
    }),
    change: async () => {
      throw new Error("offline");
    },
    readLocal: () => local,
    applyLocal: (state) => {
      local = state;
    },
    loadPending: async () => [],
    savePending: async () => {},
    status: (value) => {
      status = value;
    },
  });
  await sync.refresh();
  expect(local.projectOrder).toEqual(["initial"]);
  expect(status).toBe("synced");

  sync.applyRemoteSnapshot({
    revision: 3,
    state: { ...emptySidebarState(), projectOrder: ["pushed", "initial"] },
  });
  expect(local.projectOrder).toEqual(["pushed", "initial"]);
  expect(status).toBe("synced");

  // Stale revision is ignored.
  sync.applyRemoteSnapshot({
    revision: 2,
    state: { ...emptySidebarState(), projectOrder: ["stale"] },
  });
  expect(local.projectOrder).toEqual(["pushed", "initial"]);

  // Pending offline edit is reapplied on top of incoming remote snapshot.
  sync.record({ collapsedPinned: true });
  await sync.refresh();
  expect(status).toBe("pending");
  sync.applyRemoteSnapshot({
    revision: 4,
    state: { ...emptySidebarState(), projectOrder: ["newer"] },
  });
  expect(local.projectOrder).toEqual(["newer"]);
  expect(local.collapsedPinned).toBe(true);
  expect(status).toBe("pending");
  sync.stop();
});

function memoryStorage(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  return {
    items,
    getItem: async (key: string) => items.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      items.set(key, value);
    },
  };
}

test("M2: edits a sidebar host cannot store are held back, not sent and not called saved", async () => {
  let advertised = false;
  let remote: SidebarStateSnapshot = { revision: 1, state: emptySidebarState() };
  let local = emptySidebarState();
  let saved: SidebarStatePatch[] = [];
  const statuses: SidebarSyncStatus[] = [];
  const sent: SidebarStatePatch[] = [];
  const sync = new SidebarSync({
    pendingKey: "held-edits",
    read: async () => remote,
    change: async (change) => {
      if (change.type !== "patch") throw new Error("Unexpected initialize");
      sent.push(change.patch);
      // A host without the feature strips what it does not know and answers as usual.
      const { base } = splitThreadFolderPatch(change.patch);
      const patch = advertised ? change.patch : (base ?? {});
      remote = {
        revision: remote.revision + 1,
        state: applySidebarStatePatch(remote.state!, patch),
      };
      return remote;
    },
    readLocal: () => local,
    applyLocal: (state) => {
      local = state;
    },
    loadPending: async () => [],
    savePending: async (patches) => {
      saved = patches;
    },
    status: (status) => {
      statuses.push(status);
    },
    hold: (patch) => {
      if (advertised) return { send: patch, held: null };
      const { base, threadFolders } = splitThreadFolderPatch(patch);
      return { send: base ?? {}, held: threadFolders };
    },
  });
  await sync.refresh();
  sync.record({ startingPlaces: { host: { path: "/start" } } });
  sync.record({ collapsedProjects: { a: true } });
  await sync.refresh();

  // The ordinary edit went; the place did not, stays queued and is not reported as saved.
  expect(sent).toEqual([{ collapsedProjects: { a: true } }]);
  expect(saved).toEqual([{ startingPlaces: { host: { path: "/start" } } }]);
  expect(statuses.at(-1)).toBe("pending");
  expect(local.startingPlaces).toEqual({ host: { path: "/start" } });

  // Nothing more is sent while the feature stays off.
  await sync.refresh();
  expect(sent).toHaveLength(1);

  // The host is updated: the held edit goes and the queue empties.
  advertised = true;
  await sync.refresh();
  expect(sent.at(-1)).toEqual({ startingPlaces: { host: { path: "/start" } } });
  expect(saved).toEqual([]);
  expect(statuses.at(-1)).toBe("synced");
  expect(remote.state?.startingPlaces).toEqual({ host: { path: "/start" } });
});

test("M1: an earlier app that empties the shared outbox leaves the folder edits waiting", async () => {
  const storage = memoryStorage();
  const outbox = createSidebarOutbox(storage, "host");
  await outbox.save([
    { collapsedProjects: { a: true }, startingPlaces: { host: { path: "/start" } } },
    { folderPlaces: { shed: null } },
  ]);

  // An earlier app reads only the key it knows; nothing there names a record it would strip.
  const shared = JSON.parse(storage.items.get("sidebar-sync-outbox:host") ?? "null");
  expect(shared).toEqual([{ collapsedProjects: { a: true } }]);
  // It sends what it read and writes back an empty outbox.
  storage.items.set("sidebar-sync-outbox:host", "[]");

  expect(await createSidebarOutbox(storage, "host").load()).toEqual([
    { startingPlaces: { host: { path: "/start" } } },
    { folderPlaces: { shed: null } },
  ]);
});

test("fields that travel on a folder patch only are held and queued with the folder edits", async () => {
  // An undo of a tidy, a rename and a guarded removal, each beside an ordinary edit.
  const patchOnly: SidebarStatePatch[] = [
    { collapsedProjects: { a: true }, restoreFolders: ["shed"] },
    { treeFolderEdits: { shed: { name: "Garden shed" } } },
    { removeExpecting: { shed: { entries: ["thread:host:t1"] } } },
  ];
  expect(patchOnly.map(splitThreadFolderPatch)).toEqual([
    { base: { collapsedProjects: { a: true } }, threadFolders: { restoreFolders: ["shed"] } },
    { base: null, threadFolders: patchOnly[1] },
    { base: null, threadFolders: patchOnly[2] },
  ]);

  // None of them reaches the queue an earlier app rewrites, and all survive a reload.
  const storage = memoryStorage();
  await createSidebarOutbox(storage, "host").save(patchOnly);
  expect(JSON.parse(storage.items.get("sidebar-sync-outbox:host") ?? "null")).toEqual([
    { collapsedProjects: { a: true } },
  ]);
  expect(await createSidebarOutbox(storage, "host").load()).toEqual([
    { collapsedProjects: { a: true } },
    { restoreFolders: ["shed"] },
    patchOnly[1],
    patchOnly[2],
  ]);
});

test("a damaged folder-edit outbox costs only the damaged entries", async () => {
  const storage = memoryStorage({
    "sidebar-sync-outbox:host": JSON.stringify([{ collapsedProjects: { a: true } }]),
    "sidebar-thread-folders-outbox:host": JSON.stringify([
      { startingPlaces: { host: { path: "" } } },
      { startingPlaces: { host: { path: "/start" } } },
    ]),
  });
  expect(await createSidebarOutbox(storage, "host").load()).toEqual([
    { collapsedProjects: { a: true } },
    { startingPlaces: { host: { path: "/start" } } },
  ]);
  storage.items.set("sidebar-thread-folders-outbox:host", "not json");
  expect(await createSidebarOutbox(storage, "host").load()).toEqual([
    { collapsedProjects: { a: true } },
  ]);
});
