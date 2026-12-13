import { describe, expect, it, vi } from "vitest";
import { MutationObserver, onlineManager, QueryClient } from "@tanstack/react-query";
import {
  clearArchiveMutationFn,
  createArchiveFinishedSubagents,
  type ClearArchiveConnection,
  type ManagedSubagentSnapshot,
} from "./archive-finished";
import type { PaseoSubagentRow, ProviderSubagentRow } from "./select";

function paseo(id: string, status: PaseoSubagentRow["status"] = "idle"): PaseoSubagentRow {
  return {
    kind: "paseo",
    address: { serverId: "server-1", agentId: id },
    id,
    provider: "codex",
    title: id,
    description: null,
    subtitle: null,
    status,
    turn:
      status === "running"
        ? { phase: "open", turnId: null, startedAt: null, cancellationRequestId: null }
        : { phase: "idle", cancellationRequestId: null },
    requiresAttention: false,
    createdAt: new Date(),
  };
}

function provider(
  id: string,
  status: ProviderSubagentRow["status"] = "completed",
): ProviderSubagentRow {
  return {
    kind: "provider",
    id,
    parentAgentId: "parent",
    provider: "codex",
    title: id,
    description: null,
    subtitle: null,
    status,
    requiresAttention: false,
    createdAt: new Date(),
  };
}

