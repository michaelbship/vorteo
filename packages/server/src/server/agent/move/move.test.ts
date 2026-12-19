import { expect, test } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { createGitHubService } from "../../../services/github-service.js";
import type { ForgeService } from "../../../services/forge-service.js";
import type { WorkspaceGitService } from "../../workspace-git-service.js";
import { createNoopWorkspaceGitService } from "../../test-utils/workspace-git-service-stub.js";
import {
  createWorkspaceLifecycleLock,
  type WorkspaceLifecycleLock,
} from "../../workspace-lifecycle/lock.js";
import { archiveByScope, archiveWorkspaceContents } from "../../workspace-archive-service.js";
import {
  createPersistedWorkspaceRecord,
  type PersistedWorkspaceRecord,
} from "../../workspace-registry.js";
import { AgentManager, type AgentMovedEvent } from "../agent-manager.js";
import { ProviderSnapshotManager } from "../provider-snapshot-manager.js";
import { createPaseoToolCatalog } from "../tools/paseo-tools.js";
import { AgentStorage } from "../agent-storage.js";
import type {
  AgentCapabilityFlags,
  AgentClient,
  AgentPersistenceHandle,
  AgentProvider,
  AgentSession,
  AgentSessionConfig,
  AgentStreamEvent,
  ProviderCatalog,
} from "../agent-sdk-types.js";
import { moveAgentCommand } from "./command.js";
import { assertNoReservedLabels } from "../lead-launch/fence.js";
import { MOVED_AT_LABEL, MOVED_BY_LABEL, MOVED_FROM_WORKSPACE_LABEL } from "./history.js";
import { AgentMoveRefusal } from "./refusal.js";

const MOVED_AT = "2026-12-08T20:00:00.000Z";

const CAPABILITIES: AgentCapabilityFlags = {
  supportsStreaming: false,
  supportsSessionPersistence: true,
  supportsDynamicModes: false,
  supportsMcpServers: false,
  supportsReasoningStream: false,
  supportsToolInvocations: false,
};

/** Keeps a turn open until the test completes it, and records its folder as real providers do. */
class FakeSession implements AgentSession {
  private readonly listeners = new Set<(event: AgentStreamEvent) => void>();
  private turnId: string | undefined;

  constructor(
    readonly provider: AgentProvider,
    readonly capabilities: AgentCapabilityFlags,
    readonly id: string,
    private readonly cwd: string,
  ) {}

  async run() {
    return { sessionId: this.id, finalText: "", timeline: [] };
  }

  async startTurn() {
    this.turnId = randomUUID();
    for (const listener of this.listeners)
      listener({ type: "turn_started", provider: this.provider, turnId: this.turnId });
    return { turnId: this.turnId };
  }

  completeTurn(): void {
    if (!this.turnId) return;
    for (const listener of this.listeners)
      listener({ type: "turn_completed", provider: this.provider, turnId: this.turnId });
    this.turnId = undefined;
  }

