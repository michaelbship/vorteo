import type { PreviewGallery } from "@getpaseo/protocol/previews";
import { describe, expect, it } from "vitest";
import {
  createPreviewFollowSession,
  followPreviewChangesSource,
  ratingRollback,
  type PreviewChangesSource,
  type PreviewQueryCache,
} from "./use-previews";

function createFakeSource(
  options: { supportsSubscription?: boolean; throwOnObserve?: Error } = {},
) {
  const owner = {};
  const listeners = new Set<(revision: number) => void>();
  const snapshotCallbacks = new Set<() => void>();
  const errorCallbacks = new Set<(error: unknown) => void>();
  let observeCalls = 0;
  let unsubscribeCalls = 0;
  let releaseCalls = 0;

  const source: PreviewChangesSource = {
    onPreviewChanged(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    observePreviewChanges() {
      observeCalls += 1;
      if (options.throwOnObserve) throw options.throwOnObserve;
      if (options.supportsSubscription === false) return null;
      const observers = new Set<{ snapshot: () => void; error?: (error: unknown) => void }>();
      return {
        subscribe(observer) {
          observers.add(observer);
          snapshotCallbacks.add(observer.snapshot);
          if (observer.error) errorCallbacks.add(observer.error);
          return () => {
            unsubscribeCalls += 1;
            observers.delete(observer);
            snapshotCallbacks.delete(observer.snapshot);
            if (observer.error) errorCallbacks.delete(observer.error);
          };
        },
        async release() {
          releaseCalls += 1;
          for (const observer of observers) {
            snapshotCallbacks.delete(observer.snapshot);
            if (observer.error) errorCallbacks.delete(observer.error);
          }
          observers.clear();
        },
      };
    },
  };

  return {
    owner,
    source,
    emitChange(revision: number) {
      for (const listener of listeners) listener(revision);
    },
    emitSnapshot() {
      for (const cb of snapshotCallbacks) cb();
    },
    emitError(error: unknown) {
      for (const cb of errorCallbacks) cb(error);
    },
    stats: () => ({
      observeCalls,
      unsubscribeCalls,
      releaseCalls,
      listenerCount: listeners.size,
      snapshotObserverCount: snapshotCallbacks.size,
    }),
  };
}

function createFakeCache(initial: Record<string, PreviewGallery> = {}) {
  const data = new Map<string, PreviewGallery>(Object.entries(initial));
  const invalidated: Array<readonly unknown[]> = [];
  const cache: PreviewQueryCache = {
    getQueryData<T>(queryKey: readonly unknown[]): T | undefined {
      return data.get(JSON.stringify(queryKey)) as T | undefined;
    },
    async invalidateQueries({ queryKey }) {
      invalidated.push(queryKey);
    },
  };
  return { cache, invalidated };
}

describe("followPreviewChangesSource", () => {
  it("invalidates only on newer revisions and on reconnect snapshot restore", () => {
    const key = ["previews", "srv_1", "agent_1"] as const;
    const fake = createFakeSource();
    const { cache, invalidated } = createFakeCache({
      [JSON.stringify(key)]: { revision: 3, versions: [], variantSets: [] },
    });

    const stop = followPreviewChangesSource(fake.owner, fake.source, cache, key);
    expect(fake.stats()).toEqual({
      observeCalls: 1,
      unsubscribeCalls: 0,
      releaseCalls: 0,
      listenerCount: 1,
      snapshotObserverCount: 1,
    });

    // Initial snapshot attaches without forcing a redundant refetch.
    fake.emitSnapshot();
    expect(invalidated).toEqual([]);

    // Older or equal revisions are ignored.
    fake.emitChange(2);
    fake.emitChange(3);
    expect(invalidated).toEqual([]);

    // Newer revision invalidates once.
    fake.emitChange(4);
    expect(invalidated).toEqual([key]);

    // Subsequent snapshot after reconnect invalidates to recover missed notices.
    fake.emitSnapshot();
    expect(invalidated).toEqual([key, key]);

    stop();
    expect(fake.stats()).toEqual({
      observeCalls: 1,
      unsubscribeCalls: 1,
      releaseCalls: 1,
      listenerCount: 0,
      snapshotObserverCount: 0,
    });
  });

  it("deduplicates concurrent callers sharing one client and keeps demand until the last leaves", () => {
    const threadKey = ["previews", "srv_1", "agent_1"] as const;
    const globalKey = ["previews", "globalLiveUrls", "srv_1"] as const;
    const fake = createFakeSource();
    const { cache, invalidated } = createFakeCache({
      [JSON.stringify(threadKey)]: { revision: 1, versions: [], variantSets: [] },
      [JSON.stringify(globalKey)]: { revision: 1, versions: [], variantSets: [] },
    });

    const stopCard = followPreviewChangesSource(fake.owner, fake.source, cache, threadKey);
    const stopLinks = followPreviewChangesSource(fake.owner, fake.source, cache, threadKey);
    const stopGlobal = followPreviewChangesSource(fake.owner, fake.source, cache, globalKey);

    expect(fake.stats()).toEqual({
      observeCalls: 1,
      unsubscribeCalls: 0,
      releaseCalls: 0,
      listenerCount: 1,
      snapshotObserverCount: 1,
    });

    fake.emitSnapshot();
    fake.emitChange(2);
    expect(invalidated).toEqual([threadKey, globalKey]);

    // Releasing one duplicate caller keeps demand active for the remaining callers.
    stopCard();
    expect(fake.stats().releaseCalls).toBe(0);

    fake.emitChange(3);
    expect(invalidated).toEqual([threadKey, globalKey, threadKey, globalKey]);

    // Releasing the second threadKey caller leaves globalKey active.
    stopLinks();
    expect(fake.stats().releaseCalls).toBe(0);

    fake.emitSnapshot();
    expect(invalidated).toEqual([threadKey, globalKey, threadKey, globalKey, globalKey]);

    // Releasing the final caller tears down the shared observation and listener.
    stopGlobal();
    expect(fake.stats()).toEqual({
      observeCalls: 1,
      unsubscribeCalls: 1,
      releaseCalls: 1,
      listenerCount: 0,
      snapshotObserverCount: 0,
    });
  });

  it("still listens for broadcast notices when observePreviewChanges returns null", () => {
    const key = ["previews", "srv_legacy", "agent_1"] as const;
    const fake = createFakeSource({ supportsSubscription: false });
    const { cache, invalidated } = createFakeCache();

    const stop = followPreviewChangesSource(fake.owner, fake.source, cache, key);
    fake.emitChange(1);
    expect(invalidated).toEqual([key]);
    stop();
    expect(fake.stats().listenerCount).toBe(0);
  });

  it("cleans up the listener if observePreviewChanges throws synchronously", () => {
    const key = ["previews", "srv_1", "agent_1"] as const;
    const fake = createFakeSource({ throwOnObserve: new Error("boom") });
    const { cache } = createFakeCache();

    expect(() => followPreviewChangesSource(fake.owner, fake.source, cache, key)).toThrow("boom");
    expect(fake.stats().listenerCount).toBe(0);
  });

  it("evicts a dead shared observation when observer.error fires", () => {
    const key = ["previews", "srv_1", "agent_1"] as const;
    const fake = createFakeSource();
    const { cache } = createFakeCache();

    const stopFirst = followPreviewChangesSource(fake.owner, fake.source, cache, key);
    fake.emitError(new Error("subscription failed"));
    expect(fake.stats().unsubscribeCalls).toBe(1);

    // A later follower on the same owner opens a fresh observation instead of pinning the dead one.
    const stopSecond = followPreviewChangesSource(fake.owner, fake.source, cache, key);
    expect(fake.stats().observeCalls).toBe(2);

    stopFirst();
    stopSecond();
    expect(fake.stats().listenerCount).toBe(0);
  });
});

describe("createPreviewFollowSession", () => {
  it("invalidates on reconnect after teardown and on client swap, without double-fetching initial mount or key switches", () => {
    const keyA = ["previews", "srv_1", "agent_a"] as const;
    const keyB = ["previews", "srv_1", "agent_b"] as const;
    const client1 = createFakeSource();
    const client2 = createFakeSource();
    const { cache, invalidated } = createFakeCache();
    const session = createPreviewFollowSession();

    // Initial mount does not force an extra invalidation (useFetchQuery handles mount load).
    const stopInitial = session.attach(client1.owner, client1.source, cache, keyA);
    client1.emitSnapshot();
    expect(invalidated).toEqual([]);

    // Disconnect tears down the subscription, then reconnect re-attaches on the same client.
    stopInitial();
    const stopReconnect = session.attach(client1.owner, client1.source, cache, keyA);
    client1.emitSnapshot();
    expect(invalidated).toEqual([keyA]);

    // Client failover swaps to a new client instance for the same key.
    stopReconnect();
    const stopFailover = session.attach(client2.owner, client2.source, cache, keyA);
    client2.emitSnapshot();
    expect(invalidated).toEqual([keyA, keyA]);

    // Switching to a new query key does not force a redundant invalidation.
    stopFailover();
    const stopKeyB = session.attach(client2.owner, client2.source, cache, keyB);
    client2.emitSnapshot();
    expect(invalidated).toEqual([keyA, keyA]);

    stopKeyB();
  });
});

describe("catching up after a late fetch", () => {
  it("refetches again when the fetch a notice joined still returned an older revision", async () => {
    const fake = createFakeSource();
    const key = ["previews", "host", "agent"];
    let data: { revision: number } = { revision: 1 };
    let invalidations = 0;
    const queryClient: PreviewQueryCache = {
      getQueryData: <T>() => data as T,
      invalidateQueries: async () => {
        invalidations += 1;
        // The first refetch joins a request that started before the change and returns revision 1.
        if (invalidations >= 2) data = { revision: 2 };
      },
    };
    const stop = followPreviewChangesSource(fake.owner, fake.source, queryClient, key);
    fake.emitChange(2);
    for (let tick = 0; tick < 5; tick += 1) await Promise.resolve();
    expect(invalidations).toBe(2);
    expect(data.revision).toBe(2);
    stop();
  });

  it("stops after a bounded number of attempts when the host keeps answering an older revision", async () => {
    const fake = createFakeSource();
    let invalidations = 0;
    const queryClient: PreviewQueryCache = {
      getQueryData: <T>() => ({ revision: 1 }) as T,
      invalidateQueries: async () => {
        invalidations += 1;
      },
    };
    const stop = followPreviewChangesSource(fake.owner, fake.source, queryClient, ["k"]);
    fake.emitChange(5);
    for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
    expect(invalidations).toBe(3);
    stop();
  });
});

describe("undoing a failed rating", () => {
  it("restores the earlier gallery only while no newer gallery has arrived", () => {
    const before = { revision: 1, versions: [] } as unknown as PreviewGallery;
    const optimistic = { revision: 1, versions: [] } as unknown as PreviewGallery;
    const newer = { revision: 2, versions: [] } as unknown as PreviewGallery;
    expect(ratingRollback(optimistic, before)).toBe(before);
    // A publish or removal arrived meanwhile: keep it and refetch instead of going back.
    expect(ratingRollback(newer, before)).toBeNull();
    expect(ratingRollback(newer, undefined)).toBeNull();
  });
});
