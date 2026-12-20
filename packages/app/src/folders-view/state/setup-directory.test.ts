import { expect, it } from "vitest";
import { applySidebarStatePatch, emptySidebarState } from "@getpaseo/protocol/sidebar-state";
import { SidebarFolderPatchError } from "@getpaseo/protocol/sidebar-folders";
import { planFolderSetup } from "@/folders-view/model/setup";
import { commitFolderSetup } from "./use-folder-setup";
import {
  isSetupAuthorityCurrent,
  refreshSetupDirectories,
  runSetupForDaemons,
} from "./setup-directory";

it("waits for the live directory and discards results from a previous connection", async () => {
  const initial = new Map([["host-a", "connection-1"]]);
  let current = initial;
  let finish: (() => void) | undefined;
  const pending = refreshSetupDirectories(
    initial,
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    () => current,
  );
  current = new Map([["host-a", "connection-2"]]);
  finish?.();
  await expect(pending).resolves.toBe(false);
});

it("waits for the new connection when the first refresh still belongs to the old one", async () => {
  const connections = new Map([["host-a", "connection-2"]]);
  let space = "Old";
  const oldRefresh = Promise.withResolvers<void>();
  const newRefresh = Promise.withResolvers<void>();
  const newRefreshStarted = Promise.withResolvers<void>();
  let calls = 0;
  async function refresh(): Promise<void> {
    calls += 1;
    if (calls === 1) return oldRefresh.promise;
    newRefreshStarted.resolve();
    await newRefresh.promise;
    space = "New";
  }

  const pending = refreshSetupDirectories(connections, refresh, () => connections);
  oldRefresh.resolve();
  const completedFirst = await Promise.race([
    newRefreshStarted.promise.then(() => "new refresh started"),
    pending.then(() => "setup released"),
  ]);

  expect(completedFirst).toBe("new refresh started");
  newRefresh.resolve();
  await expect(pending).resolves.toBe(true);
  expect(space).toBe("New");
});

it("continues to the next daemon when its predecessor fails local setup validation", () => {
  let state = emptySidebarState();
  const failures: string[] = [];
  const invalidServerId = "a".repeat(201);
  expect(() =>
    runSetupForDaemons({
      serverIds: [invalidServerId, "host-b"],
      setup(serverId) {
        const patch = planFolderSetup({
          serverId,
          at: "2026-12-19T00:00:00.000Z",
          editId: "set-up",
          tree: { treeSetup: state.treeSetup ?? {} },
          existing: {
            sidebarFolders: {},
            itemFolder: {},
            childOrder: {},
            projectOrder: [],
            workspaceOrderByProject: {},
          },
          projects: [{ key: serverId, name: "Redwood", directory: null }],
          spaces: [
            {
              id: "workspace",
              projectKey: serverId,
              name: "Kitchen",
              directory: null,
              pinned: false,
            },
          ],
        });
        if (patch) state = applySidebarStatePatch(state, patch);
        return true;
      },
      onError(serverId) {
        failures.push(serverId);
      },
    }),
  ).not.toThrow();

  expect(failures).toEqual([invalidServerId]);
  expect(Object.keys(state.treeSetup ?? {})).toEqual(["host-b"]);
});

it("reports each failed daemon set-up once, whether its write was refused or threw", () => {
  const reports: string[] = [];
  runSetupForDaemons({
    serverIds: ["host-refused", "host-thrown", "host-done"],
    setup(serverId) {
      if (serverId === "host-done") return true;
      if (serverId === "host-thrown") throw new Error("Storage is unavailable");
      return commitFolderSetup({}, () => {
        throw new SidebarFolderPatchError("folder", "own_parent");
      });
    },
    onError(serverId) {
      reports.push(serverId);
    },
  });

  expect(reports).toEqual(["host-refused", "host-thrown"]);
});

it("never commits an old setup pass to a replacement sidebar Host", () => {
  expect(isSetupAuthorityCurrent("host-a", { serverId: "host-b", hostSnapshotApplied: true })).toBe(
    false,
  );
  expect(isSetupAuthorityCurrent("host-b", { serverId: "host-b", hostSnapshotApplied: true })).toBe(
    true,
  );
});