  subscribe(listener: (event: AgentStreamEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async *streamHistory(): AsyncGenerator<AgentStreamEvent> {}

  async getRuntimeInfo() {
    return { provider: this.provider, sessionId: this.id, model: null, modeId: null };
  }

  async getAvailableModes() {
    return [];
  }

  async getCurrentMode() {
    return null;
  }

  async setMode(): Promise<void> {}

  getPendingPermissions() {
    return [];
  }

  async respondToPermission(): Promise<void> {}

  describePersistence(): AgentPersistenceHandle {
    return { provider: this.provider, sessionId: this.id, metadata: { cwd: this.cwd } };
  }

  async interrupt(): Promise<void> {}

  async close(): Promise<void> {}
}

interface RecordedResume {
  sessionId: string;
  cwd: string | undefined;
}

class FakeClient implements AgentClient {
  readonly capabilities = CAPABILITIES;
  readonly sessions: FakeSession[] = [];
  readonly resumed: RecordedResume[] = [];

  constructor(readonly provider: AgentProvider) {}

  async isAvailable() {
    return true;
  }

  async fetchCatalog(): Promise<ProviderCatalog> {
    return { models: [], modes: [] };
  }

  async createSession(config: AgentSessionConfig): Promise<AgentSession> {
    return this.open(randomUUID(), config.cwd);
  }

  async resumeSession(
    handle: AgentPersistenceHandle,
    overrides?: Partial<AgentSessionConfig>,
  ): Promise<AgentSession> {
    this.resumed.push({ sessionId: handle.sessionId, cwd: overrides?.cwd });
    return this.open(handle.sessionId, overrides?.cwd ?? "");
  }

  private open(sessionId: string, cwd: string): FakeSession {
    const session = new FakeSession(this.provider, this.capabilities, sessionId, cwd);
    this.sessions.push(session);
    return session;
  }
}

/** Fails to read one thread's record, as a damaged file would. */
class TestStorage extends AgentStorage {
  unreadableId: string | null = null;
  unwritableId: string | null = null;

  override async get(agentId: string) {
    if (agentId === this.unreadableId) throw new Error("record unreadable");
    return super.get(agentId);
  }

  override async applySnapshot(...args: Parameters<AgentStorage["applySnapshot"]>) {
    if (args[0].id === this.unwritableId) throw new Error("record unwritable");
    return super.applySnapshot(...args);
  }
}

class FakeWorkspaces {
  private readonly records = new Map<string, PersistedWorkspaceRecord>();

  add(record: PersistedWorkspaceRecord): void {
    this.records.set(record.workspaceId, record);
  }

  async get(workspaceId: string): Promise<PersistedWorkspaceRecord | null> {
    return this.records.get(workspaceId) ?? null;
  }
}

function workspace(
  workspaceId: string,
  cwd: string,
  extra: Partial<PersistedWorkspaceRecord> = {},
): PersistedWorkspaceRecord {
  const record = createPersistedWorkspaceRecord({
    workspaceId,
    projectId: "project-one",
    cwd,
    kind: "directory",
    displayName: workspaceId,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  });
  return { ...record, ...extra };
}

async function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agent-move-")));
  const alpha = join(root, "alpha");
  const beta = join(root, "beta");
  mkdirSync(alpha);
  mkdirSync(beta);
  const logger = createTestLogger();
  const storage = new TestStorage(join(root, "agents"), logger);
  await storage.initialize();
  const codex = new FakeClient("codex");
  const manager = new AgentManager({ clients: { codex }, registry: storage, logger });
  const moves: AgentMovedEvent[] = [];
  manager.onAgentMoved((event) => moves.push(event));
  const workspaces = new FakeWorkspaces();
  const workspaceLock = createWorkspaceLifecycleLock();
  workspaces.add(workspace("ws-alpha", alpha));
  workspaces.add(workspace("ws-alpha-twin", alpha));
  workspaces.add(workspace("ws-alpha-elsewhere", alpha, { projectId: "project-two" }));
  workspaces.add(workspace("ws-beta", beta));
  const artifactMoves: string[] = [];
  // What the artifact step does on its next calls; it moves two versions when nothing is queued.
  const artifactSteps: Array<Error | { moved: number; stayed: number }> = [];
  const dependencies = {
    agentManager: manager,
    agentStorage: storage,
    workspaceRegistry: workspaces,
    workspaceLock,
    artifacts: {
      moveThread: async (agentId: string, workspaceId: string) => {
        artifactMoves.push(`${agentId} to ${workspaceId}`);
        const step = artifactSteps.shift() ?? { moved: 2, stayed: 0 };
        if (step instanceof Error) throw step;
        return step;
      },
    },
    now: () => new Date(MOVED_AT),
  };
  async function createIn(workspaceId: string) {
    const agent = await manager.createAgent({ provider: "codex", cwd: alpha }, undefined, {
      workspaceId,
      labels: { [PARENT_AGENT_ID_LABEL]: "supervisor-thread" },
    });
    await manager.flush();
    return agent;
  }
  return {
    alpha,
    beta,
    storage,
    codex,
    manager,
    workspaces,
    dependencies,
    artifactMoves,
    artifactSteps,
    moves,
    logger,
    createIn,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

const OWNER = { kind: "owner" } as const;

async function refusalCode(move: Promise<unknown>): Promise<string> {
  const error = await move.then(
    () => null,
    (caught: unknown) => caught,
  );
  if (!(error instanceof AgentMoveRefusal)) throw new Error(`Expected a refusal, got ${error}`);
  return error.code;
}

test("a thread moves to another workspace on its folder while its turn runs", async () => {
  const { alpha, storage, codex, manager, dependencies, artifactMoves, moves, createIn, cleanup } =
    await fixture();
  let run: Promise<unknown> | undefined;
  try {
    const agent = await createIn("ws-alpha");
    run = manager.runAgent(agent.id, "Keep running until the fixture completes the turn");
    await manager.waitForAgentRunStart(agent.id);

    const result = await moveAgentCommand(dependencies, {
      agentId: agent.id,
      workspaceId: "ws-alpha-twin",
      requester: OWNER,
    });

    expect(result).toEqual({
      agentId: agent.id,
      from: { workspaceId: "ws-alpha", cwd: alpha },
      to: { workspaceId: "ws-alpha-twin", cwd: alpha },
      artifacts: { moved: 2, stayed: 0 },
    });
    expect(artifactMoves).toEqual([`${agent.id} to ws-alpha-twin`]);
    expect(moves).toEqual([
      {
        agentId: agent.id,
        fromWorkspaceId: "ws-alpha",
        toWorkspaceId: "ws-alpha-twin",
        stored: null,
      },
    ]);
    expect({ sessions: codex.sessions.length, resumed: codex.resumed }).toEqual({
      sessions: 1,
      resumed: [],
    });
    expect(manager.hasInFlightRun(agent.id)).toBe(true);
    expect(manager.getAgent(agent.id)?.workspaceId).toBe("ws-alpha-twin");
    for (const session of codex.sessions) session.completeTurn();
    await run;
    await manager.flush();
    const record = await storage.get(agent.id);
    expect({
      cwd: record?.cwd,
      workspaceId: record?.workspaceId,
      persistence: record?.persistence,
      labels: record?.labels,
    }).toEqual({
      cwd: alpha,
      workspaceId: "ws-alpha-twin",
      persistence: agent.persistence,
      labels: {
        [PARENT_AGENT_ID_LABEL]: "supervisor-thread",
        [MOVED_FROM_WORKSPACE_LABEL]: "ws-alpha",
        [MOVED_AT_LABEL]: MOVED_AT,
      },
    });
  } finally {
    for (const session of codex.sessions) session.completeTurn();
    await run;
    cleanup();
  }
});

test("a thread that is not loaded moves by its stored record, and records the thread that asked", async () => {
  const { storage, codex, manager, dependencies, moves, createIn, cleanup } = await fixture();
  try {
    const agent = await createIn("ws-alpha");
    const coordinator = await createIn("ws-alpha");
    await manager.closeAgent(agent.id);
    await manager.flush();
    const before = await storage.get(agent.id);

    await moveAgentCommand(dependencies, {
      agentId: agent.id,
      workspaceId: "ws-alpha-twin",
      requester: { kind: "agent", agentId: coordinator.id },
    });

    expect(codex.resumed).toEqual([]);
    const record = await storage.get(agent.id);
    expect(record).toEqual({
      ...before,
      workspaceId: "ws-alpha-twin",
      labels: {
        ...before?.labels,
        [MOVED_FROM_WORKSPACE_LABEL]: "ws-alpha",
        [MOVED_AT_LABEL]: MOVED_AT,
        [MOVED_BY_LABEL]: coordinator.id,
      },
      updatedAt: record?.updatedAt,
    });
    expect(moves).toEqual([
      {
        agentId: agent.id,
        fromWorkspaceId: "ws-alpha",
        toWorkspaceId: "ws-alpha-twin",
        stored: record,
      },
    ]);
  } finally {
    cleanup();
  }
});

test("archiving the workspace a thread left does not archive the thread", async () => {
  const { storage, manager, dependencies, createIn, cleanup } = await fixture();
  try {
    const moved = await createIn("ws-alpha");
    const stays = await createIn("ws-alpha");
    await moveAgentCommand(dependencies, {
      agentId: moved.id,
      workspaceId: "ws-alpha-twin",
      requester: OWNER,
    });
    await manager.flush();

    const archived = await archiveWorkspaceContents(
      { agentManager: manager, agentStorage: storage, killTerminalsForWorkspace: async () => {} },
      "ws-alpha",
    );
    await manager.flush();

    expect([...archived]).toEqual([stays.id]);
    expect((await storage.get(moved.id))?.archivedAt ?? null).toBeNull();
    expect(manager.getAgent(moved.id)?.workspaceId).toBe("ws-alpha-twin");
  } finally {
    cleanup();
  }
});

test("regroup then archive: an emptied checkout workspace goes, and nothing it shared is touched", async () => {
  const { alpha, storage, codex, manager, workspaces, dependencies, createIn, cleanup } =
    await fixture();
  let run: Promise<unknown> | undefined;
  try {
    writeFileSync(join(alpha, "notes.txt"), "uncommitted work");
    const working = await createIn("ws-alpha");
    const idle = await createIn("ws-alpha");
    const neighbour = await createIn("ws-alpha-elsewhere");
    run = manager.runAgent(working.id, "Keep running until the fixture completes the turn");
    await manager.waitForAgentRunStart(working.id);
    for (const agent of [working, idle])
      await moveAgentCommand(dependencies, {
        agentId: agent.id,
        workspaceId: "ws-alpha-twin",
        requester: OWNER,
      });
    const active = new Set(["ws-alpha", "ws-alpha-twin", "ws-alpha-elsewhere"]);
    const terminalsStoppedFor: string[] = [];

    const result = await archiveByScope(
      {
        github: { invalidate: () => {} } as unknown as ForgeService,
        workspaceGitService: {
          getSnapshot: async () => null,
          invalidateWorktrees: () => {},
        } as unknown as Pick<WorkspaceGitService, "getSnapshot" | "invalidateWorktrees">,
        agentManager: manager,
        agentStorage: storage,
        findWorkspaceIdForCwd: async () => null,
        getWorkspace: (workspaceId) => workspaces.get(workspaceId),
        listActiveWorkspaces: async () => {
          const records = await Promise.all([...active].map((id) => workspaces.get(id)));
          return records.filter((record) => record !== null);
        },
        archiveWorkspaceRecord: async (workspaceId) => {
          active.delete(workspaceId);
        },
        emitWorkspaceUpdatesForWorkspaceIds: async () => {},
        markWorkspaceArchiving: () => {},
        clearWorkspaceArchiving: () => {},
        killTerminalsForWorkspace: async (workspaceId) => {
          terminalsStoppedFor.push(workspaceId);
        },
      },
      { scope: { kind: "workspace", workspaceId: "ws-alpha" }, requestId: "archive-emptied" },
    );
    await manager.flush();

    expect(result).toEqual({
      archivedAgentIds: [],
      archivedWorkspaceIds: ["ws-alpha"],
      removedDirectory: false,
    });
    expect(readFileSync(join(alpha, "notes.txt"), "utf8")).toBe("uncommitted work");
    expect([...active]).toEqual(["ws-alpha-twin", "ws-alpha-elsewhere"]);
    expect(terminalsStoppedFor).toEqual(["ws-alpha"]);
    expect(manager.hasInFlightRun(working.id)).toBe(true);
    for (const session of codex.sessions) session.completeTurn();
    await run;
    await manager.flush();
    const records = await Promise.all(
      [working, idle, neighbour].map((agent) => storage.get(agent.id)),
    );
    expect(records.map((record) => [record?.workspaceId, record?.archivedAt ?? null])).toEqual([
      ["ws-alpha-twin", null],
      ["ws-alpha-twin", null],
      ["ws-alpha-elsewhere", null],
    ]);
  } finally {
    for (const session of codex.sessions) session.completeTurn();
    await run;
    cleanup();
  }
});

test.each([
  { side: "destination", archiveId: "ws-alpha-twin", refusal: "destination-unavailable" },
  { side: "origin", archiveId: "ws-alpha", refusal: "archived" },
])("a thread move waits for an archive of the $side", async ({ side, archiveId, refusal }) => {
  const { alpha, storage, manager, workspaces, dependencies, createIn, cleanup } = await fixture();
  const lock = createWorkspaceLifecycleLock();
  const enumerated = Promise.withResolvers<void>();
  const resumeArchive = Promise.withResolvers<void>();
  const moveQueued = Promise.withResolvers<void>();
  let paused = false;
  const workspaceLock: WorkspaceLifecycleLock = {
    withLock(workspaceId, operation) {
      if (paused && workspaceId === archiveId) moveQueued.resolve();
      return lock.withLock(workspaceId, operation);
    },
  };

  try {
    const agent = await createIn("ws-alpha");
    const archive = archiveByScope(
      {
        github: createGitHubService(),
        workspaceGitService: createNoopWorkspaceGitService(),
        agentManager: manager,
        agentStorage: {
          async listByWorkspace(workspaceId) {
            const records = await storage.listByWorkspace(workspaceId);
            if (!paused) {
              paused = true;
              enumerated.resolve();
              await resumeArchive.promise;
            }
            return records;
          },
        },
        workspaceLock,
        findWorkspaceIdForCwd: async () => null,
        getWorkspace: (workspaceId) => workspaces.get(workspaceId),
        listActiveWorkspaces: async () => [],
        archiveWorkspaceRecord: async (workspaceId) => {
          workspaces.add(workspace(workspaceId, alpha, { archivedAt: MOVED_AT }));
        },
        emitWorkspaceUpdatesForWorkspaceIds: async () => {},
        markWorkspaceArchiving: () => {},
        clearWorkspaceArchiving: () => {},
        killTerminalsForWorkspace: async () => {},
      },
      { scope: { kind: "workspace", workspaceId: archiveId }, requestId: "archive-during-move" },
    );
    await Promise.race([enumerated.promise, archive]);

    const moveDependencies = { ...dependencies, workspaceLock };
    const move = moveAgentCommand(moveDependencies, {
      agentId: agent.id,
      workspaceId: "ws-alpha-twin",
      requester: OWNER,
    }).then(
      () => "moved",
      (error: unknown) => {
        if (error instanceof AgentMoveRefusal) return error.code;
        throw error;
      },
    );
    const beforeArchiveResumed = await Promise.race([move, moveQueued.promise]);
    resumeArchive.resolve();
    const [archived, outcome] = await Promise.allSettled([archive, move]);
    await manager.flush();

    expect(beforeArchiveResumed).toBeUndefined();
    expect(archived).toMatchObject({
      status: "fulfilled",
      value: { archivedWorkspaceIds: [archiveId] },
    });
    expect(outcome).toEqual({ status: "fulfilled", value: refusal });
    const record = await storage.get(agent.id);
    expect(record?.workspaceId).toBe("ws-alpha");
    if (side === "origin") {
      expect(record?.archivedAt).toEqual(expect.any(String));
    } else {
      expect(record?.archivedAt ?? null).toBeNull();
      expect(manager.getAgent(agent.id)).toMatchObject({
        workspaceId: "ws-alpha",
        internal: false,
      });
    }
  } finally {
    resumeArchive.resolve();
    cleanup();
  }
});

interface RefusalCase {
  name: string;
  code: string;
  destination?: string;
  /** The workspace of a thread that asks for the move; the owner asks when absent. */
  requesterIn?: string;
  /** How often the artifact step runs; a refusal normally comes before it. */
  artifactStepRuns?: number;
  arrange?: (context: Awaited<ReturnType<typeof fixture>>, agentId: string) => Promise<void> | void;
}

const REFUSALS: RefusalCase[] = [
  {
    name: "the thread already lives there and left no artifacts behind",
    code: "same-workspace",
    destination: "ws-alpha",
    artifactStepRuns: 1,
    arrange: ({ artifactSteps }) => {
      artifactSteps.push({ moved: 0, stayed: 0 });
    },
  },
  { name: "the destination does not exist", code: "destination-unavailable", destination: "gone" },
  {
    name: "the destination is archived",
    code: "destination-unavailable",
    arrange: ({ workspaces, alpha }) =>
      workspaces.add(workspace("ws-alpha-twin", alpha, { archivedAt: "2026-12-02T00:00:00.000Z" })),
  },
  {
    name: "the destination belongs to Vorteo System",
    code: "managed",
    arrange: ({ workspaces, alpha }) =>
      workspaces.add(
        workspace("ws-alpha-twin", alpha, { systemMembership: { role: "optimizer" } }),
      ),
  },
  {
    name: "the destination belongs to Factory",
    code: "managed",
    arrange: ({ workspaces, alpha }) =>
      workspaces.add(
        workspace("ws-alpha-twin", alpha, {
          factoryMembership: {
            installationId: "project-factory:one",
            projectId: "project-one",
            serverId: "srv",
            role: "worker",
          },
        }),
      ),
  },
  {
    name: "the thread's own workspace belongs to Vorteo System",
    code: "managed",
    arrange: ({ workspaces, alpha }) =>
      workspaces.add(workspace("ws-alpha", alpha, { systemMembership: { role: "optimizer" } })),
  },
  { name: "the destination uses another folder", code: "different-folder", destination: "ws-beta" },
  {
    name: "the thread is archived",
    code: "archived",
    arrange: async ({ manager }, agentId) => {
      await manager.archiveAgent(agentId);
    },
  },
  {
    name: "the thread's own workspace is protected",
    code: "protected",
    arrange: ({ workspaces, alpha }) =>
      workspaces.add(workspace("ws-alpha", alpha, { protected: true })),
  },
  {
    name: "the destination is protected",
    code: "protected",
    arrange: ({ workspaces, alpha }) =>
      workspaces.add(workspace("ws-alpha-twin", alpha, { protected: true })),
  },
  {
    name: "a hub execution owns the thread",
    code: "managed",
    arrange: async ({ manager, storage }, agentId) => {
      await manager.closeAgent(agentId);
      const record = await storage.get(agentId);
      await storage.upsert({
        ...record!,
        owner: { kind: "daemon", daemonId: "daemon-1", executionId: "execution-1" },
      });
    },
  },
  {
    name: "a controller runs the thread and it is not loaded",
    code: "managed",
    arrange: async ({ manager, storage }, agentId) => {
      await manager.closeAgent(agentId);
      const record = await storage.get(agentId);
      await storage.upsert({
        ...record!,
        config: { ...record!.config, controllerExecutionId: randomUUID() },
      });
    },
  },
  {
    name: "a thread asks to move one into another project",
    code: "other-project",
    destination: "ws-alpha-elsewhere",
    requesterIn: "ws-alpha",
  },
  {
    name: "a thread from another project asks",
    code: "other-project",
    requesterIn: "ws-alpha-elsewhere",
  },
];

test.each(REFUSALS)("a move is refused when $name", async (refusal) => {
  const context = await fixture();
  const { storage, codex, manager, dependencies, artifactMoves, createIn, cleanup } = context;
  try {
    const agent = await createIn("ws-alpha");
    const requester = refusal.requesterIn
      ? { kind: "agent" as const, agentId: (await createIn(refusal.requesterIn)).id }
      : OWNER;
    await refusal.arrange?.(context, agent.id);
    await manager.flush();
    const before = await storage.get(agent.id);

    const code = await refusalCode(
      moveAgentCommand(dependencies, {
        agentId: agent.id,
        workspaceId: refusal.destination ?? "ws-alpha-twin",
        requester,
      }),
    );
    await manager.flush();

    expect(code).toBe(refusal.code);
    expect({ resumed: codex.resumed, artifactStepRuns: artifactMoves.length }).toEqual({
      resumed: [],
      artifactStepRuns: refusal.artifactStepRuns ?? 0,
    });
    expect(await storage.get(agent.id)).toEqual(before);
  } finally {
    cleanup();
  }
});

test("a failed move write keeps the thread in place and allows retrying", async () => {
  const { storage, manager, dependencies, moves, artifactMoves, createIn, cleanup } =
    await fixture();
  try {
    const agent = await createIn("ws-alpha");
    const before = { ...manager.getAgent(agent.id)! };
    const request = { agentId: agent.id, workspaceId: "ws-alpha-twin", requester: OWNER };
    storage.unwritableId = agent.id;
    await expect(moveAgentCommand(dependencies, request)).rejects.toThrow("record unwritable");
    expect(manager.getAgent(agent.id)).toMatchObject({
      workspaceId: "ws-alpha",
      labels: before.labels,
      updatedAt: before.updatedAt,
    });
    expect((await storage.get(agent.id))?.workspaceId).toBe("ws-alpha");
    expect(moves).toEqual([]);
    expect(artifactMoves).toEqual([]);

    storage.unwritableId = null;
    await moveAgentCommand(dependencies, request);
    expect((await storage.get(agent.id))?.workspaceId).toBe("ws-alpha-twin");
  } finally {
    cleanup();
  }
});

test("a move whose artifact step fails is reported as moved, and asking again repeats only that step", async () => {
  const { storage, manager, dependencies, artifactSteps, createIn, cleanup } = await fixture();
  try {
    const agent = await createIn("ws-alpha");
    const request = { agentId: agent.id, workspaceId: "ws-alpha-twin", requester: OWNER };
    artifactSteps.push(
      new Error("artifact index unreadable"),
      { moved: 3, stayed: 1 },
      {
        moved: 0,
        stayed: 1,
      },
    );

    const first = await moveAgentCommand(dependencies, request);
    await manager.flush();
    const workspaceAfterFirst = (await storage.get(agent.id))?.workspaceId;
    const again = await moveAgentCommand(dependencies, request);
    const third = await refusalCode(moveAgentCommand(dependencies, request));

    expect({ artifacts: first.artifacts, workspaceAfterFirst }).toEqual({
      artifacts: { failed: "artifact index unreadable" },
      workspaceAfterFirst: "ws-alpha-twin",
    });
    expect(again.artifacts).toEqual({ moved: 3, stayed: 1 });
    expect(third).toBe("same-workspace");
  } finally {
    cleanup();
  }
});

test("a second move waits for the first move's artifact placement", async () => {
  const { manager, dependencies, createIn, cleanup } = await fixture();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const placements: string[] = [];
  const workspaceReads: string[] = [];
  try {
    const agent = await createIn("ws-alpha");
    const moveDependencies = {
      ...dependencies,
      workspaceRegistry: {
        get(workspaceId: string) {
          workspaceReads.push(workspaceId);
          return dependencies.workspaceRegistry.get(workspaceId);
        },
      },
      artifacts: {
        async moveThread(_agentId: string, workspaceId: string) {
          if (workspaceId === "ws-alpha-twin") {
            entered.resolve();
            await release.promise;
          }
          placements.push(workspaceId);
          return { moved: 1, stayed: 0 };
        },
      },
    };
    const first = moveAgentCommand(moveDependencies, {
      agentId: agent.id,
      workspaceId: "ws-alpha-twin",
      requester: OWNER,
    });
    await entered.promise;
    const second = moveAgentCommand(moveDependencies, {
      agentId: agent.id,
      workspaceId: "ws-alpha",
      requester: OWNER,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const readsBeforeRelease = [...workspaceReads];
    release.resolve();
    await Promise.all([first, second]);
    expect(readsBeforeRelease).toEqual(["ws-alpha-twin", "ws-alpha"]);
    expect(placements).toEqual(["ws-alpha-twin", "ws-alpha"]);
    expect(manager.getAgent(agent.id)?.workspaceId).toBe("ws-alpha");
  } finally {
    release.resolve();
    cleanup();
  }
});

test("the move_agent tool moves a list for a thread and applies that thread's project limit", async () => {
  const { storage, manager, workspaces, logger, createIn, cleanup } = await fixture();
  try {
    const caller = await createIn("ws-alpha");
    const first = await createIn("ws-alpha");
    const second = await createIn("ws-alpha");
    const outsider = await createIn("ws-alpha-elsewhere");
    const damaged = await createIn("ws-alpha");
    await manager.closeAgent(damaged.id);
    storage.unreadableId = damaged.id;
    const catalog = createPaseoToolCatalog({
      agentManager: manager,
      agentStorage: storage,
      providerSnapshotManager: new ProviderSnapshotManager({ logger }),
      workspaceRegistry: {
        get: (id) => workspaces.get(id),
        list: async () => [],
        upsert: async () => {},
      },
      callerAgentId: caller.id,
      logger,
    });

    const result = await catalog.executeTool("move_agent", {
      agentIds: [first.id, outsider.id, damaged.id, second.id],
      workspaceId: "ws-alpha-twin",
    });
    await manager.flush();

    expect(result.structuredContent).toEqual({
      results: [
        { agentId: first.id, moved: true, artifacts: { moved: 0, stayed: 0 } },
        {
          agentId: outsider.id,
          moved: false,
          refusal: "other-project",
          error:
            "A thread can move threads only between workspaces of its own project. Ask the owner to move this one.",
        },
        { agentId: damaged.id, moved: false, error: "record unreadable" },
        { agentId: second.id, moved: true, artifacts: { moved: 0, stayed: 0 } },
      ],
    });
    expect(
      [first, outsider, second].map((agent) => manager.getAgent(agent.id)?.workspaceId),
    ).toEqual(["ws-alpha-twin", "ws-alpha-elsewhere", "ws-alpha-twin"]);
  } finally {
    cleanup();
  }
});

test("archive_workspace with onlyIfEmpty refuses while a thread still lives there", async () => {
  const { storage, manager, workspaces, logger, createIn, cleanup } = await fixture();
  try {
    const caller = await createIn("ws-alpha-twin");
    const leftBehind = await createIn("ws-alpha");
    const catalog = createPaseoToolCatalog({
      agentManager: manager,
      agentStorage: storage,
      providerSnapshotManager: new ProviderSnapshotManager({ logger }),
      listActiveWorkspaces: async () => [(await workspaces.get("ws-alpha"))!],
      callerAgentId: caller.id,
      logger,
    });

    await expect(
      catalog.executeTool("archive_workspace", { workspaceId: "ws-alpha", onlyIfEmpty: true }),
    ).rejects.toThrow(
      `Workspace ws-alpha is not empty, so nothing was archived. Threads still in it: ${leftBehind.id}. Terminals still in it: 0.`,
    );
    await manager.flush();
    expect((await storage.get(leftBehind.id))?.archivedAt ?? null).toBeNull();
  } finally {
    cleanup();
  }
});

test("an agent cannot write a thread's history labels", () => {
  expect(() => assertNoReservedLabels({ [MOVED_FROM_WORKSPACE_LABEL]: "ws-forged" })).toThrow(
    `The label ${MOVED_FROM_WORKSPACE_LABEL} is set only by the daemon. Leave it out.`,
  );
});
