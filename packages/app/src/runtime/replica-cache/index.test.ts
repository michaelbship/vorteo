import { describe, expect, it } from "vitest";
import type { WorkspaceDescriptorPayload } from "@getpaseo/protocol/messages";
import {
  normalizeProjectDescriptor,
  normalizeWorkspaceDescriptor,
  type Agent,
} from "@/stores/session-store";
import type { StreamItem } from "@/types/stream";
import { normalizeAgentSnapshot } from "@/utils/agent-snapshots";
import { ReplicaCache } from ".";
import type { DirectoryCheckpoint } from "@/runtime/replica-cache";
import type { ReplicaHostRows, ReplicaRow, ReplicaRowChanges, ReplicaRowStore } from "./row-store";

const SERVER_ID = "cached-host";

function deferred(): { promise: Promise<void>; resolve(): void } {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

class MemoryStorage implements ReplicaRowStore {
  readonly rows = new Map<string, ReplicaRow>();
  readonly changes: ReplicaRowChanges[] = [];
  readonly reads: Array<{
    serverId: string;
    kinds: readonly ReplicaRow["kind"][];
    ids?: readonly string[];
  }> = [];
  writes = 0;
  cleanups = 0;
  nextWriteFailure: Error | null = null;
  persistentWriteFailure: Error | null = null;
  readGate: Promise<void> | null = null;
  onRead: (() => void) | null = null;
  applyGate: Promise<void> | null = null;
  onApply: (() => void) | null = null;
  readAllGate: Promise<void> | null = null;
  onReadAll: (() => void) | null = null;
  /** Throws once a read goes past this count, so a non-terminating read loop fails the test. */
  readLimit: number | null = null;

  private key(row: Pick<ReplicaRow, "serverId" | "kind" | "id">): string {
    return `${row.serverId}:${row.kind}:${row.id}`;
  }

  async open(): Promise<void> {}

  async read(
    serverId: string,
    kinds: readonly ReplicaRow["kind"][],
    ids?: readonly string[],
  ): Promise<ReplicaRow[]> {
    this.reads.push({ serverId, kinds, ...(ids ? { ids } : {}) });
    if (this.readLimit !== null && this.reads.length > this.readLimit) {
      throw new Error(
        `replica cache read ${this.reads.length} passed the limit of ${this.readLimit}`,
      );
    }
    this.onRead?.();
    await this.readGate;
    const acceptedKinds = new Set(kinds);
    const acceptedIds = ids ? new Set(ids) : null;
    return [...this.rows.values()].filter(
      (row) =>
        row.serverId === serverId &&
        acceptedKinds.has(row.kind) &&
        (!acceptedIds || acceptedIds.has(row.id)),
    );
  }

  async readAll(): Promise<ReplicaHostRows[]> {
    this.onReadAll?.();
    await this.readAllGate;
    const hosts = new Map<string, ReplicaRow[]>();
    for (const row of this.rows.values()) {
      const rows = hosts.get(row.serverId) ?? [];
      rows.push(row);
      hosts.set(row.serverId, rows);
    }
    return [...hosts].map(([serverId, rows]) => ({ serverId, rows }));
  }

  async apply(changes: ReplicaRowChanges): Promise<void> {
    this.onApply?.();
    await this.applyGate;
    this.writes += 1;
    if (this.persistentWriteFailure) throw this.persistentWriteFailure;
    if (this.nextWriteFailure) {
      const error = this.nextWriteFailure;
      this.nextWriteFailure = null;
      throw error;
    }
    this.changes.push(changes);
    for (const key of changes.deletes) this.rows.delete(this.key(key));
    for (const row of changes.upserts) this.rows.set(this.key(row), row);
  }

  async deleteHost(serverId: string): Promise<void> {
    for (const [key, row] of this.rows) if (row.serverId === serverId) this.rows.delete(key);
  }

  async renameHost(oldServerId: string, newServerId: string): Promise<void> {
    for (const [key, row] of this.rows) {
      if (row.serverId !== oldServerId) continue;
      this.rows.delete(key);
      const renamed = { ...row, serverId: newServerId };
      this.rows.set(this.key(renamed), renamed);
    }
  }

  async clear(): Promise<void> {
    this.rows.clear();
  }
}

const noLegacyCleanup = { clearLegacyCache: async () => undefined };

function createCache(storage: MemoryStorage, maxBytes?: number): ReplicaCache {
  const cache = new ReplicaCache(storage, {
    ...noLegacyCleanup,
    ...(maxBytes ? { maxBytes } : {}),
  });
  cache.setHosts([SERVER_ID]);
  return cache;
}

function storedBytes(storage: MemoryStorage): number {
  return [...storage.rows.values()].reduce(
    (total, row) => total + Buffer.byteLength(row.payload),
    0,
  );
}

/** Whether any string reachable from the cache, other than through its row store, contains text. */
function cacheRetainsText(cache: ReplicaCache, text: string): boolean {
  const seen = new Set<unknown>();
  const pending: unknown[] = Object.entries(cache)
    .filter(([key]) => key !== "rowStore")
    .map(([, value]) => value);
  while (pending.length > 0) {
    const value = pending.pop();
    if (typeof value === "string") {
      if (value.includes(text)) return true;
      continue;
    }
    if (typeof value !== "object" || value === null || seen.has(value)) continue;
    seen.add(value);
    if (value instanceof Map) pending.push(...value.keys(), ...value.values());
    else if (value instanceof Set) pending.push(...value.values());
    else pending.push(...Object.values(value));
  }
  return false;
}

function requireTimelineRow(storage: MemoryStorage): ReplicaRow {
  const row = [...storage.rows.values()].find((candidate) => candidate.kind === "timeline");
  if (!row) throw new Error("timeline row was not written");
  return row;
}

function agent(id = "agent-1"): Agent {
  return {
    ...normalizeAgentSnapshot(
      {
        id,
        provider: "codex",
        cwd: "/repo/paseo",
        workspaceId: "workspace-1",
        model: null,
        createdAt: "2026-07-18T08:00:00.000Z",
        updatedAt: "2026-07-18T08:01:00.000Z",
        lastUserMessageAt: "2026-07-18T08:01:00.000Z",
        status: "idle",
        capabilities: {
          supportsStreaming: true,
          supportsSessionPersistence: true,
          supportsDynamicModes: true,
          supportsMcpServers: true,
          supportsReasoningStream: true,
          supportsToolInvocations: true,
        },
        currentModeId: null,
        availableModes: [],
        pendingPermissions: [],
        persistence: null,
        title: "Cached agent",
        labels: {},
      },
      SERVER_ID,
    ),
    projectPlacement: null,
  };
}

function workspacePayload(): WorkspaceDescriptorPayload {
  return {
    id: "workspace-1",
    projectId: "project-1",
    projectDisplayName: "Paseo",
    projectRootPath: "/repo/paseo",
    workspaceDirectory: "/repo/paseo",
    projectKind: "git",
    workspaceKind: "local_checkout",
    name: "main",
    status: "running",
    statusEnteredAt: "2026-07-18T08:00:00.000Z",
    activityAt: null,
    archivingAt: null,
    diffStat: null,
    scripts: [],
  };
}

function timelineItem(text = "Cached"): StreamItem {
  return {
    kind: "assistant_message",
    id: "message-1",
    text,
    timestamp: new Date("2026-07-18T08:02:00.000Z"),
    timelineCursor: { epoch: "epoch-1", seq: 12 },
    // A reloaded reply keeps the model its provider reported.
    model: "claude-opus-4-7",
  };
}

function directory(
  checkpoint: DirectoryCheckpoint = { agents: { generation: "g", afterSeq: 12 } },
) {
  const cachedAgent = agent();
  const workspace = normalizeWorkspaceDescriptor(workspacePayload());
  const project = normalizeProjectDescriptor({
    projectId: "project-1",
    projectDisplayName: "Paseo",
    projectRootPath: "/repo/paseo",
    projectKind: "git",
  });
  return {
    agents: new Map([[cachedAgent.id, cachedAgent]]),
    workspaces: new Map([[workspace.id, workspace]]),
    projects: new Map([[project.projectId, project]]),
    checkpoint,
  };
}

function timeline(text = "Cached") {
  return {
    agentId: "agent-1",
    items: [timelineItem(text)],
    range: { epoch: "epoch-1", startSeq: 1, endSeq: 12 },
    hasOlder: true,
  };
}

/** The timeline with its items last active at the given time, which ranks it for eviction. */
function timelineAt<T extends { items: StreamItem[] }>(time: string, value: T): T {
  return { ...value, items: value.items.map((item) => ({ ...item, timestamp: new Date(time) })) };
}

function commitDirectory(
  cache: ReplicaCache,
  serverId: string,
  value: ReturnType<typeof directory>,
): void {
  cache.commitDirectoryMutations(
    serverId,
    [
      ...Array.from(value.agents.values(), (cachedAgent) => ({
        kind: "agent" as const,
        type: "upsert" as const,
        id: cachedAgent.id,
        value: cachedAgent,
      })),
      ...Array.from(value.workspaces.values(), (workspace) => ({
        kind: "workspace" as const,
        type: "upsert" as const,
        id: workspace.id,
        value: workspace,
      })),
      ...Array.from(value.projects.values(), (project) => ({
        kind: "project" as const,
        type: "upsert" as const,
        id: project.projectId,
        value: project,
      })),
    ],
    value.checkpoint,
  );
}

function deleteDirectory(cache: ReplicaCache, serverId: string): void {
  cache.commitDirectoryMutations(serverId, [
    { kind: "agent", type: "delete", id: "agent-1" },
    { kind: "workspace", type: "delete", id: "workspace-1" },
    { kind: "project", type: "delete", id: "project-1" },
  ]);
}

async function cacheWithoutBackgroundVisibility() {
  const storage = new MemoryStorage();
  const writer = createCache(storage);
  const checkpoint = {
    agents: { generation: "g", afterSeq: 12 },
    projects: { generation: "g", afterSeq: 4 },
    workspaces: { generation: "g", afterSeq: 8 },
  };
  const baseline = directory(checkpoint);
  commitDirectory(writer, SERVER_ID, baseline);
  writer.commitTimeline(SERVER_ID, "agent-1", timeline());
  await writer.flush();
  const key = `${SERVER_ID}:workspace:workspace-1`;
  const row = storage.rows.get(key)!;
  const payload = JSON.parse(row.payload) as Record<string, unknown>;
  delete payload.background;
  storage.rows.set(key, { ...row, payload: JSON.stringify(payload) });

  return { storage, baseline, reader: createCache(storage) };
}

async function expectLegacyWorkspaceRefresh({
  storage,
  baseline,
  reader,
}: Awaited<ReturnType<typeof cacheWithoutBackgroundVisibility>>): Promise<void> {
  const restored = await reader.readDirectory(SERVER_ID);
  expect(restored.workspaces.size).toBe(0);
  expect(restored.checkpoint).toEqual({
    agents: baseline.checkpoint.agents,
    projects: baseline.checkpoint.projects,
  });
  expect(restored.agents).toEqual(baseline.agents);
  expect(restored.projects).toEqual(baseline.projects);
  expect(await reader.readTimeline(SERVER_ID, "agent-1")).toEqual(timeline());
  expect((await createCache(storage).readDirectory(SERVER_ID)).checkpoint).toEqual(
    restored.checkpoint,
  );

  baseline.workspaces.set(
    "workspace-1",
    normalizeWorkspaceDescriptor({ ...workspacePayload(), background: true }),
  );
  reader.replaceDirectoryBaseline(SERVER_ID, baseline);
  await reader.flush();
  const refreshed = await createCache(storage).readDirectory(SERVER_ID);
  expect(refreshed.workspaces.get("workspace-1")?.background).toBe(true);
  expect(refreshed.checkpoint).toEqual(baseline.checkpoint);
}

describe("ReplicaCache", () => {
  it("persists the complete newest turn beyond the cache item target", async () => {
    const storage = new MemoryStorage();
    const writer = createCache(storage);
    const items = Array.from({ length: 60 }, (_, index) => ({
      ...timelineItem(`item-${index}`),
      id: `item-${index}`,
      turnId: "long-run",
    }));
    writer.commitTimeline(SERVER_ID, "agent-1", { ...timeline(), items });
    await writer.flush();
    const restored = await createCache(storage).readTimeline(SERVER_ID, "agent-1");
    expect(restored?.items.map((item) => item.id)).toEqual(items.map((item) => item.id));
    expect(restored?.range).toBeNull();
  });

  it("preserves workspace sorting timestamps across cache reopen", async () => {
    const storage = new MemoryStorage();
    const writer = createCache(storage);
    const baseline = directory();
    const workspace = normalizeWorkspaceDescriptor({
      ...workspacePayload(),
      createdAt: "2026-07-18T08:00:00.000Z",
      lastUserMessageAt: "2026-07-18T09:00:00.000Z",
    });
    baseline.workspaces.set(workspace.id, workspace);
    commitDirectory(writer, SERVER_ID, baseline);
    await writer.flush();
    const reader = createCache(storage);
    expect((await reader.readDirectory(SERVER_ID)).workspaces.get(workspace.id)).toEqual(workspace);
    expect((await reader.readWorkspace(SERVER_ID, workspace.id))?.workspace).toEqual(workspace);
  });

  it.each(["createdAt", "lastUserMessageAt"])(
    "refetches workspaces cached without %s",
    async (field) => {
      const cached = await cacheWithoutBackgroundVisibility();
      const key = `${SERVER_ID}:workspace:workspace-1`;
      const row = cached.storage.rows.get(key)!;
      const payload = JSON.parse(row.payload);
      payload.background = false;
      delete payload[field];
      cached.storage.rows.set(key, { ...row, payload: JSON.stringify(payload) });
      await expectLegacyWorkspaceRefresh(cached);
    },
  );

  it.each([true, false, undefined])(
    "preserves background visibility (%s) when reopening a cached workspace",
    async (background) => {
      const storage = new MemoryStorage();
      const writer = createCache(storage);
      const baseline = directory();
      baseline.workspaces.set(
        "workspace-1",
        normalizeWorkspaceDescriptor({ ...workspacePayload(), background }),
      );
      commitDirectory(writer, SERVER_ID, baseline);
      await writer.flush();

      const reader = createCache(storage);
      expect(
        (await reader.readDirectory(SERVER_ID)).workspaces.get("workspace-1")?.background,
      ).toBe(background ?? false);
      expect((await reader.readWorkspace(SERVER_ID, "workspace-1"))?.workspace.background).toBe(
        background ?? false,
      );
    },
  );

  it("refetches workspaces cached without background visibility after a directory read", async () => {
    const cached = await cacheWithoutBackgroundVisibility();

    await expectLegacyWorkspaceRefresh(cached);
  });

  it("refetches workspaces cached without background visibility after a workspace read", async () => {
    const cached = await cacheWithoutBackgroundVisibility();

    expect(await cached.reader.readWorkspace(SERVER_ID, "workspace-1")).toBeUndefined();
    await expectLegacyWorkspaceRefresh(cached);
  });

  it("rejects pre-baseline-fix checkpoints without discarding cached rows or timelines", async () => {
    const storage = new MemoryStorage();
    const writer = createCache(storage);
    const baseline = directory();
    writer.replaceDirectoryBaseline(SERVER_ID, baseline);
    writer.commitTimeline(SERVER_ID, "agent-1", timeline());
    await writer.flush();
    await storage.apply({
      deletes: [],
      upserts: [
        {
          serverId: SERVER_ID,
          kind: "checkpoint",
          id: "singleton",
          payload: JSON.stringify(baseline.checkpoint),
        },
      ],
    });

    const reader = createCache(storage);
    const restored = await reader.readDirectory(SERVER_ID);
    expect(restored.checkpoint).toBeUndefined();
    expect([...restored.workspaces.keys()]).toEqual([...baseline.workspaces.keys()]);
    expect([...restored.projects.keys()]).toEqual([...baseline.projects.keys()]);
    expect([...restored.agents.keys()]).toEqual([...baseline.agents.keys()]);
    expect(await reader.readTimeline(SERVER_ID, "agent-1")).toEqual(timeline());
    expect(await storage.read(SERVER_ID, ["checkpoint"])).toEqual([]);

    reader.replaceDirectoryBaseline(SERVER_ID, baseline);
    await reader.flush();
    expect((await createCache(storage).readDirectory(SERVER_ID)).checkpoint).toEqual(
      baseline.checkpoint,
    );
  });

  it("does nothing until an owner explicitly commits data", async () => {
    const storage = new MemoryStorage();
    const cache = createCache(storage);

    await cache.flush();

    expect(storage.writes).toBe(0);
    expect(storage.rows.size).toBe(0);
  });

  it("round-trips explicit directory and timeline commits", async () => {
    const storage = new MemoryStorage();
    const writer = createCache(storage);
    const state = directory();
    const tasks = [
      {
        id: "item-1",
        text: "Verify the unopened thread",
        completed: false,
        status: "blocked" as const,
      },
    ];
    const journal = [
      {
        id: "11111111-1111-4111-8111-111111111111",
        sequence: 1,
        timestamp: "2026-10-09T12:00:00Z",
        text: "First decision",
      },
      {
        id: "22222222-2222-4222-8222-222222222222",
        sequence: 2,
        timestamp: "2026-10-09T11:00:00Z",
        text: "Later progress",
      },
    ];
    state.agents.get("agent-1")!.journal = journal;
    state.agents.get("agent-1")!.tasks = tasks;
    commitDirectory(writer, SERVER_ID, state);
    writer.commitTimeline(SERVER_ID, "agent-1", timeline());
    await writer.flush();

    const reader = createCache(storage);
    const restoredDirectory = await reader.readDirectory(SERVER_ID);
    const restoredTimeline = await reader.readTimeline(SERVER_ID, "agent-1");

    expect(restoredDirectory.agents.get("agent-1")?.title).toBe("Cached agent");
    expect(restoredDirectory.agents.get("agent-1")?.tasks).toEqual(tasks);
    expect(restoredDirectory.agents.get("agent-1")?.journal).toEqual(journal);
    expect(restoredDirectory.workspaces.get("workspace-1")?.name).toBe("main");
    expect(restoredDirectory.projects.get("project-1")?.projectDisplayName).toBe("Paseo");
    expect(restoredDirectory.checkpoint).toEqual({ agents: { generation: "g", afterSeq: 12 } });
    expect(restoredTimeline).toEqual(timeline());
  });

  it("refreshes legacy workspace metadata without dropping agent history", async () => {
    const storage = new MemoryStorage();
    const writer = createCache(storage);
    const state = directory({
      agents: { generation: "g", afterSeq: 12 },
      workspaces: { generation: "w", afterSeq: 9 },
    });
    state.workspaces.get("workspace-1")!.protected = true;
    state.workspaces.get("workspace-1")!.standing = true;
    const membership = {
      installationId: "installation",
      projectId: "project-1",
      serverId: SERVER_ID,
      role: "factory" as const,
    };
    state.workspaces.get("workspace-1")!.factoryMembership = membership;
    commitDirectory(writer, SERVER_ID, state);
    writer.commitTimeline(SERVER_ID, "agent-1", timeline());
    await writer.flush();
    const fresh = await createCache(storage).readDirectory(SERVER_ID);
    expect(fresh.workspaces.get("workspace-1")).toMatchObject({
      protected: true,
      standing: true,
      factoryMembership: membership,
    });
    for (const [key, row] of storage.rows) {
      if (row.kind !== "workspace") continue;
      const payload = JSON.parse(row.payload);
      delete payload.protected;
      delete payload.standing;
      storage.rows.set(key, { ...row, payload: JSON.stringify(payload) });
    }
    const reader = createCache(storage);
    const restored = await reader.readDirectory(SERVER_ID);
    expect(restored.checkpoint).toEqual({ agents: { generation: "g", afterSeq: 12 } });
    expect(restored.agents.get("agent-1")?.title).toBe("Cached agent");
    expect(await reader.readTimeline(SERVER_ID, "agent-1")).toEqual(timeline());
  });

  it("preserves pending timeline updates across directory baseline replacement", async () => {
    const storage = new MemoryStorage();
    const writer = createCache(storage);
    writer.commitTimeline(SERVER_ID, "agent-1", timeline("Latest visible reply"));
    writer.replaceDirectoryBaseline(SERVER_ID, directory());
    await writer.flush();

    const reader = createCache(storage);
    expect(await reader.readTimeline(SERVER_ID, "agent-1")).toEqual(
      timeline("Latest visible reply"),
    );
  });

  it("preserves clearing a timeline across directory baseline replacement", async () => {
    const storage = new MemoryStorage();
    const writer = createCache(storage);
    writer.commitTimeline(SERVER_ID, "agent-1", timeline());
    await writer.flush();
    writer.commitTimeline(SERVER_ID, "agent-1", { ...timeline(), items: [], range: null });
    writer.replaceDirectoryBaseline(SERVER_ID, directory());
    await writer.flush();

    const reader = createCache(storage);
    expect(await reader.readTimeline(SERVER_ID, "agent-1")).toEqual({
      ...timeline(),
      items: [],
      range: null,
      hasOlder: false,
    });
  });

  it("serializes and writes only keyed directory mutations", async () => {
    const storage = new MemoryStorage();
    const cache = createCache(storage);
    const changed = agent("changed-agent");
    let titleReads = 0;
    Object.defineProperty(changed, "title", {
      configurable: true,
      enumerable: true,
      get: () => {
        titleReads += 1;
        return "Changed agent";
      },
    });

    cache.commitDirectoryMutations(
      SERVER_ID,
      [{ kind: "agent", type: "upsert", id: changed.id, value: changed }],
      { agents: { generation: "g", afterSeq: 13 } },
    );

    expect(titleReads).toBe(0);
    await cache.flush();
    expect(titleReads).toBe(1);
    expect(storage.changes).toHaveLength(1);
    expect(storage.changes[0]?.upserts.map(({ kind, id }) => ({ kind, id }))).toEqual([
      { kind: "agent", id: "changed-agent" },
      { kind: "checkpoint", id: "singleton" },
      { kind: "checkpoint", id: "directory" },
    ]);
    expect(storage.changes[0]?.deletes).toEqual([]);
  });

  it("round-trips identified and anonymous open turns without changing protocol status", async () => {
    const storage = new MemoryStorage();
    const writer = createCache(storage);
    const identified = agent("identified");
    identified.turn = {
      phase: "open",
      turnId: "turn-1",
      startedAt: new Date("2026-08-31T12:00:00.000Z"),
      cancellationRequestId: null,
    };
    const anonymous = agent("anonymous");
    anonymous.turn = {
      phase: "open",
      turnId: null,
      startedAt: null,
      cancellationRequestId: null,
    };
    writer.commitDirectoryMutations(SERVER_ID, [
      { kind: "agent", type: "upsert", id: identified.id, value: identified },
      { kind: "agent", type: "upsert", id: anonymous.id, value: anonymous },
    ]);
    await writer.flush();

    const restored = await createCache(storage).readDirectory(SERVER_ID);

    expect(restored.agents.get("identified")).toMatchObject({
      status: "idle",
      turn: {
        phase: "open",
        turnId: "turn-1",
        startedAt: new Date("2026-08-31T12:00:00.000Z"),
        cancellationRequestId: null,
      },
    });
    expect(restored.agents.get("anonymous")).toMatchObject({
      status: "idle",
      turn: {
        phase: "open",
        turnId: null,
        startedAt: null,
        cancellationRequestId: null,
      },
    });
  });

  it("coalesces timeline values before serialization", async () => {
    const storage = new MemoryStorage();
    const cache = createCache(storage);
    let textReads = 0;
    const changedTimeline = timeline();
    Object.defineProperty(changedTimeline.items[0], "text", {
      configurable: true,
      enumerable: true,
      get: () => {
        textReads += 1;
        return "Latest";
      },
    });

    cache.commitTimeline(SERVER_ID, "agent-1", timeline("Old"));
    cache.commitTimeline(SERVER_ID, "agent-1", changedTimeline);

    expect(textReads).toBe(0);
    await cache.flush();
    expect(textReads).toBe(1);
    expect(storage.changes[0]?.upserts.map(({ kind, id }) => ({ kind, id }))).toEqual([
      { kind: "timeline", id: "agent-1" },
    ]);
  });

  it("does not rewrite identical persisted directory and timeline rows", async () => {
    const storage = new MemoryStorage();
    const cache = createCache(storage);
    const baseline = directory();
    cache.replaceDirectoryBaseline(SERVER_ID, baseline);
    cache.commitTimeline(SERVER_ID, "agent-1", timeline("Latest reply"));
    await cache.flush();
    const initialWrites = storage.writes;

    cache.replaceDirectoryBaseline(SERVER_ID, baseline);
    cache.commitTimeline(SERVER_ID, "agent-1", timeline("Latest reply"));
    await cache.flush();

    expect(storage.writes).toBe(initialWrites);
    cache.commitTimeline(SERVER_ID, "agent-1", timeline("New reply"));
    await cache.flush();
    expect(storage.writes).toBe(initialWrites + 1);
    expect(storage.changes.at(-1)?.upserts.map((row) => row.kind)).toEqual(["timeline"]);
    expect(await cache.readTimeline(SERVER_ID, "agent-1")).toEqual(timeline("New reply"));

    // The stored index keeps no payload copies, after writing or after loading from storage.
    const reopened = createCache(storage);
    reopened.replaceDirectoryBaseline(SERVER_ID, baseline);
    reopened.commitTimeline(SERVER_ID, "agent-1", timeline("New reply"));
    await reopened.flush();
    expect(storage.writes).toBe(initialWrites + 1);
    expect(cacheRetainsText(cache, "New reply")).toBe(false);
    expect(cacheRetainsText(reopened, "New reply")).toBe(false);
    expect(cacheRetainsText(reopened, "/repo/paseo")).toBe(false);
    reopened.commitTimeline(SERVER_ID, "agent-1", timeline("Newer reply"));
    await reopened.flush();
    expect(storage.writes).toBe(initialWrites + 2);
    expect(await createCache(storage).readTimeline(SERVER_ID, "agent-1")).toEqual(
      timeline("Newer reply"),
    );
  });

  it("evicts the least recently written timelines and keeps the written host's directory", async () => {
    const otherServerId = "other-host";
    const hostIds = [SERVER_ID, otherServerId];
    const fill = async (cache: ReplicaCache) => {
      cache.setHosts(hostIds);
      commitDirectory(cache, SERVER_ID, directory());
      cache.commitTimeline(SERVER_ID, "agent-1", timeline("x".repeat(1_000)));
      await cache.flush();
      cache.commitTimeline(otherServerId, "agent-1", timeline("y".repeat(1_000)));
      await cache.flush();
    };
    const sizing = new MemoryStorage();
    await fill(new ReplicaCache(sizing, noLegacyCleanup));
    const storage = new MemoryStorage();
    const cache = new ReplicaCache(storage, {
      ...noLegacyCleanup,
      maxBytes: storedBytes(sizing) + 500,
    });
    await fill(cache);
    const newest = { ...timeline("z".repeat(1_000)), agentId: "agent-2" };

    cache.commitTimeline(SERVER_ID, "agent-2", newest);
    await cache.flush();

    expect(await cache.readTimeline(SERVER_ID, "agent-1")).toBeUndefined();
    expect(await cache.readTimeline(SERVER_ID, "agent-2")).toEqual(newest);
    expect(await cache.readTimeline(otherServerId, "agent-1")).toEqual(timeline("y".repeat(1_000)));
    expect(await cache.readDirectory(SERVER_ID)).toEqual(directory());
    expect(storedBytes(storage)).toBeLessThanOrEqual(storedBytes(sizing) + 500);
  });

  for (const flushRefresh of [true, false]) {
    it(`evicts the least recently active chat past an unchanged refresh with ${flushRefresh ? "separate" : "shared"} persistence`, async () => {
      const storage = new MemoryStorage();
      const hostIds = [SERVER_ID, "older-host", "growing-host"];
      const activeAt = (hostId: string, value: ReturnType<typeof timeline>) =>
        hostId === "older-host" ? timelineAt("2026-07-18T08:01:00.000Z", value) : value;
      const writer = new ReplicaCache(storage, noLegacyCleanup);
      writer.setHosts(hostIds);
      for (const hostId of hostIds) {
        writer.commitTimeline(hostId, "agent-1", activeAt(hostId, timeline("x".repeat(100))));
      }
      await writer.flush();
      const initialBytes = [...storage.rows.values()].reduce(
        (total, row) => total + Buffer.byteLength(row.payload),
        0,
      );
      const cache = new ReplicaCache(storage, { ...noLegacyCleanup, maxBytes: initialBytes + 50 });
      cache.setHosts(hostIds);
      const initialWrites = storage.writes;

      // The refresh writes nothing; eviction ranks chats by their newest item, not by refreshes.
      cache.commitTimeline(SERVER_ID, "agent-1", timeline("x".repeat(100)));
      if (flushRefresh) {
        await cache.flush();
        expect(storage.writes).toBe(initialWrites);
      }
      cache.commitTimeline("growing-host", "agent-1", timeline("x".repeat(200)));
      await cache.flush();

      expect(storage.writes).toBe(initialWrites + 1);
      const reader = new ReplicaCache(storage, noLegacyCleanup);
      reader.setHosts(hostIds);
      expect(await reader.readTimeline(SERVER_ID, "agent-1")).toEqual(timeline("x".repeat(100)));
      expect(await reader.readTimeline("older-host", "agent-1")).toBeUndefined();
      expect(await reader.readTimeline("growing-host", "agent-1")).toEqual(
        timeline("x".repeat(200)),
      );
    });
  }

  it("retains unchanged baseline survivors after reload while deleting a removed row", async () => {
    const storage = new MemoryStorage();
    const writer = createCache(storage);
    const initial = directory();
    initial.agents.set("removed-agent", agent("removed-agent"));
    writer.replaceDirectoryBaseline(SERVER_ID, initial);
    writer.commitTimeline(SERVER_ID, "agent-1", timeline());
    await writer.flush();
    const initialWrites = storage.writes;
    const cache = createCache(storage);
    const replacement = directory();

    cache.replaceDirectoryBaseline(SERVER_ID, replacement);
    cache.commitTimeline(SERVER_ID, "agent-1", timeline());
    await cache.flush();

    expect(storage.writes).toBe(initialWrites + 1);
    expect(storage.changes.at(-1)).toMatchObject({
      upserts: [{ serverId: SERVER_ID, kind: "checkpoint", id: "directory" }],
      deletes: [{ serverId: SERVER_ID, kind: "agent", id: "removed-agent" }],
    });
    const reader = createCache(storage);
    expect(await reader.readDirectory(SERVER_ID)).toEqual(replacement);
    expect(await reader.readTimeline(SERVER_ID, "agent-1")).toEqual(timeline());
    reader.replaceDirectoryBaseline(SERVER_ID, replacement);
    reader.commitTimeline(SERVER_ID, "agent-1", timeline());
    await reader.flush();
    expect(storage.writes).toBe(initialWrites + 1);
    expect(await createCache(storage).readDirectory(SERVER_ID)).toEqual(replacement);
  });

  it("never reads directory rows older than an accepted deferred deletion", async () => {
    const storage = new MemoryStorage();
    const cache = createCache(storage);
    commitDirectory(cache, SERVER_ID, directory());
    await cache.flush();

    deleteDirectory(cache, SERVER_ID);

    expect(await cache.readAgent(SERVER_ID, "agent-1")).toBeUndefined();
    expect(await cache.readWorkspace(SERVER_ID, "workspace-1")).toBeUndefined();
    expect((await cache.readDirectory(SERVER_ID)).projects.size).toBe(0);
  });

  it("does not return an accepted agent that storage rejected", async () => {
    const storage = new MemoryStorage();
    const cache = createCache(storage);
    storage.persistentWriteFailure = new Error("disk unavailable");
    commitDirectory(cache, SERVER_ID, directory());
    await cache.flush();

    const result = await cache.readAgent(SERVER_ID, "agent-1");

    expect(storage.rows.size).toBe(0);
    expect(result).toBeUndefined();
  });

  it("fails closed when an accepted deletion cannot be persisted before a read", async () => {
    const storage = new MemoryStorage();
    const cache = createCache(storage);
    commitDirectory(cache, SERVER_ID, directory());
    await cache.flush();
    storage.nextWriteFailure = new Error("disk busy");

    deleteDirectory(cache, SERVER_ID);

    expect(await cache.readWorkspace(SERVER_ID, "workspace-1")).toBeUndefined();
  });

  it("gives up a read instead of retrying while the store keeps rejecting writes", async () => {
    const storage = new MemoryStorage();
    const cache = createCache(storage);
    commitDirectory(cache, SERVER_ID, directory());
    await cache.flush();
    storage.persistentWriteFailure = new Error("QuotaExceededError");
    storage.reads.length = 0;
    storage.readLimit = 5;

    deleteDirectory(cache, SERVER_ID);

    expect(await cache.readWorkspace(SERVER_ID, "workspace-1")).toBeUndefined();
    expect(storage.reads.length).toBeLessThanOrEqual(1);
  });

  it("still reads a host whose rows are stored when another host's write is rejected", async () => {
    const storage = new MemoryStorage();
    const cache = new ReplicaCache(storage, noLegacyCleanup);
    cache.setHosts([SERVER_ID, "other-host"]);
    commitDirectory(cache, SERVER_ID, directory());
    await cache.flush();
    storage.persistentWriteFailure = new Error("QuotaExceededError");

    commitDirectory(cache, "other-host", directory());

    expect((await cache.readWorkspace(SERVER_ID, "workspace-1"))?.workspace.id).toBe("workspace-1");
  });

  it("discards an in-flight read across host removal and reactivation", async () => {
    const storage = new MemoryStorage();
    const cache = createCache(storage);
    commitDirectory(cache, SERVER_ID, directory());
    await cache.flush();
    const started = deferred();
    const release = deferred();
    storage.onRead = started.resolve;
    storage.readGate = release.promise;

    const reading = cache.readAgent(SERVER_ID, "agent-1");
    await started.promise;
    cache.setHosts([]);
    cache.setHosts([SERVER_ID]);
    release.resolve();

    expect(await reading).toBeUndefined();
  });

  it("discards a durable read when the host changes while it is in flight", async () => {
    const storage = new MemoryStorage();
    const cache = createCache(storage);
    commitDirectory(cache, SERVER_ID, directory());
    await cache.flush();
    const started = deferred();
    const release = deferred();
    storage.onRead = started.resolve;
    storage.readGate = release.promise;

    const reading = cache.readAgent(SERVER_ID, "agent-1");
    await started.promise;
    deleteDirectory(cache, SERVER_ID);
    release.resolve();

    expect(await reading).toBeUndefined();
  });

  it("retries a timeline read when that same timeline changes in flight", async () => {
    const storage = new MemoryStorage();
    const cache = createCache(storage);
    cache.commitTimeline(SERVER_ID, "agent-1", timeline("Old"));
    await cache.flush();
    storage.onRead = () => {
      storage.onRead = null;
      cache.commitTimeline(SERVER_ID, "agent-1", timeline("New"));
    };

    expect((await cache.readTimeline(SERVER_ID, "agent-1"))?.items).toEqual([timelineItem("New")]);
    expect(storage.reads).toHaveLength(2);
  });

  it("discards a requested row removed by a directory baseline replacement in flight", async () => {
    const storage = new MemoryStorage();
    const cache = createCache(storage);
    commitDirectory(cache, SERVER_ID, directory());
    await cache.flush();
    const replacement = directory();
    replacement.agents.clear();
    storage.onRead = () => {
      storage.onRead = null;
      cache.replaceDirectoryBaseline(SERVER_ID, replacement);
    };

    expect(await cache.readAgent(SERVER_ID, "agent-1")).toBeUndefined();
    expect(storage.reads.filter((read) => read.kinds.includes("agent"))).toHaveLength(2);
  });

  it("never reads a timeline older than an accepted deferred replacement", async () => {
    const storage = new MemoryStorage();
    const cache = createCache(storage);
    cache.commitTimeline(SERVER_ID, "agent-1", timeline("Old"));
    await cache.flush();

    cache.commitTimeline(SERVER_ID, "agent-1", timeline("New"));

    expect((await cache.readTimeline(SERVER_ID, "agent-1"))?.items).toEqual([timelineItem("New")]);
  });

  it("retains the exact compaction artifact across a cache reload", async () => {
    const storage = new MemoryStorage();
    const writer = createCache(storage);
    const item: StreamItem = {
      kind: "compaction",
      id: "compact-row",
      compactionId: "boundary-1",
      status: "completed",
      preTokens: 12345,
      trigger: "auto",
      timestamp: new Date("2026-10-07T08:00:00Z"),
      timelineCursor: { epoch: "epoch-1", seq: 12 },
      inspection: {
        summary: { type: "text", text: "  Original summary\n" },
        postTokens: 345,
        firstKeptEntryId: "entry-42",
      },
    };
    writer.commitTimeline(SERVER_ID, "agent-1", {
      agentId: "agent-1",
      items: [item],
      range: { epoch: "epoch-1", startSeq: 12, endSeq: 12 },
      hasOlder: false,
    });
    await writer.flush();
    expect((await createCache(storage).readTimeline(SERVER_ID, "agent-1"))?.items).toEqual([item]);
  });

  it("retains profile switch markers across a cache reload", async () => {
    const storage = new MemoryStorage();
    const writer = createCache(storage);
    const item: StreamItem = {
      kind: "profile_switch",
      id: "profile_switch_switch-1",
      switchId: "switch-1",
      reason: "manual",
      from: { provider: "claude", model: null, profileName: "Claude 1" },
      to: { provider: "codex", model: "gpt-5.5", profileId: "profile-2", profileName: "Codex 2" },
      carriedContextChars: 1200,
      timestamp: new Date("2026-10-22T08:00:00Z"),
      timelineCursor: { epoch: "epoch-1", seq: 7 },
    };
    writer.commitTimeline(SERVER_ID, "agent-1", {
      agentId: "agent-1",
      items: [item],
      range: { epoch: "epoch-1", startSeq: 7, endSeq: 7 },
      hasOlder: false,
    });
    await writer.flush();
    expect((await createCache(storage).readTimeline(SERVER_ID, "agent-1"))?.items).toEqual([item]);
  });

  it("round-trips plugin timeline items", async () => {
    const storage = new MemoryStorage();
    const writer = createCache(storage);
    const pluginItem: StreamItem = {
      kind: "plugin",
      id: "reports/test-report/1",
      pluginId: "reports",
      pluginItemId: "test-report/1",
      itemKind: "test-report",
      version: 1,
      data: { passed: 4, failed: 0 },
      timestamp: new Date("2026-07-18T08:02:00.000Z"),
      timelineCursor: { epoch: "epoch-1", seq: 12 },
    };
    writer.commitTimeline(SERVER_ID, "agent-1", {
      agentId: "agent-1",
      items: [pluginItem],
      range: { epoch: "epoch-1", startSeq: 12, endSeq: 12 },
      hasOlder: true,
    });
    await writer.flush();

    const reader = createCache(storage);
    expect((await reader.readTimeline(SERVER_ID, "agent-1"))?.items).toEqual([pluginItem]);
  });

  it("drops cached plugin timeline items without a plugin-local id", async () => {
    const storage = new MemoryStorage();
    const writer = createCache(storage);
    const pluginItem = {
      kind: "plugin",
      id: "reports/test-report/1",
      pluginId: "reports",
      pluginItemId: "test-report/1",
      itemKind: "test-report",
      version: 1,
      data: { passed: 4 },
      timestamp: new Date("2026-07-18T08:02:00.000Z"),
    } satisfies StreamItem;
    writer.commitTimeline(SERVER_ID, "agent-1", {
      agentId: "agent-1",
      items: [pluginItem],
      range: { epoch: "epoch-1", startSeq: 12, endSeq: 12 },
      hasOlder: true,
    });
    await writer.flush();
    const row = requireTimelineRow(storage);
    const payload = JSON.parse(row.payload) as { items: Array<Record<string, unknown>> };
    delete payload.items[0]?.pluginItemId;
    storage.rows.set(`${row.serverId}:${row.kind}:${row.id}`, {
      ...row,
      payload: JSON.stringify(payload),
    });

    expect(await createCache(storage).readTimeline(SERVER_ID, "agent-1")).toBeUndefined();
  });

  it("refetches old cached Markdown fragments instead of offering them as whole messages", async () => {
    const storage = new MemoryStorage();
    const writer = createCache(storage);
    writer.commitTimeline(SERVER_ID, "agent-1", timeline());
    await writer.flush();
    const row = requireTimelineRow(storage);
    const payload = JSON.parse(row.payload) as { items: Array<Record<string, unknown>> };
    Object.assign(payload.items[0]!, { blockGroupId: "message-1", blockIndex: 0 });
    storage.rows.set(`${row.serverId}:${row.kind}:${row.id}`, {
      ...row,
      payload: JSON.stringify(payload),
    });

    expect(await createCache(storage).readTimeline(SERVER_ID, "agent-1")).toBeUndefined();
  });

  it("keeps unavailable-provider conversations readable after cache hydration", async () => {
    const storage = new MemoryStorage();
    const writer = createCache(storage);
    const saved = directory();
    saved.agents.get("agent-1")!.providerUnavailable = true;
    commitDirectory(writer, SERVER_ID, saved);
    writer.commitTimeline(SERVER_ID, "agent-1", timeline());
    await writer.flush();
    const reader = createCache(storage);
    expect((await reader.readAgent(SERVER_ID, "agent-1"))?.providerUnavailable).toBe(true);
    expect((await reader.readTimeline(SERVER_ID, "agent-1"))?.items).toEqual([timelineItem()]);
  });

  it("reads one requested agent and the focused timeline without scanning directory rows", async () => {
    const storage = new MemoryStorage();
    const writer = createCache(storage);
    commitDirectory(writer, SERVER_ID, directory());
    writer.commitTimeline(SERVER_ID, "agent-1", timeline());
    await writer.flush();

    const reader = createCache(storage);
    expect((await reader.readAgent(SERVER_ID, "agent-1"))?.id).toBe("agent-1");
    expect((await reader.readTimeline(SERVER_ID, "agent-1"))?.items).toEqual([timelineItem()]);
    expect(storage.reads).toEqual([
      { serverId: SERVER_ID, kinds: ["agent"], ids: ["agent-1"] },
      { serverId: SERVER_ID, kinds: ["timeline"], ids: ["agent-1"] },
    ]);
  });

  it("reads one requested workspace and its project without scanning the directory", async () => {
    const storage = new MemoryStorage();
    const writer = createCache(storage);
    commitDirectory(writer, SERVER_ID, directory());
    await writer.flush();

    const reader = createCache(storage);
    const restored = await reader.readWorkspace(SERVER_ID, "workspace-1");

    expect(restored?.workspace.id).toBe("workspace-1");
    expect(restored?.project?.projectId).toBe("project-1");
    expect(storage.reads).toEqual([
      { serverId: SERVER_ID, kinds: ["workspace"], ids: ["workspace-1"] },
      { serverId: SERVER_ID, kinds: ["project"], ids: ["project-1"] },
    ]);
  });

  it("treats a corrupt row as a scoped miss", async () => {
    const storage = new MemoryStorage();
    storage.rows.set(`${SERVER_ID}:agent:agent-1`, {
      serverId: SERVER_ID,
      kind: "agent",
      id: "agent-1",
      payload: "{bad",
    });
    storage.rows.set(`${SERVER_ID}:project:project-1`, {
      serverId: SERVER_ID,
      kind: "project",
      id: "project-1",
      payload: JSON.stringify({
        projectId: "project-1",
        projectDisplayName: "Paseo",
        projectCustomName: null,
        projectCustomIconRevision: null,
        projectRootPath: "/repo/paseo",
        projectKind: "git",
      }),
    });
    const cache = createCache(storage);

    const restored = await cache.readDirectory(SERVER_ID);

    expect(restored.agents.size).toBe(0);
    expect(restored.projects.get("project-1")?.projectDisplayName).toBe("Paseo");
    expect(storage.rows.has(`${SERVER_ID}:agent:agent-1`)).toBe(false);
    expect(storage.rows.has(`${SERVER_ID}:project:project-1`)).toBe(true);
  });

  it("removes a targeted corrupt row from eviction bookkeeping", async () => {
    const otherServerId = "other-host";
    const storage = new MemoryStorage();
    const writer = new ReplicaCache(storage, noLegacyCleanup);
    writer.setHosts([SERVER_ID, otherServerId]);
    commitDirectory(writer, SERVER_ID, directory());
    writer.commitTimeline(SERVER_ID, "agent-1", timeline());
    commitDirectory(writer, otherServerId, directory());
    await writer.flush();
    storage.rows.set(`${SERVER_ID}:agent:agent-1`, {
      serverId: SERVER_ID,
      kind: "agent",
      id: "agent-1",
      payload: `{${"x".repeat(5_000)}`,
    });
    const initialBytes = [...storage.rows.values()].reduce(
      (total, row) => total + Buffer.byteLength(row.payload),
      0,
    );
    const cache = new ReplicaCache(storage, { ...noLegacyCleanup, maxBytes: initialBytes + 100 });
    cache.setHosts([SERVER_ID, otherServerId]);
    commitDirectory(cache, otherServerId, directory());
    await cache.flush();

    expect(await cache.readAgent(SERVER_ID, "agent-1")).toBeUndefined();
    cache.commitTimeline(otherServerId, "agent-1", timeline("x".repeat(1_000)));
    await cache.flush();

    expect(storage.rows.has(`${SERVER_ID}:timeline:agent-1`)).toBe(true);
  });

  it("atomically removes a targeted corrupt row and its matching persisted cursor", async () => {
    const storage = new MemoryStorage();
    const writer = createCache(storage);
    commitDirectory(
      writer,
      SERVER_ID,
      directory({
        agents: { generation: "g", afterSeq: 12 },
        projects: { generation: "g", afterSeq: 4 },
      }),
    );
    await writer.flush();
    storage.rows.set(`${SERVER_ID}:agent:agent-1`, {
      serverId: SERVER_ID,
      kind: "agent",
      id: "agent-1",
      payload: "{bad",
    });

    expect(await createCache(storage).readAgent(SERVER_ID, "agent-1")).toBeUndefined();

    expect(storage.changes.at(-1)).toMatchObject({
      deletes: [{ serverId: SERVER_ID, kind: "agent", id: "agent-1" }],
      upserts: [
        { serverId: SERVER_ID, kind: "checkpoint", id: "singleton" },
        { serverId: SERVER_ID, kind: "checkpoint", id: "directory" },
      ],
    });
    expect((await createCache(storage).readDirectory(SERVER_ID)).checkpoint).toEqual({
      projects: { generation: "g", afterSeq: 4 },
    });
  });

  it("drops only the cursor whose cached entity baseline is corrupt", async () => {
    const storage = new MemoryStorage();
    const writer = createCache(storage);
    commitDirectory(
      writer,
      SERVER_ID,
      directory({
        agents: { generation: "g", afterSeq: 12 },
        projects: { generation: "g", afterSeq: 4 },
      }),
    );
    await writer.flush();
    storage.rows.set(`${SERVER_ID}:agent:agent-1`, {
      serverId: SERVER_ID,
      kind: "agent",
      id: "agent-1",
      payload: "{bad",
    });

    const restored = await createCache(storage).readDirectory(SERVER_ID);

    expect(restored.checkpoint).toEqual({
      projects: { generation: "g", afterSeq: 4 },
    });
    expect(storage.changes.at(-1)).toMatchObject({
      deletes: [{ serverId: SERVER_ID, kind: "agent", id: "agent-1" }],
      upserts: [
        { serverId: SERVER_ID, kind: "checkpoint", id: "singleton" },
        { serverId: SERVER_ID, kind: "checkpoint", id: "directory" },
      ],
    });
    const reopened = await createCache(storage).readDirectory(SERVER_ID);
    expect(reopened.checkpoint).toEqual({
      projects: { generation: "g", afterSeq: 4 },
    });
  });

  it("commits directory rows and their checkpoint in one storage transaction", async () => {
    const storage = new MemoryStorage();
    const cache = createCache(storage);

    commitDirectory(cache, SERVER_ID, directory());
    await cache.flush();

    expect(storage.changes).toHaveLength(1);
    expect(storage.changes[0]?.upserts.map((row) => row.kind).sort()).toEqual([
      "agent",
      "checkpoint",
      "checkpoint",
      "project",
      "workspace",
    ]);
  });

  it("retries an explicit commit after a storage failure", async () => {
    const storage = new MemoryStorage();
    const cache = createCache(storage);
    storage.nextWriteFailure = new Error("disk busy");
    cache.commitTimeline(SERVER_ID, "agent-1", timeline("Retry me"));

    await cache.flush();
    expect(storage.rows.size).toBe(0);
    await cache.flush();

    expect((await cache.readTimeline(SERVER_ID, "agent-1"))?.items).toEqual([
      timelineItem("Retry me"),
    ]);
  });

  it("reads a persisted timeline across a concurrent directory commit", async () => {
    const storage = new MemoryStorage();
    const cache = createCache(storage);
    cache.commitTimeline(SERVER_ID, "agent-1", timeline("Persisted timeline"));
    await cache.flush();
    storage.onRead = () => {
      storage.onRead = null;
      commitDirectory(cache, SERVER_ID, directory());
    };

    expect((await cache.readTimeline(SERVER_ID, "agent-1"))?.items).toEqual([
      timelineItem("Persisted timeline"),
    ]);
  });

  it("rebuilds every directory row before restoring its checkpoint after eviction", async () => {
    const storage = new MemoryStorage();
    const cache = new ReplicaCache(storage, { ...noLegacyCleanup, maxBytes: 2_500 });
    cache.setHosts([SERVER_ID, "other-host"]);
    const cachedDirectory = directory();
    commitDirectory(cache, SERVER_ID, cachedDirectory);
    await cache.flush();
    commitDirectory(cache, "other-host", cachedDirectory);
    await cache.flush();
    expect([...storage.rows.values()].some((row) => row.serverId === SERVER_ID)).toBe(false);

    cache.commitDirectoryMutations(
      SERVER_ID,
      [{ kind: "agent", type: "upsert", id: "agent-1", value: agent() }],
      { agents: { generation: "new-generation", afterSeq: 99 } },
    );
    await cache.flush();

    expect([...storage.rows.values()].some((row) => row.serverId === SERVER_ID)).toBe(false);
    expect((await cache.readDirectory(SERVER_ID)).checkpoint).toBeUndefined();

    cache.replaceDirectoryBaseline(SERVER_ID, cachedDirectory);
    await cache.flush();

    expect(
      [...storage.rows.values()]
        .filter((row) => row.serverId === SERVER_ID)
        .map((row) => row.kind)
        .sort(),
    ).toEqual(["agent", "checkpoint", "checkpoint", "project", "workspace"]);
  });

  it("runs legacy cleanup once when storage is first used", async () => {
    const storage = new MemoryStorage();
    const cache = new ReplicaCache(storage, {
      clearLegacyCache: async () => {
        storage.cleanups += 1;
      },
    });
    cache.setHosts([SERVER_ID]);

    await cache.readAgent(SERVER_ID, "missing");
    commitDirectory(cache, SERVER_ID, directory());
    await cache.flush();

    expect(storage.cleanups).toBe(1);
  });

  describe.each(["timeline", "directory"] as const)(
    "while another agent streams %s updates",
    (kind) => {
      async function streamingCache() {
        const storage = new MemoryStorage();
        const cache = createCache(storage);
        commitDirectory(cache, SERVER_ID, directory());
        cache.commitTimeline(SERVER_ID, "agent-1", timeline());
        await cache.flush();
        const readsBefore = storage.reads.length;
        const writesBefore = storage.writes;
        let chunks = 0;
        storage.onRead = () => {
          if (chunks >= 200) return;
          chunks += 1;
          if (kind === "timeline") {
            cache.commitTimeline(SERVER_ID, "agent-2", {
              ...timeline(`chunk ${chunks}`),
              agentId: "agent-2",
            });
          } else {
            cache.commitDirectoryMutations(
              SERVER_ID,
              [{ type: "upsert", kind: "agent", id: "agent-2", value: agent("agent-2") }],
              { agents: { generation: "g", afterSeq: 12 + chunks } },
            );
          }
        };
        return {
          cache,
          expectReads: (count: number, writes = 0) => {
            expect(storage.reads.length - readsBefore).toBe(count);
            expect(storage.writes - writesBefore).toBe(writes);
            expect(chunks).toBe(count);
          },
        };
      }

      it("reads another cached agent without waiting for the stream to stop", async () => {
        const { cache, expectReads } = await streamingCache();

        expect((await cache.readAgent(SERVER_ID, "agent-1"))?.title).toBe("Cached agent");
        expectReads(1);
        await cache.flush();
      });

      it("reads another cached workspace without waiting for the stream to stop", async () => {
        const { cache, expectReads } = await streamingCache();

        expect((await cache.readWorkspace(SERVER_ID, "workspace-1"))?.workspace.name).toBe("main");
        // A directory write first checks that its host's stored directory record is the one it knows.
        expectReads(kind === "directory" ? 3 : 2, 1);
        await cache.flush();
      });

      it("reads another cached timeline without waiting for the stream to stop", async () => {
        const { cache, expectReads } = await streamingCache();

        expect(await cache.readTimeline(SERVER_ID, "agent-1")).toEqual(timeline());
        expectReads(1);
        await cache.flush();
      });
    },
  );

  it("reads the directory after persisting a pending baseline replacement", async () => {
    const storage = new MemoryStorage();
    const cache = createCache(storage);
    commitDirectory(cache, SERVER_ID, directory());
    cache.commitTimeline(SERVER_ID, "agent-1", timeline());
    await cache.flush();
    const replacement = directory({ agents: { generation: "g2", afterSeq: 1 } });
    replacement.projects.clear();
    replacement.agents.set("agent-2", agent("agent-2"));
    cache.replaceDirectoryBaseline(SERVER_ID, replacement);

    const read = await cache.readDirectory(SERVER_ID);

    expect([...read.agents.keys()].sort()).toEqual(["agent-1", "agent-2"]);
    expect(read.projects.size).toBe(0);
    expect(read.checkpoint).toEqual({ agents: { generation: "g2", afterSeq: 1 } });
    expect(await cache.readTimeline(SERVER_ID, "agent-1")).toEqual(timeline());
    expect(storage.writes).toBe(2);
  });
});

it("retains semantic agent messages across disk-cache reconstruction", async () => {
  const storage = new MemoryStorage();
  const writer = createCache(storage);
  const value = timeline();
  value.items = [
    {
      kind: "tool_call",
      id: "delivery",
      timestamp: new Date(1),
      timelineCursor: { epoch: "epoch-1", seq: 12 },
      payload: {
        source: "agent",
        data: {
          provider: "codex",
          callId: "delivery",
          name: "agent_message",
          status: "completed",
          error: null,
          detail: { type: "plain_text", text: "Done" },
          agentMessage: {
            event: "finished",
            sender: { id: "remote::worker", title: "Reviewer" },
            text: "Done",
          },
        },
      },
    },
  ];
  writer.commitTimeline(SERVER_ID, "agent-1", value);
  await writer.flush();
  expect(await createCache(storage).readTimeline(SERVER_ID, "agent-1")).toEqual(value);
});

describe("directory record", () => {
  const cursor = (afterSeq: number) => ({ generation: "g", afterSeq });

  function workspace(id: string, name = id) {
    return normalizeWorkspaceDescriptor({
      ...workspacePayload(),
      id,
      workspaceDirectory: `/repo/${id}`,
      name,
    });
  }

  function withWorkspaces(ids: string[], afterSeq: number, renamed?: string) {
    const value = directory({ workspaces: cursor(afterSeq), projects: cursor(afterSeq) });
    value.workspaces = new Map(
      ids.map((id) => [id, workspace(id, id === renamed ? `${id} renamed` : id)]),
    );
    return value;
  }

  function saveAgents(cache: ReplicaCache, agents: Agent[], afterSeq: number): void {
    cache.commitDirectoryMutations(
      SERVER_ID,
      agents.map((value) => ({ kind: "agent", type: "upsert", id: value.id, value })),
    );
    cache.setAgentResume(
      SERVER_ID,
      cursor(afterSeq),
      agents.map((value) => value.id),
    );
  }

  it("offers the saved agent cursor only over complete agent rows this build wrote", async () => {
    const storage = new MemoryStorage();
    const writer = createCache(storage);
    const waiting = {
      ...agent("agent-1"),
      pendingPermissions: [
        { id: "permission", provider: "codex" as const, name: "shell", kind: "tool" as const },
      ],
    };
    saveAgents(writer, [waiting], 40);
    await writer.flush();

    const restored = await createCache(storage).readDirectory(SERVER_ID);
    expect(restored.agentResume?.cursor).toEqual(cursor(40));
    expect(restored.agentResume?.agents.get("agent-1")?.pendingPermissions).toHaveLength(1);
    // The painted copy is the lean one, as before a read confirms it.
    expect(restored.agents.get("agent-1")?.pendingPermissions).toEqual([]);

    // An older build rewrites the row in its lean format.
    const key = `${SERVER_ID}:agent:agent-1`;
    const stored = JSON.parse(storage.rows.get(key)!.payload);
    const lean = {
      snapshot: {
        id: "agent-1",
        provider: "codex",
        cwd: stored.snapshot.cwd,
        workspaceId: stored.snapshot.workspaceId,
        model: null,
        thinkingOptionId: null,
        createdAt: stored.snapshot.createdAt,
        updatedAt: stored.snapshot.updatedAt,
        lastUserMessageAt: stored.snapshot.lastUserMessageAt,
        status: "idle",
        capabilities: stored.snapshot.capabilities,
        currentModeId: null,
        availableModes: [],
        pendingPermissions: [],
        persistence: null,
        title: "Cached agent",
        labels: {},
      },
      turn: { phase: "idle" },
      projectPlacement: null,
      lastActivityAt: stored.lastActivityAt,
    };
    storage.rows.set(key, { ...storage.rows.get(key)!, payload: JSON.stringify(lean) });

    const downgraded = await createCache(storage).readDirectory(SERVER_ID);
    expect(downgraded.agents.get("agent-1")?.title).toBe("Cached agent");
    expect(downgraded.agentResume).toBeUndefined();
  });

  it("does not save an agent cursor whose write failed or before its rows", async () => {
    const storage = new MemoryStorage();
    const cache = createCache(storage);
    cache.setAgentResume(SERVER_ID, cursor(40), ["agent-1"]);
    await cache.flush();
    expect((await createCache(storage).readDirectory(SERVER_ID)).agentResume).toBeUndefined();

    storage.nextWriteFailure = new Error("disk busy");
    saveAgents(cache, [agent("agent-1")], 40);
    await cache.flush();
    expect(storage.rows.size).toBe(0);

    await cache.flush();
    expect((await createCache(storage).readDirectory(SERVER_ID)).agentResume?.cursor).toEqual(
      cursor(40),
    );
  });

  it.each([
    {
      queued: "a full refresh",
      // The refresh no longer lists "gone": it was archived on the daemon.
      queue: (cache: ReplicaCache) =>
        cache.replaceDirectoryBaseline(SERVER_ID, withWorkspaces(["kept"], 20)),
      expected: { cursor: cursor(20), workspaces: ["kept"] },
    },
    {
      queued: "the host's removal and pairing again",
      queue: (cache: ReplicaCache) => {
        cache.setHosts([]);
        cache.setHosts([SERVER_ID]);
      },
      expected: { cursor: null, workspaces: [] },
    },
  ])(
    "does not restore a failed write's directory changes over $queued queued while it ran",
    async ({ queue, expected }) => {
      const storage = new MemoryStorage();
      const cache = createCache(storage);
      cache.replaceDirectoryBaseline(SERVER_ID, withWorkspaces(["kept", "gone"], 10));
      await cache.flush();

      // "gone" is renamed; that save fails while something replaces the host's directory.
      cache.commitDirectoryMutations(
        SERVER_ID,
        [{ kind: "workspace", type: "upsert", id: "gone", value: workspace("gone", "renamed") }],
        { workspaces: cursor(11), projects: cursor(11) },
      );
      const gate = deferred();
      storage.applyGate = gate.promise;
      let applying = false;
      storage.onApply = () => {
        applying = true;
      };
      storage.nextWriteFailure = new Error("transaction aborted");
      const first = cache.flush();
      await expect.poll(() => applying).toBe(true);
      queue(cache);
      storage.applyGate = null;
      storage.onApply = null;
      gate.resolve();
      await first;
      await cache.flush();

      const restored = await createCache(storage).readDirectory(SERVER_ID);
      // A stored cursor vouches for exactly the workspaces stored with it.
      expect({
        cursor: restored.checkpoint?.workspaces ?? null,
        workspaces: [...restored.workspaces.keys()].sort(),
      }).toEqual(expected);
    },
  );

  it("drops the agent cursor when another tab changed the rows a stale tab writes over", async () => {
    const storage = new MemoryStorage();
    const tabA = createCache(storage);
    saveAgents(tabA, [agent("agent-1")], 40);
    await tabA.flush();

    // Tab B loads the shared store and writes a newer agent with its own cursor.
    const tabB = createCache(storage);
    expect((await tabB.readDirectory(SERVER_ID)).agentResume?.cursor).toEqual(cursor(40));
    saveAgents(tabB, [agent("agent-1"), agent("agent-2")], 41);
    await tabB.flush();

    // Tab A, whose index predates tab B's write, saves a later cursor over what it knows.
    saveAgents(tabA, [{ ...agent("agent-1"), title: "Tab A" }], 42);
    await tabA.flush();

    const restored = await createCache(storage).readDirectory(SERVER_ID);
    expect(restored.agentResume).toBeUndefined();
    expect([...restored.agents.keys()].sort()).toEqual(["agent-1", "agent-2"]);
  });

  it("keeps no cursor over directory rows another tab deleted", async () => {
    const storage = new MemoryStorage();
    const tabB = createCache(storage);
    tabB.replaceDirectoryBaseline(SERVER_ID, withWorkspaces(["w1", "w2"], 10));
    await tabB.flush();

    // Tab A removes the host, deleting its rows.
    const tabA = createCache(storage);
    tabA.setHosts([]);
    await tabA.flush();

    // Tab B keeps the host live: one workspace changes, its cursor advances, a full refresh lands.
    tabB.commitDirectoryMutations(
      SERVER_ID,
      [{ kind: "workspace", type: "upsert", id: "w2", value: workspace("w2", "w2 renamed") }],
      { workspaces: cursor(11), projects: cursor(11) },
    );
    await tabB.flush();
    tabB.replaceDirectoryBaseline(SERVER_ID, withWorkspaces(["w1", "w2"], 11, "w2"));
    await tabB.flush();

    const restored = await createCache(storage).readDirectory(SERVER_ID);
    expect(restored.checkpoint?.workspaces).toEqual(cursor(11));
    expect([...restored.workspaces.keys()].sort()).toEqual(["w1", "w2"]);
  });

  it("forgets rows written for a host removed while the write was in flight", async () => {
    const storage = new MemoryStorage();
    const cache = createCache(storage);
    cache.replaceDirectoryBaseline(SERVER_ID, withWorkspaces(["w1", "w2"], 10));
    const release = deferred();
    storage.applyGate = release.promise;
    let applying = false;
    storage.onApply = () => {
      applying = true;
    };
    const firstWrite = cache.flush();
    await expect.poll(() => applying).toBe(true);

    // The host is removed while its write is in flight, then paired again.
    cache.setHosts([]);
    storage.applyGate = null;
    release.resolve();
    await firstWrite;
    await cache.flush();
    expect(storage.rows.size).toBe(0);
    cache.setHosts([SERVER_ID]);

    cache.replaceDirectoryBaseline(SERVER_ID, withWorkspaces(["w1", "w2"], 11));
    await cache.flush();

    const restored = await createCache(storage).readDirectory(SERVER_ID);
    expect(restored.checkpoint?.workspaces).toEqual(cursor(11));
    expect([...restored.workspaces.keys()].sort()).toEqual(["w1", "w2"]);
  });

  // Six long workspaces: either host's directory of these fits the budget alone, both do not.
  function bigDirectory(prefix: string, afterSeq = 10) {
    const value = withWorkspaces(
      Array.from({ length: 6 }, (_, index) => `${prefix}${index}`),
      afterSeq,
    );
    for (const [id, entry] of value.workspaces) {
      value.workspaces.set(id, { ...entry, name: "n".repeat(600) });
    }
    return value;
  }

  it.each([
    {
      queued: "a live update",
      queue: (cache: ReplicaCache) =>
        cache.commitDirectoryMutations(
          SERVER_ID,
          [{ kind: "workspace", type: "upsert", id: "b0", value: workspace("b0", "renamed") }],
          { workspaces: cursor(11), projects: cursor(11) },
        ),
      // Only a baseline writes the wiped host's directory again.
      expected: { cursor: null, workspaces: 0 },
    },
    {
      queued: "a full refresh",
      queue: (cache: ReplicaCache) =>
        cache.replaceDirectoryBaseline(SERVER_ID, bigDirectory("b", 20)),
      // The refresh replaces the host whole, so the next write stores it whole.
      expected: { cursor: cursor(21), workspaces: 6 },
    },
  ])(
    "keeps a cursor over a host wiped with $queued queued only with its whole directory",
    async ({ queue, expected }) => {
      const otherServerId = "other-host";
      const sizing = new MemoryStorage();
      const sizer = createCache(sizing);
      sizer.replaceDirectoryBaseline(SERVER_ID, bigDirectory("b"));
      await sizer.flush();
      const maxBytes = Math.floor(storedBytes(sizing) * 1.5);

      const storage = new MemoryStorage();
      const previous = createCache(storage);
      previous.replaceDirectoryBaseline(SERVER_ID, bigDirectory("b"));
      await previous.flush();

      // After a reload, the first write (another host's baseline) loads the index and wipes the
      // cached host, which it does not touch; a change for the cached host arrives meanwhile.
      const cache = new ReplicaCache(storage, { ...noLegacyCleanup, maxBytes });
      cache.setHosts([otherServerId, SERVER_ID]);
      const releaseIndex = deferred();
      storage.readAllGate = releaseIndex.promise;
      let loading = false;
      storage.onReadAll = () => {
        loading = true;
      };
      cache.replaceDirectoryBaseline(otherServerId, bigDirectory("a"));
      const first = cache.flush();
      await expect.poll(() => loading).toBe(true);
      queue(cache);
      storage.readAllGate = null;
      releaseIndex.resolve();
      await first;
      await cache.flush();
      // A later workspace change arrives with its cursor, as the directory sync sends it.
      cache.commitDirectoryMutations(
        SERVER_ID,
        [{ kind: "workspace", type: "upsert", id: "b0", value: workspace("b0", "renamed") }],
        { workspaces: cursor(21), projects: cursor(21) },
      );
      await cache.flush();

      const restored = await createCache(storage).readDirectory(SERVER_ID);
      expect({
        cursor: restored.checkpoint?.workspaces ?? null,
        workspaces: restored.workspaces.size,
      }).toEqual(expected);
    },
  );

  it("never stores a cursor with agent rows older than it", async () => {
    const storage = new MemoryStorage();
    const cache = createCache(storage);
    cache.commitDirectoryMutations(SERVER_ID, [
      { kind: "agent", type: "upsert", id: "agent-1", value: agent("agent-1") },
    ]);
    cache.setAgentResume(SERVER_ID, cursor(40), ["agent-1"]);
    await cache.flush();

    // An unrelated directory write starts; it pauses on its record check.
    const unrelated = workspace("workspace-1");
    cache.commitDirectoryMutations(SERVER_ID, [
      { kind: "workspace", type: "upsert", id: unrelated.id, value: unrelated },
    ]);
    const gate = deferred();
    storage.readGate = gate.promise;
    let reading = false;
    storage.onRead = () => {
      reading = true;
    };
    const first = cache.flush();
    await expect.poll(() => reading).toBe(true);

    // A read completes meanwhile: agent-1 changed before seq 41, and the cursor moves to 41.
    cache.commitDirectoryMutations(SERVER_ID, [
      {
        kind: "agent",
        type: "upsert",
        id: "agent-1",
        value: { ...agent("agent-1"), title: "Renamed before seq 41" },
      },
    ]);
    cache.setAgentResume(SERVER_ID, cursor(41), ["agent-1"]);
    storage.readGate = null;
    storage.onRead = null;
    gate.resolve();
    await first;

    // The page closes before the next write. A reload resumes from what is stored: the cursor
    // written with the stored rows, so the rename is read again.
    const restored = await createCache(storage).readDirectory(SERVER_ID);
    expect(restored.agentResume?.agents.get("agent-1")?.title).toBe("Cached agent");
    expect(restored.agentResume?.cursor).toEqual(cursor(40));
  });

  async function bigDirectoryBudget(): Promise<number> {
    const sizing = new MemoryStorage();
    const sizer = createCache(sizing);
    sizer.replaceDirectoryBaseline(SERVER_ID, bigDirectory("b"));
    await sizer.flush();
    return Math.floor(storedBytes(sizing) * 1.5);
  }

  // A full refresh to seq 20, saved as the directory sync saves it.
  function refreshTo20(cache: ReplicaCache): void {
    cache.replaceDirectoryBaseline(SERVER_ID, bigDirectory("b", 20));
    cache.setAgentResume(SERVER_ID, cursor(20), ["agent-1"]);
  }

  async function storeBigDirectory(cache: ReplicaCache): Promise<void> {
    cache.replaceDirectoryBaseline(SERVER_ID, bigDirectory("b"));
    cache.setAgentResume(SERVER_ID, cursor(10), ["agent-1"]);
    await cache.flush();
  }

  it.each([
    {
      refresh: "waits for a host wiped for space",
      arrange: async (storage: MemoryStorage) => {
        const maxBytes = await bigDirectoryBudget();
        await storeBigDirectory(createCache(storage));
        // After a reload, the first write (another host's baseline) loads the index and wipes
        // the cached host; the cached host's refresh completes meanwhile.
        const cache = new ReplicaCache(storage, { ...noLegacyCleanup, maxBytes });
        cache.setHosts(["other-host", SERVER_ID]);
        const releaseIndex = deferred();
        storage.readAllGate = releaseIndex.promise;
        let loading = false;
        storage.onReadAll = () => {
          loading = true;
        };
        cache.replaceDirectoryBaseline("other-host", bigDirectory("a"));
        const first = cache.flush();
        await expect.poll(() => loading).toBe(true);
        refreshTo20(cache);
        storage.readAllGate = null;
        releaseIndex.resolve();
        await first;
        return { cache, finish: async () => undefined };
      },
    },
    {
      refresh: "waits for a host another tab changed",
      arrange: async (storage: MemoryStorage) => {
        const cache = createCache(storage);
        await storeBigDirectory(cache);
        const other = createCache(storage);
        other.commitDirectoryMutations(SERVER_ID, [
          { kind: "workspace", type: "upsert", id: "b0", value: workspace("b0", "other tab") },
        ]);
        await other.flush();
        // This tab's next write finds the other tab's change on its record check, which the
        // refresh overlaps.
        cache.commitDirectoryMutations(SERVER_ID, [
          { kind: "workspace", type: "upsert", id: "b1", value: workspace("b1", "this tab") },
        ]);
        const gate = deferred();
        storage.readGate = gate.promise;
        let reading = false;
        storage.onRead = () => {
          reading = true;
        };
        const first = cache.flush();
        await expect.poll(() => reading).toBe(true);
        refreshTo20(cache);
        storage.readGate = null;
        storage.onRead = null;
        gate.resolve();
        await first;
        return { cache, finish: async () => undefined };
      },
    },
    {
      refresh: "is written for a host no record vouched for at load",
      arrange: async (storage: MemoryStorage) => {
        await storeBigDirectory(createCache(storage));
        // An older build rewrote a row, so the stored record no longer matches.
        const key = `${SERVER_ID}:workspace:b0`;
        const row = storage.rows.get(key);
        if (!row) throw new Error("workspace row was not written");
        storage.rows.set(key, { ...row, payload: row.payload.replace("nnn", "mmm") });
        // After a reload, the refresh is the first write and is being applied.
        const cache = createCache(storage);
        refreshTo20(cache);
        const gate = deferred();
        storage.applyGate = gate.promise;
        let applying = false;
        storage.onApply = () => {
          applying = true;
        };
        const first = cache.flush();
        await expect.poll(() => applying).toBe(true);
        return {
          cache,
          finish: async () => {
            storage.applyGate = null;
            storage.onApply = null;
            gate.resolve();
            await first;
          },
        };
      },
    },
    {
      refresh: "is wiped for space by its write, which then fails",
      arrange: async (storage: MemoryStorage) => {
        const maxBytes = await bigDirectoryBudget();
        await storeBigDirectory(createCache(storage));
        // After a reload, the refresh and another host's go in one write, which loads the index.
        const cache = new ReplicaCache(storage, { ...noLegacyCleanup, maxBytes });
        cache.setHosts([SERVER_ID, "other-host"]);
        refreshTo20(cache);
        cache.replaceDirectoryBaseline("other-host", bigDirectory("a"));
        const releaseIndex = deferred();
        storage.readAllGate = releaseIndex.promise;
        let loading = false;
        storage.onReadAll = () => {
          loading = true;
        };
        storage.nextWriteFailure = new Error("transaction aborted");
        const first = cache.flush();
        await expect.poll(() => loading).toBe(true);
        return {
          cache,
          finish: async () => {
            storage.readAllGate = null;
            releaseIndex.resolve();
            await first;
            // The other host is removed before the retry, so the refresh then fits.
            cache.setHosts([SERVER_ID]);
          },
        };
      },
    },
  ])(
    "stores an agent read that completes while a full refresh $refresh with the cursor it moved",
    async ({ arrange }) => {
      const storage = new MemoryStorage();
      const { cache, finish } = await arrange(storage);
      // The read to seq 21 renamed agent-1.
      saveAgents(cache, [{ ...agent("agent-1"), title: "21" }], 21);
      await finish();
      await cache.flush();

      const restored = await createCache(storage).readDirectory(SERVER_ID);
      expect({
        cursor: restored.agentResume?.cursor,
        title: restored.agentResume?.agents.get("agent-1")?.title,
      }).toEqual({ cursor: cursor(21), title: "21" });
    },
  );
});

describe("timeline eviction", () => {
  // Each chat's one item was last active at the given minute.
  const chat = (agentId: string, fill: string, minute: number, endSeq = 12) =>
    timelineAt(`2026-07-18T08:${String(minute).padStart(2, "0")}:00.000Z`, {
      ...timeline(fill.repeat(2_000)),
      agentId,
      items: [
        { ...timelineItem(fill.repeat(2_000)), timelineCursor: { epoch: "epoch-1", seq: endSeq } },
      ],
      range: { epoch: "epoch-1", startSeq: 1, endSeq },
    });

  /** A budget that holds two of these chats and not three. */
  async function twoChatBudget(): Promise<number> {
    const sizing = new MemoryStorage();
    const sizer = createCache(sizing);
    sizer.commitTimeline(SERVER_ID, "sizing", chat("sizing", "s", 0));
    await sizer.flush();
    const one = storedBytes(sizing);
    return one * 2 + Math.floor(one / 2);
  }

  it("evicts the least recently active chat in session and after a reload alike", async () => {
    const maxBytes = await twoChatBudget();
    const build = async () => {
      const storage = new MemoryStorage();
      const cache = createCache(storage, maxBytes);
      cache.commitTimeline(SERVER_ID, "zeta", chat("zeta", "z", 1));
      await cache.flush();
      cache.commitTimeline(SERVER_ID, "alpha", chat("alpha", "a", 2));
      await cache.flush();
      // zeta is committed again unchanged: that refresh does not change its rank.
      cache.commitTimeline(SERVER_ID, "zeta", chat("zeta", "z", 1));
      await cache.flush();
      return { storage, cache };
    };

    const inSession = await build();
    inSession.cache.commitTimeline(SERVER_ID, "opened", chat("opened", "o", 3));
    await inSession.cache.flush();

    // IndexedDB returns rows in key order, not write order.
    const written = (await build()).storage;
    const storage = new MemoryStorage();
    for (const [key, row] of [...written.rows].sort(([left], [right]) => (left < right ? -1 : 1))) {
      storage.rows.set(key, row);
    }
    const reloaded = createCache(storage, maxBytes);
    reloaded.commitTimeline(SERVER_ID, "opened", chat("opened", "o", 3));
    await reloaded.flush();

    for (const cache of [inSession.cache, reloaded]) {
      expect(await cache.readTimeline(SERVER_ID, "zeta")).toBeUndefined();
      expect(await cache.readTimeline(SERVER_ID, "alpha")).toEqual(chat("alpha", "a", 2));
    }
  });

  it("does not evict the timeline a read is waiting for", async () => {
    const maxBytes = await twoChatBudget();
    const storage = new MemoryStorage();
    const cache = createCache(storage, maxBytes);
    cache.commitTimeline(SERVER_ID, "reopened", chat("reopened", "x", 1));
    await cache.flush();
    cache.commitTimeline(SERVER_ID, "other", chat("other", "y", 2));
    await cache.flush();
    // A live chat's write is still waiting when the oldest chat is read; the read flushes it.
    cache.commitTimeline(SERVER_ID, "live", chat("live", "z", 3));

    expect(await cache.readTimeline(SERVER_ID, "reopened")).toEqual(chat("reopened", "x", 1));
    expect(await cache.readTimeline(SERVER_ID, "other")).toBeUndefined();
  });

  it("does not evict the timeline a read is waiting for ahead of chats held in memory", async () => {
    const maxBytes = await twoChatBudget();
    const storage = new MemoryStorage();
    const cache = createCache(storage, maxBytes);
    // The viewer holds "other" and "live" in memory; the user now opens "reopened" from the cache.
    cache.trackTimelinesInUse(SERVER_ID, () => ["other", "live"]);
    cache.commitTimeline(SERVER_ID, "reopened", chat("reopened", "x", 1));
    await cache.flush();
    cache.commitTimeline(SERVER_ID, "other", chat("other", "y", 2));
    await cache.flush();
    cache.commitTimeline(SERVER_ID, "live", chat("live", "z", 3));

    expect(await cache.readTimeline(SERVER_ID, "reopened")).toEqual(chat("reopened", "x", 1));
  });

  it("leaves a chat another tab evicted missing until it changes, within the budget", async () => {
    const maxBytes = await twoChatBudget();
    const storage = new MemoryStorage();
    const seed = createCache(storage);
    seed.commitTimeline(SERVER_ID, "agent-1", chat("agent-1", "a", 2));
    seed.commitTimeline(SERVER_ID, "agent-2", chat("agent-2", "b", 1));
    await seed.flush();

    const tabA = createCache(storage, maxBytes);
    const tabB = createCache(storage, maxBytes);
    tabA.commitTimeline(SERVER_ID, "agent-1", chat("agent-1", "a", 2));
    await tabA.flush();
    const fresh = chat("agent-2", "B", 4, 20);
    tabB.commitTimeline(SERVER_ID, "agent-2", fresh);
    await tabB.flush();
    // Tab A's index still has agent-2 as last active at minute 1, so its third chat evicts it.
    tabA.commitTimeline(SERVER_ID, "agent-3", chat("agent-3", "c", 3));
    await tabA.flush();
    expect(storedBytes(storage)).toBeLessThanOrEqual(maxBytes);

    // Both tabs keep committing what they already think is stored: neither writes it again.
    for (let round = 0; round < 2; round += 1) {
      tabB.commitTimeline(SERVER_ID, "agent-2", fresh);
      await tabB.flush();
      tabA.commitTimeline(SERVER_ID, "agent-3", chat("agent-3", "c", 3));
      await tabA.flush();
    }
    expect(await createCache(storage).readTimeline(SERVER_ID, "agent-2")).toBeUndefined();
    expect(storedBytes(storage)).toBeLessThanOrEqual(maxBytes);

    // A changed history is written again.
    const newer = chat("agent-2", "B", 5, 21);
    tabB.commitTimeline(SERVER_ID, "agent-2", newer);
    await tabB.flush();
    expect(await createCache(storage).readTimeline(SERVER_ID, "agent-2")).toEqual(newer);
  });

  it("stores chats with only the fields an older build's strict schema accepts", async () => {
    // An older build open in another tab deletes a stored chat with any extra field.
    const storage = new MemoryStorage();
    const cache = createCache(storage);
    cache.commitTimeline(SERVER_ID, "agent-1", chat("agent-1", "a", 1));
    await cache.flush();

    const row = [...storage.rows.values()].find((stored) => stored.kind === "timeline");
    expect(Object.keys(JSON.parse(row?.payload ?? "{}")).sort()).toEqual([
      "agentId",
      "hasOlder",
      "items",
      "range",
    ]);
  });
});

describe("agent cursor", () => {
  const cursor = (afterSeq: number) => ({ generation: "g", afterSeq });
  it("stores rows and cursor together when a failed save is retried after a newer read", async () => {
    const storage = new MemoryStorage();
    const cache = createCache(storage);
    cache.commitDirectoryMutations(SERVER_ID, [
      { kind: "agent", type: "upsert", id: "agent-1", value: agent("agent-1") },
    ]);
    cache.setAgentResume(SERVER_ID, cursor(40), ["agent-1"]);
    await cache.flush();

    // Read to 41 renames agent-1; its save fails while a read to 42 adds agent-2.
    cache.commitDirectoryMutations(SERVER_ID, [
      { kind: "agent", type: "upsert", id: "agent-1", value: { ...agent("agent-1"), title: "41" } },
    ]);
    cache.setAgentResume(SERVER_ID, cursor(41), ["agent-1"]);
    const gate = deferred();
    storage.applyGate = gate.promise;
    let applying = false;
    storage.onApply = () => {
      applying = true;
    };
    storage.nextWriteFailure = new Error("quota");
    const first = cache.flush();
    await expect.poll(() => applying).toBe(true);
    cache.commitDirectoryMutations(SERVER_ID, [
      { kind: "agent", type: "upsert", id: "agent-2", value: { ...agent("agent-2"), title: "42" } },
    ]);
    cache.setAgentResume(SERVER_ID, cursor(42), ["agent-1", "agent-2"]);
    storage.applyGate = null;
    storage.onApply = null;
    gate.resolve();
    await first;
    // Close before the retry: the store still has cursor 40 with the cursor-40 rows.
    const closed = await createCache(storage).readDirectory(SERVER_ID);
    expect(closed.agentResume?.cursor).toEqual(cursor(40));
    expect(closed.agentResume?.agents.get("agent-1")?.title).toBe("Cached agent");

    await cache.flush();
    const restored = await createCache(storage).readDirectory(SERVER_ID);
    expect(restored.agentResume?.cursor).toEqual(cursor(42));
    expect(restored.agentResume?.agents.get("agent-1")?.title).toBe("41");
    expect(restored.agentResume?.agents.get("agent-2")?.title).toBe("42");
  });
});

describe("timeline recency", () => {
  const at = (minute: number) => `2026-07-18T08:${String(minute).padStart(2, "0")}:00.000Z`;
  const chat = (agentId: string, fill: string, minute: number, extra: StreamItem[] = []) => {
    const items: StreamItem[] = [
      {
        ...timelineItem(fill.repeat(2_000)),
        id: `${agentId}-m`,
        timestamp: new Date(at(minute)),
        timelineCursor: { epoch: "epoch-1", seq: 12 },
      },
      ...extra,
    ];
    return { agentId, items, range: null, hasOlder: false };
  };
  // A finished MCP tool call whose structured output holds an event record.
  const toolCall = (minute: number, output: unknown): StreamItem => ({
    kind: "tool_call",
    id: "call-1",
    timestamp: new Date(at(minute)),
    timelineCursor: { epoch: "epoch-1", seq: 13 },
    payload: {
      source: "agent",
      data: {
        provider: "codex",
        callId: "call-1",
        name: "calendar.list",
        status: "completed",
        error: null,
        detail: { type: "unknown", input: { q: "next" }, output },
      },
    },
  });
  const pluginItem = (minute: number, data: unknown): StreamItem =>
    ({
      kind: "plugin",
      id: "reports/r/1",
      pluginId: "reports",
      pluginItemId: "r/1",
      itemKind: "report",
      version: 1,
      data,
      timestamp: new Date(at(minute)),
      timelineCursor: { epoch: "epoch-1", seq: 13 },
    }) as StreamItem;

  async function twoChatBudget(): Promise<number> {
    const sizing = new MemoryStorage();
    const sizer = createCache(sizing);
    sizer.commitTimeline(SERVER_ID, "sizing", chat("sizing", "s", 0, [toolCall(0, { q: 1 })]));
    await sizer.flush();
    const one = storedBytes(sizing);
    return one * 2 + Math.floor(one / 2);
  }

  async function survivors(idleExtra: StreamItem[]): Promise<string[]> {
    const maxBytes = await twoChatBudget();
    const storage = new MemoryStorage();
    const cache = createCache(storage, maxBytes);
    // idle: last active at minute 1. busy: minute 2. newest: minute 3. Expected: idle evicted.
    cache.commitTimeline(SERVER_ID, "idle", chat("idle", "i", 1, idleExtra));
    await cache.flush();
    cache.commitTimeline(SERVER_ID, "busy", chat("busy", "b", 2, [toolCall(2, { ok: true })]));
    await cache.flush();
    cache.commitTimeline(SERVER_ID, "newest", chat("newest", "n", 3, [toolCall(3, { ok: 1 })]));
    await cache.flush();
    const kept: string[] = [];
    for (const id of ["idle", "busy", "newest"]) {
      if (await cache.readTimeline(SERVER_ID, id)) kept.push(id);
    }
    return kept;
  }

  it("ranks by the chat's own newest item, not a timestamp inside tool output", async () => {
    const output = { events: [{ timestamp: "2099-01-01T00:00:00.000Z", kind: "meeting" }] };
    expect(await survivors([toolCall(1, output)])).toEqual(["busy", "newest"]);
  });

  it("ranks by the chat's own newest item, not a timestamp inside plugin data", async () => {
    const data = { last: { timestamp: "2099-01-01T00:00:00.000Z", kind: "deploy" } };
    expect(await survivors([pluginItem(1, data)])).toEqual(["busy", "newest"]);
  });

  it("an old timestamp inside the busy chat's tool output does not make it evict first", async () => {
    const maxBytes = await twoChatBudget();
    const storage = new MemoryStorage();
    const cache = createCache(storage, maxBytes);
    cache.commitTimeline(SERVER_ID, "idle", chat("idle", "i", 1, [toolCall(1, { a: 1 })]));
    await cache.flush();
    const old = { timestamp: "2001-01-01T00:00:00.000Z", kind: "commit" };
    cache.commitTimeline(SERVER_ID, "busy", chat("busy", "b", 5, [toolCall(5, old)]));
    await cache.flush();
    cache.commitTimeline(SERVER_ID, "newest", chat("newest", "n", 6, [toolCall(6, { a: 2 })]));
    await cache.flush();
    expect(await cache.readTimeline(SERVER_ID, "busy")).toBeDefined();
    expect(await cache.readTimeline(SERVER_ID, "idle")).toBeUndefined();
  });

  it("without a nested timestamp the idle chat is evicted", async () => {
    expect(await survivors([toolCall(1, { ok: true })])).toEqual(["busy", "newest"]);
  });

  it("text that merely quotes a timestamp cannot fool the rank (escaped)", async () => {
    const quoted: StreamItem = {
      ...timelineItem('{"timestamp":"2099-01-01T00:00:00.000Z","kind":"x"}'),
      id: "q",
      timestamp: new Date(at(1)),
      timelineCursor: { epoch: "epoch-1", seq: 13 },
    };
    expect(await survivors([quoted])).toEqual(["busy", "newest"]);
  });

  it("ranks a reloaded row by its own newest item, as the write did", async () => {
    const maxBytes = await twoChatBudget();
    const storage = new MemoryStorage();
    const writer = createCache(storage, maxBytes);
    const output = { events: [{ timestamp: "2099-01-01T00:00:00.000Z", kind: "meeting" }] };
    writer.commitTimeline(SERVER_ID, "idle", chat("idle", "i", 1, [toolCall(1, output)]));
    writer.commitTimeline(SERVER_ID, "busy", chat("busy", "b", 2, [toolCall(2, { ok: true })]));
    await writer.flush();
    const reloaded = createCache(storage, maxBytes);
    reloaded.commitTimeline(SERVER_ID, "newest", chat("newest", "n", 3, [toolCall(3, { ok: 1 })]));
    await reloaded.flush();
    expect(await reloaded.readTimeline(SERVER_ID, "idle")).toBeUndefined();
    expect(await reloaded.readTimeline(SERVER_ID, "busy")).toBeDefined();
  });

  it("keeps a chat in use through the write that commits it and evicts an older idle chat", async () => {
    const maxBytes = await twoChatBudget();
    const storage = new MemoryStorage();
    const cache = createCache(storage, maxBytes);
    cache.trackTimelinesInUse(SERVER_ID, () => ["opened"]);
    cache.commitTimeline(SERVER_ID, "a", chat("a", "a", 10, [toolCall(10, { a: 1 })]));
    cache.commitTimeline(SERVER_ID, "b", chat("b", "b", 11, [toolCall(11, { a: 1 })]));
    await cache.flush();
    // The user opens a chat last active long ago; it is fetched from the daemon and committed.
    cache.commitTimeline(SERVER_ID, "opened", chat("opened", "o", 1, [toolCall(1, { a: 1 })]));
    await cache.flush();
    expect(await cache.readTimeline(SERVER_ID, "opened")).toBeDefined();
    expect(await cache.readTimeline(SERVER_ID, "a")).toBeUndefined();
    expect(await cache.readTimeline(SERVER_ID, "b")).toBeDefined();
  });
});
