import { describe, expect, it } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { createProjectIconTarget } from "./icon-target";
import { ProjectIconCache, type ProjectIconCacheStorage } from "./icon-cache";

class MemoryStorage implements ProjectIconCacheStorage {
  readonly values = new Map<string, string>();
  async getItem(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }
  async setItem(key: string, value: string): Promise<void> {
    this.values.set(key, value);
  }
}

const target = createProjectIconTarget({
  projectViewKey: "project-view",
  placement: {
    serverId: "host-a",
    projectId: "project-a",
    iconWorkingDir: "/project-a",
    iconRevision: "revision-a",
  },
});
if (!target) throw new Error("Expected project icon target");
const icon = { data: "aWNvbg==", mimeType: "image/png" };

function clientWith(iconResult: typeof icon | null) {
  return {
    getProjectIcon: async () => ({ requestId: "icon", icon: iconResult }),
  } as unknown as DaemonClient;
}

describe("ProjectIconCache", () => {
  it("finishes startup when optional cache storage never settles", async () => {
    const storage: ProjectIconCacheStorage = {
      getItem: () => new Promise(() => {}),
      setItem: async () => {
        throw new Error("Restore must not write storage");
      },
    };
    const cache = new ProjectIconCache(storage);
    await cache.restore();
    expect(cache.query(target, true, () => null, false)).not.toHaveProperty("initialData");
  }, 4000);

  it("ignores a late cache read without overwriting fresh icons or deleting storage", async () => {
    const original = JSON.stringify({
      version: 1,
      entries: [
        {
          serverId: target.serverId,
          projectId: target.projectId,
          revision: target.iconRevision,
          icon: null,
        },
      ],
    });
    let completeRead: (value: string) => void = () => {};
    const storage: ProjectIconCacheStorage = {
      getItem: () =>
        new Promise<string>((resolve) => {
          completeRead = resolve;
        }),
      setItem: async () => {},
    };
    const cache = new ProjectIconCache(storage);
    cache.setHosts([target.serverId]);
    await cache.restore();
    await cache.query(target, true, () => clientWith(icon), true).queryFn();
    completeRead(original);
    await Promise.resolve();
    expect(cache.query(target, true, () => null, false).initialData).toEqual(icon);
    await cache.flush();
  }, 4000);

  it("continues startup when storage rejects", async () => {
    const cache = new ProjectIconCache({
      getItem: async () => {
        throw new Error("Storage unavailable");
      },
      setItem: async () => {},
    });
    await expect(cache.restore()).resolves.toBeUndefined();
  });

  it("uses the shared target revision in its query key", () => {
    const cache = new ProjectIconCache(new MemoryStorage());

    expect(cache.query(target, true, () => null, false).queryKey).toEqual([
      "projectIcon",
      "host-a",
      "project-a",
      "revision-a",
    ]);
  });

  it("resolves, persists, and hydrates an icon before a host connects", async () => {
    const storage = new MemoryStorage();
    const writer = new ProjectIconCache(storage);
    writer.setHosts([target.serverId]);
    await writer.query(target, true, () => clientWith(icon), true).queryFn();
    await writer.flush();

    const reader = new ProjectIconCache(storage);
    reader.setHosts([target.serverId]);
    await reader.restore();

    expect(reader.query(target, true, () => null, false).initialData).toEqual(icon);
  });

  it("persists an explicit no-icon result", async () => {
    const storage = new MemoryStorage();
    const writer = new ProjectIconCache(storage);
    writer.setHosts([target.serverId]);
    await writer.query(target, true, () => clientWith(null), true).queryFn();
    await writer.flush();

    const reader = new ProjectIconCache(storage);
    reader.setHosts([target.serverId]);
    await reader.restore();
    expect(reader.query(target, true, () => null, false)).toHaveProperty("initialData", null);
  });

  it("misses only the project whose revision changed", async () => {
    const cache = new ProjectIconCache(new MemoryStorage());
    const other = { ...target, projectId: "project-b" };
    await cache.query(target, true, () => clientWith(icon), true).queryFn();
    await cache.query(other, true, () => clientWith(null), true).queryFn();

    expect(
      cache.query({ ...target, iconRevision: "revision-b" }, true, () => null, false),
    ).not.toHaveProperty("initialData");
    expect(cache.query(other, true, () => null, false)).toHaveProperty("initialData", null);
  });

  it("serializes flush behind pending restore and preserves both persisted entries and fresh in-memory writes", async () => {
    const otherTarget = createProjectIconTarget({
      projectViewKey: "project-view-b",
      placement: {
        serverId: "host-a",
        projectId: "project-b",
        iconWorkingDir: "/project-b",
        iconRevision: "revision-b",
      },
    });
    if (!otherTarget) throw new Error("Expected second project icon target");
    const staleIcon = { data: "c3RhbGU=", mimeType: "image/png" };
    const freshIcon = { data: "ZnJlc2g=", mimeType: "image/png" };
    const otherIcon = { data: "b3RoZXI=", mimeType: "image/png" };

    const persistedPayload = JSON.stringify({
      version: 1,
      entries: [
        {
          serverId: target.serverId,
          projectId: target.projectId,
          revision: target.iconRevision,
          icon: staleIcon,
        },
        {
          serverId: otherTarget.serverId,
          projectId: otherTarget.projectId,
          revision: otherTarget.iconRevision,
          icon: otherIcon,
        },
      ],
    });

    let resolveRead: (value: string | null) => void = () => {};
    let storedValue = persistedPayload;
    let writes = 0;
    const storage: ProjectIconCacheStorage = {
      getItem: () =>
        new Promise<string | null>((resolve) => {
          resolveRead = resolve;
        }),
      setItem: async (_key, value) => {
        writes += 1;
        storedValue = value;
      },
    };

    const cache = new ProjectIconCache(storage);
    cache.setHosts([target.serverId]);

    // 1. Kick off non-blocking restore (still pending in storage).
    const restorePromise = cache.restore();

    // 2. Perform an early lookup + flush before restore completes.
    await cache.query(target, true, () => clientWith(freshIcon), true).queryFn();
    const flushPromise = cache.flush();
    await Promise.resolve();
    // Flush must wait for restore before persisting so it cannot wipe out other persisted projects.
    expect(writes).toBe(0);

    // 3. Complete the pending restore read.
    resolveRead(persistedPayload);
    await Promise.all([restorePromise, flushPromise]);

    expect(writes).toBe(1);
    // Fresh in-memory write wins over older hydrated value, and other persisted projects survive.
    expect(cache.query(target, true, () => null, false).initialData).toEqual(freshIcon);
    expect(cache.query(otherTarget, true, () => null, false).initialData).toEqual(otherIcon);

    // Verify persisted JSON kept both entries with the fresh icon for project-a.
    const nextCache = new ProjectIconCache({
      getItem: async () => storedValue,
      setItem: async () => {},
    });
    nextCache.setHosts([target.serverId]);
    await nextCache.restore();
    expect(nextCache.query(target, true, () => null, false).initialData).toEqual(freshIcon);
    expect(nextCache.query(otherTarget, true, () => null, false).initialData).toEqual(otherIcon);
  });
});
