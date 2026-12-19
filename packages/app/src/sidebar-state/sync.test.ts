import { expect, test } from "vitest";
import {
  applySidebarStatePatch,
  emptySidebarState,
  type SidebarState,
  type SidebarStateChange,
  type SidebarStatePatch,
  type SidebarStateSnapshot,
} from "@getpaseo/protocol/sidebar-state";
import { SIDEBAR_STRUCTURAL_PATCH_REFUSED } from "@getpaseo/protocol/sidebar-tree";
import { nextSidebarBatch, SidebarSync, type SidebarSyncStatus } from "./sync";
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

const AT = "2026-12-19T00:00:00Z";
function treeFolder(id: string, name = id) {
  return { id, name, parentId: null, createdAt: AT };
}
// A set-up of the folder sidebar for one daemon, then the edits a person may queue behind it.
const SETUP: SidebarStatePatch = {
  editId: "setup-host",
  createIfAbsent: { host: { at: AT, treeFolders: { shed: treeFolder("shed") } } },
};
const REMOVE: SidebarStatePatch = { editId: "remove-shed", treeFolders: { shed: null } };
const RENAME: SidebarStatePatch = { treeFolderEdits: { attic: { name: "Loft" } } };

/** A sidebar host that records each change it is sent, with a queue that can be saved and reloaded. */
function queueHarness(input: {
  stored?: SidebarStatePatch[];
  failOn?: (patch: SidebarStatePatch) => boolean;
}) {
  const sent: SidebarStatePatch[] = [];
  let saved: SidebarStatePatch[] = input.stored ?? [];
  let remote: SidebarStateSnapshot = { revision: 1, state: emptySidebarState() };
  let local = emptySidebarState();
  const sync = new SidebarSync({
    pendingKey: `queue-${Math.random()}`,
    read: async () => remote,
    change: async (change) => {
      if (change.type !== "patch") throw new Error("Unexpected initialize");
      if (input.failOn?.(change.patch)) throw new Error("offline");
      sent.push(change.patch);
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
    loadPending: async () => saved,
    savePending: async (patches) => {
      saved = patches;
    },
    status: () => {},
  });
  return { sync, sent, saved: () => saved, remote: () => remote.state! };
}

test("Q1: a set-up and the remove queued behind it are sent as two changes, the set-up first and alone", async () => {
  const { sync, sent, remote } = queueHarness({});
  await sync.refresh();
  sync.record(SETUP);
  sync.record(REMOVE);
  await sync.refresh();
  expect(sent).toEqual([SETUP, REMOVE]);
  // The remove was a real removal of a folder the set-up had made: it left its forward.
  expect(remote().treeFolders).toEqual({});
  expect(remote().folderForward).toEqual({ shed: null });
});

test("Q2: an edit, a set-up and another edit are sent as three changes in order", async () => {
  const { sync, sent } = queueHarness({ stored: [RENAME, SETUP, REMOVE] });
  await sync.refresh();
  expect(sent).toEqual([RENAME, SETUP, REMOVE]);
});

test("Q3: edits with no set-up or arrangement among them are still sent as one merged change", async () => {
  const PIN: SidebarStatePatch = { treePinned: { attic: true } };
  const { sync, sent } = queueHarness({ stored: [RENAME, PIN] });
  await sync.refresh();
  expect(sent).toEqual([{ ...RENAME, ...PIN }]);
});

test("Q4: a set-up whose send fails stays first in the queue and nothing behind it is sent", async () => {
  const { sync, sent, saved } = queueHarness({
    stored: [RENAME, SETUP, REMOVE],
    failOn: (patch) => patch.createIfAbsent !== undefined,
  });
  await sync.refresh();
  expect(sent).toEqual([RENAME]);
  expect(saved()).toEqual([SETUP, REMOVE]);
});

test("Q5: after a reload, a saved queue of a set-up and a remove is sent the same way", async () => {
  const storage = memoryStorage();
  await createSidebarOutbox(storage, "host").save([SETUP, REMOVE]);
  const { sync, sent } = queueHarness({
    stored: await createSidebarOutbox(storage, "host").load(),
  });
  await sync.refresh();
  expect(sent).toEqual([SETUP, REMOVE]);
});

test("the next batch stops at a set-up and never merges across one", () => {
  const PIN: SidebarStatePatch = { treePinned: { attic: true } };
  expect(nextSidebarBatch([RENAME, PIN, SETUP, REMOVE])).toEqual({
    count: 2,
    patch: { ...RENAME, ...PIN },
  });
  expect(nextSidebarBatch([SETUP, REMOVE])).toEqual({ count: 1, patch: SETUP });
  expect(nextSidebarBatch([REMOVE])).toEqual({ count: 1, patch: REMOVE });
});

test("held folder edits do not keep ordinary edits behind them from being sent", async () => {
  const { sent } = await (async () => {
    const sentPatches: SidebarStatePatch[] = [];
    let remote: SidebarStateSnapshot = { revision: 1, state: emptySidebarState() };
    let saved: SidebarStatePatch[] = [SETUP, REMOVE, { collapsedProjects: { a: true } }];
    const sync = new SidebarSync({
      pendingKey: "held-in-place",
      read: async () => remote,
      change: async (change) => {
        if (change.type !== "patch") throw new Error("Unexpected initialize");
        sentPatches.push(change.patch);
        remote = { revision: remote.revision + 1, state: remote.state };
        return remote;
      },
      readLocal: () => emptySidebarState(),
      applyLocal: () => {},
      loadPending: async () => saved,
      savePending: async (patches) => {
        saved = patches;
      },
      status: () => {},
      // The sidebar host does not store folder edits.
      hold: (patch) => {
        const { base, threadFolders } = splitThreadFolderPatch(patch);
        return { send: base ?? {}, held: threadFolders };
      },
    });
    await sync.refresh();
    expect(saved).toEqual([SETUP, REMOVE]);
    return { sent: sentPatches };
  })();
  expect(sent).toEqual([{ collapsedProjects: { a: true } }]);
});

const REFUSED_SETUP: SidebarStatePatch = {
  editId: "setup-daemon",
  createIfAbsent: { daemon: { at: "2026-12-19T00:00:00.000Z", treeFolders: {} } },
};

/** A sidebar host at revision 3 that refuses the folder set-up and answers at the same revision. */
function refusingHarness(onChange?: (call: number) => void) {
  let local = emptySidebarState();
  let status: SidebarSyncStatus = "loading";
  let calls = 0;
  let remote: SidebarStateSnapshot = { revision: 3, state: emptySidebarState() };
  const sync = new SidebarSync({
    pendingKey: `refused-setup-${Math.random()}`,
    read: async () => remote,
    change: async (change) => {
      if (change.type !== "patch") throw new Error("Unexpected initialize");
      calls += 1;
      onChange?.(calls);
      // A session that may not run the set-up: the Host strips it and the revision stays.
      if (change.patch.createIfAbsent) return remote;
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
    savePending: async () => {},
    status: (value) => {
      status = value;
    },
  });
  return {
    sync,
    local: () => local,
    setLocal: (state: SidebarState) => {
      local = state;
    },
    status: () => status,
  };
}

test("M3: a set-up the Host refuses at the same revision is not left showing as saved", async () => {
  const harness = refusingHarness();
  await harness.sync.refresh();
  // The app applies the set-up at once, then queues it.
  harness.setLocal(applySidebarStatePatch(harness.local(), REFUSED_SETUP));
  expect(harness.local().treeSetup?.daemon).toEqual({ at: "2026-12-19T00:00:00.000Z" });
  harness.sync.record(REFUSED_SETUP);
  await harness.sync.refresh();
  // "Synced" means the app shows the Host's answer: no set-up mark.
  expect(harness.status()).toBe("synced");
  expect(harness.local().treeSetup?.daemon).toBeUndefined();
});

test("an edit made while a refused set-up was on its way is kept on top of the Host's answer", async () => {
  const later: SidebarStatePatch = { collapsedProjects: { a: true } };
  const seenBeforeSecondSend: SidebarState[] = [];
  const harness = refusingHarness((call) => {
    if (call === 1) {
      harness.setLocal(applySidebarStatePatch(harness.local(), later));
      harness.sync.record(later);
    }
    if (call === 2) seenBeforeSecondSend.push(harness.local());
  });
  await harness.sync.refresh();
  harness.setLocal(applySidebarStatePatch(harness.local(), REFUSED_SETUP));
  harness.sync.record(REFUSED_SETUP);
  await harness.sync.refresh();
  // Between the refused set-up's answer and the next send, the app showed the answer with the
  // waiting edit on top.
  expect(seenBeforeSecondSend).toHaveLength(1);
  const [shown] = seenBeforeSecondSend;
  expect(shown?.treeSetup?.daemon).toBeUndefined();
  expect(shown?.collapsedProjects).toEqual({ a: true });
  expect(harness.local().collapsedProjects).toEqual({ a: true });
  expect(harness.status()).toBe("synced");
});

test("an answer older than what the app has seen is never applied", async () => {
  let local = emptySidebarState();
  const current: SidebarStateSnapshot = {
    revision: 5,
    state: { ...emptySidebarState(), projectOrder: ["current"] },
  };
  const sync = new SidebarSync({
    pendingKey: "older-answer",
    read: async () => current,
    // A slow reply that a newer pushed state has already overtaken.
    change: async () => ({ revision: 4, state: { ...emptySidebarState(), projectOrder: ["old"] } }),
    readLocal: () => local,
    applyLocal: (state) => {
      local = state;
    },
    loadPending: async () => [],
    savePending: async () => {},
    status: () => {},
  });
  await sync.refresh();
  sync.record({ collapsedProjects: { a: true } });
  await sync.refresh();
  expect(local.projectOrder).toEqual(["current"]);
  // A pushed state at the revision already shown is still ignored.
  sync.applyRemoteSnapshot({ revision: 5, state: { ...emptySidebarState(), projectOrder: ["x"] } });
  expect(local.projectOrder).toEqual(["current"]);
});

/** A small seeded generator, so a failing list can be replayed from its seed. */
function seededRandom(seed: number): () => number {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(value ^ (value >>> 15), 1 | value);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const PROPERTY_FOLDERS = ["f0", "f1", "f2", "f3"];
const PROPERTY_NEW_FOLDERS = ["f4", "f5"];
const PROPERTY_THREADS = ["thread:host:t0", "thread:host:t1", "thread:host:t2"];
const PROPERTY_CONTAINERS = ["root", "folder:f0", "folder:f1"];

function propertyStart(): SidebarState {
  return {
    ...emptySidebarState(),
    projectOrder: ["p0", "p1"],
    treeFolders: {
      f0: treeFolder("f0"),
      f1: treeFolder("f1"),
      f2: { ...treeFolder("f2"), parentId: "f0" },
      f3: { ...treeFolder("f3"), parentId: "f0" },
    },
    treeOrder: {
      root: ["folder:f0", "folder:f1"],
      "folder:f0": ["folder:f2", "folder:f3", ...PROPERTY_THREADS],
    },
    treePinned: {},
    treeCollapsed: {},
    folderPlaces: {},
    // A folder removed earlier, so a restore has a forward to act on.
    folderForward: { f6: "f1" },
  };
}

function pick<T>(random: () => number, items: readonly T[]): T {
  const item = items[Math.floor(random() * items.length)];
  if (item === undefined) throw new Error("pick from an empty list");
  return item;
}

/** A seeded Fisher–Yates shuffle, so a failing seed replays the same on every engine. */
function shuffle<T>(random: () => number, items: readonly T[]): T[] {
  const shuffled = [...items];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    const value = shuffled[index];
    const swap = shuffled[other];
    if (value === undefined || swap === undefined) throw new Error("shuffle out of range");
    shuffled[index] = swap;
    shuffled[other] = value;
  }
  return shuffled;
}

function nullableFlag(random: () => number): boolean | null {
  if (random() < 0.3) return null;
  return random() < 0.5;
}

/** The edits that merge by key: names, pins, collapse, places and today's sidebar. */
function mergeablePatch(random: () => number): SidebarStatePatch {
  const folder = pick(random, PROPERTY_FOLDERS);
  const place = random() < 0.3 ? null : { serverId: "host", path: pick(random, ["/a", "/b"]) };
  const start = random() < 0.3 ? null : { path: pick(random, ["/s", "/t"]) };
  const projectOrder = random() < 0.5 ? ["p0", "p1"] : ["p1", "p0"];
  const kinds: (() => SidebarStatePatch)[] = [
    () => ({ treeFolderEdits: { [folder]: { name: pick(random, ["Shed", "Loft", "Barn"]) } } }),
    () => ({ treePinned: { [folder]: nullableFlag(random) } }),
    () => ({ treeCollapsed: { [folder]: random() < 0.3 ? null : true } }),
    () => ({ folderPlaces: { [folder]: place } }),
    () => ({ startingPlaces: { host: start } }),
    () => ({ collapsedProjects: { [pick(random, ["p0", "p1"])]: random() < 0.5 } }),
    () => ({ projectOrder }),
  ];
  return pick(random, kinds)();
}

/** An arrangement of one tree list, or thread entries whose saved position is dropped. */
function orderPatch(random: () => number): SidebarStatePatch {
  const entries = shuffle(random, [...PROPERTY_THREADS, "folder:f2", "folder:f3"]);
  const length = 1 + Math.floor(random() * 3);
  if (random() < 0.25) return { dropEntries: shuffle(random, PROPERTY_THREADS).slice(0, length) };
  return { treeOrder: { [pick(random, PROPERTY_CONTAINERS)]: entries.slice(0, length) } };
}

/** One structural edit of each kind the app sends, each with its own `editId`. */
function structuralPatch(random: () => number, editId: string): SidebarStatePatch {
  const folder = pick(random, PROPERTY_FOLDERS);
  const created = pick(random, PROPERTY_NEW_FOLDERS);
  const parentId = pick(random, [null, ...PROPERTY_FOLDERS]);
  // A folder named as its own parent is a malformed patch the protocol throws on; no sender builds it.
  const moveTo = pick(random, [null, ...PROPERTY_FOLDERS.filter((id) => id !== folder)]);
  const kinds: (() => SidebarStatePatch)[] = [
    () => ({
      editId,
      createIfAbsent: {
        [pick(random, ["host", "dev"])]: {
          at: AT,
          treeFolders: { [created]: treeFolder(created) },
        },
      },
    }),
    () => ({ editId, treeFolders: { [created]: { ...treeFolder(created), parentId } } }),
    () => ({ editId, treeFolders: { [folder]: null } }),
    () => ({
      editId,
      treeFolders: { [folder]: null },
      removeExpecting: { [folder]: { entries: shuffle(random, PROPERTY_THREADS).slice(0, 2) } },
    }),
    () => ({ editId, restoreFolders: ["f6"], treeFolders: { f6: treeFolder("f6") } }),
    () => ({ editId, treeFolderEdits: { [folder]: { parentId: moveTo } } }),
  ];
  return pick(random, kinds)();
}

/**
 * One waiting edit of a kind the folder list or today's sidebar sends. One in five is an exact
 * repeat of an earlier edit, as when a structural edit is sent again.
 */
function propertyPatch(
  random: () => number,
  earlier: readonly SidebarStatePatch[],
): SidebarStatePatch {
  const repeat = earlier.length > 0 && random() < 0.2;
  if (repeat) return pick(random, earlier);
  const roll = random();
  if (roll < 0.45) return mergeablePatch(random);
  if (roll < 0.7) return orderPatch(random);
  return structuralPatch(random, `edit-${earlier.length}`);
}

test("the changes the queue sends give the same sidebar as sending every edit by itself", () => {
  for (let seed = 1; seed <= 500; seed += 1) {
    const random = seededRandom(seed);
    const length = 1 + Math.floor(random() * 12);
    const waiting: SidebarStatePatch[] = [];
    while (waiting.length < length) waiting.push(propertyPatch(random, waiting));
    const singly = waiting.reduce(applySidebarStatePatch, propertyStart());
    let batched = propertyStart();
    let rest: readonly SidebarStatePatch[] = waiting;
    while (rest.length > 0) {
      const { count, patch } = nextSidebarBatch(rest);
      batched = applySidebarStatePatch(batched, patch);
      rest = rest.slice(count);
    }
    expect(batched, `seed ${seed}`).toEqual(singly);
  }
});

test("a set-up, a structural edit, an arrangement or dropped entries are each sent by itself", () => {
  const PIN: SidebarStatePatch = { treePinned: { attic: true } };
  const alone: SidebarStatePatch[] = [
    SETUP,
    REMOVE,
    { treeOrder: { "folder:f0": ["thread:host:t1"] } },
    { dropEntries: ["thread:host:t1"] },
  ];
  for (const patch of alone) {
    expect(nextSidebarBatch([patch, PIN]).count, JSON.stringify(patch)).toBe(1);
    expect(nextSidebarBatch([PIN, patch]).count, JSON.stringify(patch)).toBe(1);
  }
  // The Host's own record of applied edits stays in the cache and is never sent.
  expect(nextSidebarBatch([{ ...PIN, appliedEdits: ["remove-shed"] }]).patch).toEqual(PIN);
});

test("a patch the Host refuses whole leaves the queue, and the edits behind it are sent", async () => {
  // An app bug: a whole folder record with no editId, which the Host refuses whole.
  const BROKEN: SidebarStatePatch = { treeFolders: { attic: treeFolder("attic") } };
  const PIN: SidebarStatePatch = { treePinned: { shed: true } };
  const COLLAPSE: SidebarStatePatch = { collapsedProjects: { a: true } };
  const sent: SidebarStatePatch[] = [];
  let saved: SidebarStatePatch[] = [PIN, BROKEN, COLLAPSE];
  let remote: SidebarStateSnapshot = { revision: 1, state: emptySidebarState() };
  // The broken patch's optimistic copy is on screen; the app's own preview would refuse it too.
  let local: SidebarState = { ...emptySidebarState(), treeFolders: { attic: treeFolder("attic") } };
  const sync = new SidebarSync({
    pendingKey: `refused-whole-${Math.random()}`,
    read: async () => remote,
    change: async (change) => {
      if (change.type !== "patch") throw new Error("Unexpected initialize");
      if (change.patch.treeFolders && !change.patch.editId)
        throw Object.assign(new Error("needs an editId"), {
          code: SIDEBAR_STRUCTURAL_PATCH_REFUSED,
        });
      sent.push(change.patch);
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
    loadPending: async () => saved,
    savePending: async (patches) => {
      saved = patches;
    },
    status: () => {},
  });
  await sync.refresh();
  expect(sent).toEqual([PIN, COLLAPSE]);
  expect(saved).toEqual([]);
  // The refused folder is not left showing as saved.
  expect(local.treeFolders?.attic).toBeUndefined();
});
