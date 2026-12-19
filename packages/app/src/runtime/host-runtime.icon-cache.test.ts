import { describe, expect, it, vi } from "vitest";
import { projectIconCache } from "@/projects/icon-cache";
import { HostRuntimeStore } from "./host-runtime";

describe("HostRuntimeStore non-blocking projectIconCache restore", () => {
  it("completes host registry boot and starts host sync without waiting for projectIconCache.restore()", async () => {
    let resolveRestore = () => {};
    const pendingRestore = new Promise<void>((resolve) => {
      resolveRestore = resolve;
    });
    const restoreSpy = vi
      .spyOn(projectIconCache, "restore")
      .mockImplementation(() => pendingRestore);
    const storedHosts = [
      {
        serverId: "srv-nonblocking",
        label: "Test Host",
        connections: [
          {
            id: "direct-1",
            type: "directTcp",
            endpoint: "127.0.0.1:6767",
            useTls: false,
          },
        ],
      },
    ];
    const storage = {
      getItem: async (key: string) =>
        key === "@paseo:daemon-registry" ? JSON.stringify(storedHosts) : null,
      setItem: async () => undefined,
      removeItem: async () => undefined,
    };

    const connectAttempts: string[] = [];
    const store = new HostRuntimeStore({
      storage,
      deps: {
        createClient: () => {
          throw new Error("createClient should not be called directly");
        },
        connectToDaemon: async ({ host }) => {
          connectAttempts.push(host.serverId);
          return new Promise(() => undefined);
        },
        getClientId: async () => "cid_icon_cache_test",
      },
    });

    try {
      // boot() must resolve and start host connection sync while projectIconCache.restore() is still pending.
      await store.boot();
      expect(restoreSpy).toHaveBeenCalledTimes(1);
      expect(store.isHostRegistryLoaded()).toBe(true);
      expect(store.getHosts().map((host) => host.serverId)).toEqual(["srv-nonblocking"]);
      await expect.poll(() => connectAttempts).toEqual(["srv-nonblocking"]);
    } finally {
      resolveRestore();
      await store.removeHost("srv-nonblocking").catch(() => undefined);
    }
  });
});