function managed(
  id: string,
  status: ManagedSubagentSnapshot["status"] = "idle",
  overrides: Partial<ManagedSubagentSnapshot> = {},
): ManagedSubagentSnapshot {
  return {
    id,
    status,
    turn: paseo(id, status).turn,
    parentAgentId: "parent",
    archivedAt: null,
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe("createArchiveFinishedSubagents", () => {
  it("does not substitute another environment's newly finished child after confirmation", async () => {
    const a = paseo("a"),
      b = paseo("b");
    const archive = createArchiveFinishedSubagents([a, b], {
      parentAgentId: "parent",
      getManagedSubagent: (address) => managed(address.agentId),
      archiveManagedSubagent: async () => {},
      dismissProviderSubagents: () => {},
    });
    const confirmed = [a.address, b.address];
    archive.setRows([a, { ...b, address: { ...b.address, serverId: "another-host" } }]);
    expect((await archive.archiveFinished(confirmed)).archivedPaseoIds).toEqual(["a"]);
  });
  it("dismisses provider rows before sequential managed archives and reports combined progress", async () => {
    const first = deferred<void>();
    const second = deferred<void>();
    const current = new Map([
      ["first", managed("first")],
      ["second", managed("second")],
      ["resumed", managed("resumed", "running")],
    ]);
    const events: string[] = [];
    const archive = createArchiveFinishedSubagents(
      [provider("native"), paseo("first"), paseo("second"), paseo("resumed")],
      {
        parentAgentId: "parent",
        getManagedSubagent: ({ agentId: id }) => current.get(id),
        archiveManagedSubagent: ({ agentId: id }) => {
          events.push(`archive:${id}`);
          return id === "first" ? first.promise : second.promise;
        },
        dismissProviderSubagents: (ids) => events.push(`dismiss:${ids.join(",")}`),
      },
    );
    const progress: string[] = [];
    archive.subscribe(() => {
      const status = archive.getState().status;
      if (status.kind === "archiving") {
        progress.push(`${status.completedCount}/${status.totalCount}`);
      }
    });

    const operation = archive.archiveFinished();
    expect(archive.getState()).toEqual({
      eligibleCount: 4,
      status: { kind: "archiving", completedCount: 1, totalCount: 4 },
    });
    expect(events).toEqual(["dismiss:native", "archive:first"]);

    first.resolve();
    await Promise.resolve();
    expect(archive.getState()).toEqual({
      eligibleCount: 4,
      status: { kind: "archiving", completedCount: 2, totalCount: 4 },
    });
    expect(events).toEqual(["dismiss:native", "archive:first", "archive:second"]);

    second.resolve();
    await expect(operation).resolves.toEqual({
      archivedPaseoIds: ["first", "second"],
      dismissedProviderIds: ["native"],
      skippedPaseoIds: ["resumed"],
      failures: [],
    });
    expect(progress).toEqual(["0/4", "1/4", "2/4", "3/4", "4/4"]);
    expect(archive.getState()).toEqual({ eligibleCount: 4, status: { kind: "idle" } });
  });

  it("keeps failed workers visible and rechecks workers that looked idle", async () => {
    // "flipped" looked idle when the track rendered but had failed by the time Clear ran.
    const current = new Map([
      ["done", managed("done")],
      ["broken", managed("broken", "error")],
      ["flipped", managed("flipped", "error")],
    ]);
    const events: string[] = [];
    const archive = createArchiveFinishedSubagents(
      [provider("native", "failed"), paseo("done"), paseo("broken", "error"), paseo("flipped")],
      {
        parentAgentId: "parent",
        getManagedSubagent: ({ agentId: id }) => current.get(id),
        archiveManagedSubagent: async ({ agentId: id }) => {
          events.push(`archive:${id}`);
        },
        dismissProviderSubagents: (ids) => events.push(`dismiss:${ids.join(",")}`),
      },
    );

    // A failed provider row stays for inspection too, like a failed managed worker.
    expect(archive.getState().eligibleCount).toBe(2);
    await expect(archive.archiveFinished()).resolves.toEqual({
      archivedPaseoIds: ["done"],
      dismissedProviderIds: [],
      skippedPaseoIds: ["flipped"],
      failures: [],
    });
    expect(events).toEqual(["archive:done"]);
  });

  it("counts and archives a worker whose idle session was released", async () => {
    const released = paseo("released", "closed");
    const failed = { ...paseo("failed", "closed"), lastError: "Turn failed" };
    const current = new Map([
      ["released", managed("released", "closed")],
      ["failed", managed("failed", "closed", { lastError: "Turn failed" })],
    ]);
    const archive = createArchiveFinishedSubagents([released, failed], {
      parentAgentId: "parent",
      getManagedSubagent: ({ agentId: id }) => current.get(id),
      archiveManagedSubagent: async () => {},
      dismissProviderSubagents: () => {},
    });

    expect(archive.getState().eligibleCount).toBe(1);
    expect((await archive.archiveFinished()).archivedPaseoIds).toEqual(["released"]);
  });

  // A released builder whose internal reviewer is running: the app cannot see the reviewer, so
  // only the updated daemon's guarded archive may take the builder.
  function fakeHost() {
    const sent: string[] = [];
    const host = {
      sent,
      handshake: null as { features: { finishedWorkerArchive: boolean } } | null,
      connection: (): ClearArchiveConnection => ({
        serverInfo: () => host.handshake,
        archivePlain: async ({ agentId }) => {
          sent.push(`plain:${agentId}`);
          return { archivedAt: "2026-12-12T00:00:00.000Z" };
        },
        archiveGuarded: async ({ agentId }) => {
          sent.push(`guarded:${agentId}`);
          return { archivedAt: "2026-12-12T00:00:00.000Z" };
        },
      }),
    };
    return host;
  }

  it("sends nothing while reconnecting, then the archive the request was selected under", async () => {
    const host = fakeHost();
    const send = clearArchiveMutationFn(host.connection);
    const builder = { serverId: "server-1", agentId: "builder", guarded: true };

    // Reconnecting: the capability is unknown, so nothing is sent.
    await expect(send(builder)).resolves.toBeNull();
    expect(host.sent).toEqual([]);
    host.handshake = { features: { finishedWorkerArchive: true } };
    await send(builder);
    expect(host.sent).toEqual(["guarded:builder"]);
  });

  // Clear is pressed, the browser goes offline before the request runs, and the same host comes
  // back on another daemon version. The request sends only the archive it was selected under.
  it.each([
    { change: "selected guarded, run after rollback", guarded: true, after: false },
    { change: "selected plain, run after update", guarded: false, after: true },
  ])("a request paused offline sends nothing when $change", async ({ guarded, after }) => {
    const host = fakeHost();
    host.handshake = { features: { finishedWorkerArchive: guarded } };
    const queryClient = new QueryClient();
    // Mounted, as the app's client is, so it resumes paused requests when the browser is back.
    queryClient.mount();
    const clear = new MutationObserver(queryClient, {
      mutationFn: clearArchiveMutationFn(host.connection),
    });
    onlineManager.setOnline(false);
    try {
      const done = clear.mutate({ serverId: "server-1", agentId: "builder", guarded });
      await vi.waitFor(() => expect(clear.getCurrentResult().isPaused).toBe(true));
      host.handshake = { features: { finishedWorkerArchive: after } };
      onlineManager.setOnline(true);
      await expect(done).resolves.toBeNull();
    } finally {
      onlineManager.setOnline(true);
      queryClient.unmount();
    }
    // A rolled-back daemon's plain archive would take a running reviewer below the builder.
    expect(host.sent).toEqual([]);
  });

  it("neither counts nor offers an idle worker whose turn is still open", async () => {
    const open = {
      ...paseo("open"),
      turn: { phase: "open" as const, turnId: null, startedAt: null, cancellationRequestId: null },
    };
    const events: string[] = [];
    const archive = createArchiveFinishedSubagents([open, paseo("done")], {
      parentAgentId: "parent",
      getManagedSubagent: ({ agentId: id }) =>
        id === "open" ? managed("open", "idle", { turn: open.turn }) : managed(id),
      archiveManagedSubagent: async ({ agentId: id }) => {
        events.push(`archive:${id}`);
      },
      dismissProviderSubagents: () => {},
    });

    expect(archive.getState().eligibleCount).toBe(1);
    await expect(archive.archiveFinished()).resolves.toMatchObject({
      archivedPaseoIds: ["done"],
      skippedPaseoIds: [],
    });
    expect(events).toEqual(["archive:done"]);
  });

  it("retains failure through optimistic rollback, retries current rows, and resets for a later eligible-set change", async () => {
    const first = deferred<void>();
    const second = deferred<void>();
    const retry = deferred<void>();
    const current = new Map([
      ["first", managed("first")],
      ["second", managed("second")],
    ]);
    const responses = [first.promise, second.promise, retry.promise];
    const calls: string[] = [];
    const archive = createArchiveFinishedSubagents([paseo("first"), paseo("second")], {
      parentAgentId: "parent",
      getManagedSubagent: ({ agentId: id }) => current.get(id),
      archiveManagedSubagent: ({ agentId: id }) => {
        calls.push(id);
        const response = responses.shift();
        if (!response) throw new Error("Unexpected archive");
        return response;
      },
      dismissProviderSubagents: () => undefined,
    });

    const firstAttempt = archive.archiveFinished();
    archive.setRows([paseo("second")]);
    const firstError = new Error("first failed");
    first.reject(firstError);
    await Promise.resolve();
    second.resolve();
    archive.setRows([]);
    await expect(firstAttempt).resolves.toEqual({
      archivedPaseoIds: ["second"],
      dismissedProviderIds: [],
      skippedPaseoIds: [],
      failures: [{ id: "first", error: firstError }],
    });

    expect(archive.getState()).toEqual({
      eligibleCount: 0,
      status: { kind: "failed", failedCount: 1, totalCount: 1 },
    });
    archive.setRows([paseo("first")]);

    expect(archive.getState()).toEqual({
      eligibleCount: 1,
      status: { kind: "failed", failedCount: 1, totalCount: 1 },
    });
    expect(calls).toEqual(["first", "second"]);

    const retryAttempt = archive.archiveFinished();
    expect(archive.getState()).toEqual({
      eligibleCount: 1,
      status: { kind: "archiving", completedCount: 0, totalCount: 1 },
    });
    expect(calls).toEqual(["first", "second", "first"]);
    const retryError = new Error("retry failed");
    retry.reject(retryError);
    await expect(retryAttempt).resolves.toEqual({
      archivedPaseoIds: [],
      dismissedProviderIds: [],
      skippedPaseoIds: [],
      failures: [{ id: "first", error: retryError }],
    });

    expect(archive.getState()).toEqual({
      eligibleCount: 1,
      status: { kind: "failed", failedCount: 1, totalCount: 1 },
    });
    archive.setRows([paseo("first"), paseo("later")]);
    expect(archive.getState()).toEqual({ eligibleCount: 2, status: { kind: "idle" } });
  });

  it("keeps retained failure for row reorder, then resets on membership change", async () => {
    const firstError = new Error("first failed");
    const secondError = new Error("second failed");
    const current = new Map([
      ["first", managed("first")],
      ["second", managed("second")],
    ]);
    const archive = createArchiveFinishedSubagents([paseo("first"), paseo("second")], {
      parentAgentId: "parent",
      getManagedSubagent: ({ agentId: id }) => current.get(id),
      archiveManagedSubagent: async ({ agentId: id }) => {
        throw id === "first" ? firstError : secondError;
      },
      dismissProviderSubagents: () => undefined,
    });

    const operation = archive.archiveFinished();
    archive.setRows([]);
    await operation;
    archive.setRows([paseo("first"), paseo("second")]);

    archive.setRows([paseo("second"), paseo("first")]);
    expect(archive.getState()).toEqual({
      eligibleCount: 2,
      status: { kind: "failed", failedCount: 2, totalCount: 2 },
    });

    archive.setRows([paseo("second")]);
    expect(archive.getState()).toEqual({ eligibleCount: 1, status: { kind: "idle" } });
  });

  it("clears retry state when the authoritative failed child is running", async () => {
    const current = new Map([["failed", managed("failed")]]);
    const archive = createArchiveFinishedSubagents([paseo("failed")], {
      parentAgentId: "parent",
      getManagedSubagent: ({ agentId: id }) => current.get(id),
      archiveManagedSubagent: async () => {
        current.set("failed", managed("failed", "running"));
        throw new Error("archive failed");
      },
      dismissProviderSubagents: () => undefined,
    });

    const operation = archive.archiveFinished();
    archive.setRows([]);
    await operation;
    archive.setRows([paseo("failed", "running")]);

    expect(archive.getState()).toEqual({ eligibleCount: 0, status: { kind: "idle" } });
    await expect(archive.archiveFinished()).resolves.toEqual({
      archivedPaseoIds: [],
      dismissedProviderIds: [],
      skippedPaseoIds: [],
      failures: [],
    });
  });

  it("clears retry state when the authoritative failed child is initializing", async () => {
    const current = new Map([["failed", managed("failed")]]);
    const archive = createArchiveFinishedSubagents([paseo("failed")], {
      parentAgentId: "parent",
      getManagedSubagent: ({ agentId: id }) => current.get(id),
      archiveManagedSubagent: async () => {
        current.set("failed", managed("failed", "initializing"));
        throw new Error("archive failed");
      },
      dismissProviderSubagents: () => undefined,
    });

    const operation = archive.archiveFinished();
    archive.setRows([]);
    await operation;
    archive.setRows([paseo("failed", "initializing")]);

    expect(archive.getState()).toEqual({ eligibleCount: 0, status: { kind: "idle" } });
    await expect(archive.archiveFinished()).resolves.toEqual({
      archivedPaseoIds: [],
      dismissedProviderIds: [],
      skippedPaseoIds: [],
      failures: [],
    });
  });

  it.each([
    ["is missing", (current: Map<string, ManagedSubagentSnapshot>) => current.delete("failed")],
    [
      "is archived",
      (current: Map<string, ManagedSubagentSnapshot>) =>
        current.set("failed", managed("failed", "idle", { archivedAt: new Date() })),
    ],
    [
      "belongs to a different parent",
      (current: Map<string, ManagedSubagentSnapshot>) =>
        current.set("failed", managed("failed", "idle", { parentAgentId: "other-parent" })),
    ],
  ])(
    "clears retry state when the authoritative failed child %s",
    async (_label, updateSnapshot) => {
      const error = new Error("archive failed");
      const current = new Map([["failed", managed("failed")]]);
      const archive = createArchiveFinishedSubagents([paseo("failed")], {
        parentAgentId: "parent",
        getManagedSubagent: ({ agentId: id }) => current.get(id),
        archiveManagedSubagent: async () => {
          updateSnapshot(current);
          throw error;
        },
        dismissProviderSubagents: () => undefined,
      });

      await expect(archive.archiveFinished()).resolves.toEqual({
        archivedPaseoIds: [],
        dismissedProviderIds: [],
        skippedPaseoIds: [],
        failures: [{ id: "failed", error }],
      });
      expect(archive.getState()).toEqual({ eligibleCount: 1, status: { kind: "idle" } });
    },
  );

  it("retains only eligible rolled-back failures and retries only those children", async () => {
    const firstError = new Error("first failed");
    const secondError = new Error("second failed");
    const current = new Map([
      ["first", managed("first")],
      ["second", managed("second")],
    ]);
    const calls: string[] = [];
    const archive = createArchiveFinishedSubagents([paseo("first"), paseo("second")], {
      parentAgentId: "parent",
      getManagedSubagent: ({ agentId: id }) => current.get(id),
      archiveManagedSubagent: async ({ agentId: id }) => {
        calls.push(id);
        if (calls.length === 1) throw firstError;
        if (calls.length === 2) {
          current.set("second", managed("second", "running"));
          throw secondError;
        }
      },
      dismissProviderSubagents: () => undefined,
    });

    const operation = archive.archiveFinished();
    archive.setRows([]);
    await expect(operation).resolves.toEqual({
      archivedPaseoIds: [],
      dismissedProviderIds: [],
      skippedPaseoIds: [],
      failures: [
        { id: "first", error: firstError },
        { id: "second", error: secondError },
      ],
    });
    archive.setRows([paseo("first"), paseo("second", "running")]);

    expect(archive.getState()).toEqual({
      eligibleCount: 1,
      status: { kind: "failed", failedCount: 1, totalCount: 1 },
    });
    await expect(archive.archiveFinished()).resolves.toEqual({
      archivedPaseoIds: ["first"],
      dismissedProviderIds: [],
      skippedPaseoIds: [],
      failures: [],
    });
    expect(calls).toEqual(["first", "second", "first"]);
  });

  it("rechecks each managed child and skips resumed, missing, archived, reparented, running, and initializing rows", async () => {
    const rows = [
      paseo("first"),
      paseo("resumed"),
      paseo("missing"),
      paseo("archived"),
      paseo("reparented"),
      paseo("running"),
      paseo("initializing"),
    ];
    const current = new Map<string, ManagedSubagentSnapshot>([
      ["first", managed("first")],
      ["resumed", managed("resumed")],
      ["archived", managed("archived", "idle", { archivedAt: new Date() })],
      ["reparented", managed("reparented", "idle", { parentAgentId: "other-parent" })],
      ["running", managed("running", "idle", { turn: paseo("running", "running").turn })],
      ["initializing", managed("initializing", "initializing")],
    ]);
    const archived: string[] = [];
    const archive = createArchiveFinishedSubagents(rows, {
      parentAgentId: "parent",
      getManagedSubagent: ({ agentId: id }) => current.get(id),
      archiveManagedSubagent: async ({ agentId: id }) => {
        archived.push(id);
        current.set("resumed", managed("resumed", "running"));
      },
      dismissProviderSubagents: () => undefined,
    });

    await expect(archive.archiveFinished()).resolves.toEqual({
      archivedPaseoIds: ["first"],
      dismissedProviderIds: [],
      skippedPaseoIds: ["resumed", "missing", "archived", "reparented", "running", "initializing"],
      failures: [],
    });

    expect(archived).toEqual(["first"]);
    expect(archive.getState()).toEqual({ eligibleCount: 7, status: { kind: "idle" } });
  });

  it("dismisses finished provider rows locally without removing their descriptors", async () => {
    const finished = provider("finished");
    const running = provider("running", "running");
    const descriptors = new Map([
      ["finished", finished],
      ["running", running],
    ]);
    const dismissed: string[][] = [];
    const archive = createArchiveFinishedSubagents([...descriptors.values()], {
      parentAgentId: "parent",
      getManagedSubagent: () => undefined,
      archiveManagedSubagent: async () => undefined,
      dismissProviderSubagents: (ids) => dismissed.push(ids),
    });

    await expect(archive.archiveFinished()).resolves.toEqual({
      archivedPaseoIds: [],
      dismissedProviderIds: ["finished"],
      skippedPaseoIds: [],
      failures: [],
    });

    expect(dismissed).toEqual([["finished"]]);
    expect(descriptors.get("finished")).toBe(finished);
    expect(descriptors.get("running")).toBe(running);
  });
});
