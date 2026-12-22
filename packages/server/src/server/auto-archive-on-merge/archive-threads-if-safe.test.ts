import type { Logger } from "pino";
import { describe, expect, test, vi } from "vitest";

import { PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";

import type { StoredAgentRecord } from "../agent/agent-storage.js";
import type { WorkspaceGitRuntimeSnapshot } from "../workspace-git-service.js";
import type { AutoArchiveArchiveOptions } from "./archive-if-safe.js";
import {
  archiveThreadsIfSafe,
  type ArchiveThreadsIfSafeDependencies,
  type ArchiveThreadsOutcome,
} from "./archive-threads-if-safe.js";

const WORKSPACE_ID = "ws-worktree";
const CWD = "/tmp/paseo/worktrees/repo/branch";

interface LiveAgent {
  lifecycle: string;
  pendingPermissions: Map<string, unknown>;
  inFlightPermissionResponses: Set<string>;
}

interface ListedAgent extends LiveAgent {
  id: string;
  cwd: string;
  workspaceId?: string;
  internal: boolean;
  labels: Record<string, string>;
}

function createRecord(overrides: Partial<StoredAgentRecord> & { id: string }): StoredAgentRecord {
  return {
    cwd: CWD,
    workspaceId: WORKSPACE_ID,
    archivedAt: null,
    lastStatus: "idle",
    ...overrides,
  } as StoredAgentRecord;
}

function createSnapshot(
  git?: Partial<WorkspaceGitRuntimeSnapshot["git"]>,
): WorkspaceGitRuntimeSnapshot {
  return {
    cwd: CWD,
    git: {
      isGit: true,
      repoRoot: "/tmp/repo",
      mainRepoRoot: "/tmp/repo",
      currentBranch: "feature",
      headSha: "same-head",
      remoteUrl: "https://github.com/acme/repo.git",
      isPaseoOwnedWorktree: true,
      isDirty: false,
      baseRef: "main",
      aheadBehind: { ahead: 0, behind: 0 },
      upstreamRef: "origin/feature",
      aheadOfOrigin: 0,
      behindOfOrigin: 0,
      hasRemote: true,
      diffStat: { additions: 0, deletions: 0 },
      ...git,
    },
    forge: {
      featuresEnabled: true,
      authState: "authenticated",
      pullRequest: {
        url: "https://github.com/acme/repo/pull/7",
        title: "Feature",
        state: "merged",
        baseRefName: "main",
        headRefName: "feature",
        headSha: "same-head",
        isMerged: true,
      },
      error: null,
    },
  };
}

function createLogger(): Logger {
  const logger = {
    child: () => logger,
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  };
  return logger as unknown as Logger;
}

function createHarness(input: {
  records: StoredAgentRecord[];
  live?: Record<string, LiveAgent>;
  ownershipAllowed?: boolean;
  failArchiveFor?: string;
  retainedFactory?: boolean;
  onArchive?: (agentId: string, live: Map<string, LiveAgent>) => void;
  workspaces?: Array<{ workspaceId: string; cwd: string; kind: string; worktreeRoot?: string }>;
  listed?: ListedAgent[];
  inFlightRuns?: string[];
  ownershipThrows?: boolean;
  foldersEnabled?: boolean;
  getAgentThrows?: boolean;
}) {
  const live = new Map(Object.entries(input.live ?? {}));
  const worktree = { workspaceId: WORKSPACE_ID, cwd: CWD, kind: "worktree" };
  const listed = input.listed ?? [];
  const options = {
    paseoHome: "/tmp/paseo",
    threadFoldersEnabled: () => input.foldersEnabled ?? true,
    daemonConfigStore: { get: () => ({ autoArchiveAfterMerge: true }) },
    agentStorage: {
      list: vi.fn(async () => input.records),
      get: vi.fn(async (id: string) => input.records.find((record) => record.id === id) ?? null),
    },
    agentManager: {
      getAgent: (id: string) => {
        if (input.getAgentThrows) throw new Error("state unreadable");
        return live.get(id) ?? null;
      },
      hasInFlightRun: (id: string) => input.inFlightRuns?.includes(id) ?? false,
      listAgents: (listOptions?: { includeInternal?: boolean }) =>
        listed.filter((agent) => listOptions?.includeInternal === true || !agent.internal),
    },
    listActiveWorkspaces: vi.fn(async () => input.workspaces ?? [worktree]),
    ...(input.retainedFactory
      ? { listRetainedFactoryWorkspaces: vi.fn(async () => [worktree]) }
      : {}),
    getAutoArchivedChangeRequestUrl: vi.fn(async () => null),
  } as unknown as AutoArchiveArchiveOptions;
  const archivedIds: string[] = [];
  const archiveAgentCommand = vi.fn(
    async (_dependencies: unknown, agentId: string, _options?: unknown) => {
      archivedIds.push(agentId);
      input.onArchive?.(agentId, live);
      if (agentId === input.failArchiveFor) {
        throw new Error("archive failed");
      }
      return { agentId, archivedAt: "2026-12-20T00:00:00Z", record: null };
    },
  );
  const deps: ArchiveThreadsIfSafeDependencies = {
    isPaseoOwnedWorktreeCwd: vi.fn(async () => {
      if (input.ownershipThrows) throw new Error("fs error");
      return { allowed: input.ownershipAllowed ?? true };
    }) as unknown as ArchiveThreadsIfSafeDependencies["isPaseoOwnedWorktreeCwd"],
    archiveAgentCommand:
      archiveAgentCommand as unknown as ArchiveThreadsIfSafeDependencies["archiveAgentCommand"],
  };
  return { archiveAgentCommand, archivedIds, deps, log: createLogger(), options };
}

async function run(
  harness: ReturnType<typeof createHarness>,
  snapshot: WorkspaceGitRuntimeSnapshot = createSnapshot(),
): Promise<ArchiveThreadsOutcome> {
  return archiveThreadsIfSafe({
    workspaceId: WORKSPACE_ID,
    snapshot,
    options: harness.options,
    log: harness.log,
    deps: harness.deps,
  });
}

function idle(): LiveAgent {
  return {
    lifecycle: "idle",
    pendingPermissions: new Map(),
    inFlightPermissionResponses: new Set(),
  };
}

describe("archiveThreadsIfSafe", () => {
  test("K8a: no thread is archived while one of them is running", async () => {
    const harness = createHarness({
      records: [createRecord({ id: "a" }), createRecord({ id: "b" })],
      live: {
        a: idle(),
        b: {
          lifecycle: "running",
          pendingPermissions: new Map(),
          inFlightPermissionResponses: new Set(),
        },
      },
    });
    await run(harness);
    expect(harness.archiveAgentCommand).not.toHaveBeenCalled();
  });

  test("K8b: no thread is archived while one of them waits on a permission", async () => {
    const harness = createHarness({
      records: [createRecord({ id: "a" }), createRecord({ id: "b" })],
      live: {
        a: idle(),
        b: {
          lifecycle: "idle",
          pendingPermissions: new Map([["permission-1", {}]]),
          inFlightPermissionResponses: new Set(),
        },
      },
    });
    await run(harness);
    expect(harness.archiveAgentCommand).not.toHaveBeenCalled();
  });

  test("K8c: no thread is archived while one of them has an open question", async () => {
    const harness = createHarness({
      records: [
        createRecord({ id: "a" }),
        createRecord({
          id: "b",
          questions: [{ status: "open" }] as unknown as StoredAgentRecord["questions"],
        }),
      ],
      live: { a: idle(), b: idle() },
    });
    await run(harness);
    expect(harness.archiveAgentCommand).not.toHaveBeenCalled();
  });

  test("K8d: no thread is archived while a stored thread that is not loaded was running", async () => {
    const harness = createHarness({
      records: [createRecord({ id: "a" }), createRecord({ id: "b", lastStatus: "running" })],
      live: { a: idle() },
    });
    await run(harness);
    expect(harness.archiveAgentCommand).not.toHaveBeenCalled();
  });

  test("K16: two idle threads inside are archived in order", async () => {
    const harness = createHarness({
      records: [createRecord({ id: "a" }), createRecord({ id: "b", cwd: `${CWD}/plans` })],
      live: { a: idle() },
    });
    await run(harness);
    expect(harness.archivedIds).toEqual(["a", "b"]);
    expect(harness.archiveAgentCommand.mock.calls[0]?.[2]).toEqual({ guardOpenQuestions: true });
  });

  test("K17: a failed archive stops before the next thread and still resolves", async () => {
    const harness = createHarness({
      records: [createRecord({ id: "a" }), createRecord({ id: "b" })],
      failArchiveFor: "a",
    });
    await expect(run(harness)).resolves.toEqual({ kind: "archive-failed", agentId: "a" });
    expect(harness.archivedIds).toEqual(["a"]);
    expect(harness.log.warn).toHaveBeenCalled();
  });

  test("K18: no thread is archived when the worktree was not made by Vorteo", async () => {
    const harness = createHarness({
      records: [createRecord({ id: "a" })],
      ownershipAllowed: false,
    });
    await run(harness);
    expect(harness.archiveAgentCommand).not.toHaveBeenCalled();
  });

  test("K19: no thread is archived when the snapshot is dirty", async () => {
    const harness = createHarness({ records: [createRecord({ id: "a" })] });
    await run(harness, createSnapshot({ isDirty: true }));
    expect(harness.archiveAgentCommand).not.toHaveBeenCalled();
  });

  test("K20: nothing is called when no thread works inside", async () => {
    const harness = createHarness({
      records: [
        createRecord({ id: "elsewhere", workspaceId: "ws-other", cwd: `${CWD}-other` }),
        createRecord({ id: "archived", archivedAt: "2026-12-19T00:00:00Z" }),
      ],
    });
    await expect(run(harness)).resolves.toEqual({ kind: "archived", agentIds: [] });
    expect(harness.archiveAgentCommand).not.toHaveBeenCalled();
  });

  test("K24: a Factory-held worktree keeps its threads", async () => {
    const harness = createHarness({ records: [createRecord({ id: "a" })], retainedFactory: true });
    await expect(run(harness)).resolves.toEqual({ kind: "not-eligible" });
    expect(harness.archiveAgentCommand).not.toHaveBeenCalled();
  });

  test("K25: a thread that starts working after the check is not archived", async () => {
    const harness = createHarness({
      records: [createRecord({ id: "a" }), createRecord({ id: "b" })],
      live: { a: idle(), b: idle() },
      onArchive: (agentId, live) => {
        if (agentId === "a")
          live.set("b", {
            lifecycle: "running",
            pendingPermissions: new Map(),
            inFlightPermissionResponses: new Set(),
          });
      },
    });
    await expect(run(harness)).resolves.toEqual({ kind: "kept-working" });
    expect(harness.archivedIds).toEqual(["a"]);
  });

  test("K26: threads of a sibling record that shares the folder are not archived", async () => {
    const harness = createHarness({
      records: [
        createRecord({ id: "a" }),
        createRecord({ id: "sibling", workspaceId: "ws-sibling", cwd: CWD }),
      ],
    });
    await expect(run(harness)).resolves.toEqual({ kind: "archived", agentIds: ["a"] });
    expect(harness.archivedIds).toEqual(["a"]);
  });

  test("K27: a busy thread in another subfolder keeps all threads when the record's cwd is a subfolder", async () => {
    const harness = createHarness({
      workspaces: [
        { workspaceId: WORKSPACE_ID, cwd: `${CWD}/apps/web`, kind: "worktree", worktreeRoot: CWD },
      ],
      records: [
        createRecord({ id: "a", cwd: `${CWD}/apps/web` }),
        createRecord({
          id: "api",
          workspaceId: "ws-other",
          cwd: `${CWD}/packages/api`,
          lastStatus: "running",
        }),
      ],
    });
    await expect(run(harness, { ...createSnapshot(), cwd: `${CWD}/apps/web` })).resolves.toEqual({
      kind: "kept-working",
    });
    expect(harness.archiveAgentCommand).not.toHaveBeenCalled();
  });

  test("K28: every working or waiting state keeps the threads, and an unreadable state counts as working", async () => {
    const codexPending = {
      provider: "codex",
      sessionId: "session-1",
      metadata: {
        asyncQuestions: [
          {
            item: {
              type: "agentMessage",
              id: "question-1",
              delivery: "async",
              questions: [{ title: "Which one?" }],
            },
          },
        ],
      },
    };
    const cases: Array<{ name: string; input: Parameters<typeof createHarness>[0] }> = [
      {
        name: "stored as initializing",
        input: { records: [createRecord({ id: "a", lastStatus: "initializing" })] },
      },
      {
        name: "an answer not yet delivered",
        input: {
          records: [
            createRecord({
              id: "a",
              questions: [
                { status: "answered", answerDeliveredAt: null },
              ] as unknown as StoredAgentRecord["questions"],
            }),
          ],
        },
      },
      {
        name: "a pending Codex question on an unloaded thread",
        input: {
          records: [
            createRecord({
              id: "a",
              persistence: codexPending as unknown as StoredAgentRecord["persistence"],
            }),
          ],
        },
      },
      {
        name: "a run in flight",
        input: { records: [createRecord({ id: "a" })], inFlightRuns: ["a"] },
      },
      {
        name: "a permission response in flight",
        input: {
          records: [createRecord({ id: "a" })],
          live: {
            a: {
              lifecycle: "idle",
              pendingPermissions: new Map(),
              inFlightPermissionResponses: new Set(["permission-1"]),
            },
          },
        },
      },
      {
        name: "a live state that cannot be read",
        input: { records: [createRecord({ id: "a" })], getAgentThrows: true },
      },
    ];
    for (const { name, input } of cases) {
      const harness = createHarness(input);
      await expect(run(harness), name).resolves.toEqual({ kind: "kept-working" });
      expect(harness.archiveAgentCommand, name).not.toHaveBeenCalled();
    }
  });

  test("K29: a busy internal child of a thread keeps all threads", async () => {
    const harness = createHarness({
      records: [createRecord({ id: "a" })],
      listed: [
        {
          id: "internal-child",
          cwd: "/tmp/elsewhere",
          internal: true,
          labels: { [PARENT_AGENT_ID_LABEL]: "a" },
          lifecycle: "running",
          pendingPermissions: new Map(),
          inFlightPermissionResponses: new Set(),
        },
      ],
    });
    await expect(run(harness)).resolves.toEqual({ kind: "kept-working" });
    expect(harness.archiveAgentCommand).not.toHaveBeenCalled();
  });

  test("K30: a failed ownership read keeps the threads and resolves", async () => {
    const harness = createHarness({ records: [createRecord({ id: "a" })], ownershipThrows: true });
    await expect(run(harness)).resolves.toEqual({ kind: "not-eligible" });
    expect(harness.archiveAgentCommand).not.toHaveBeenCalled();
  });

  test("K31: with thread folders off the rule archives nothing", async () => {
    const harness = createHarness({ records: [createRecord({ id: "a" })], foldersEnabled: false });
    await expect(run(harness)).resolves.toEqual({ kind: "not-eligible" });
    expect(harness.archiveAgentCommand).not.toHaveBeenCalled();
  });

  test("K32: a busy live thread inside that storage does not list keeps all threads", async () => {
    const harness = createHarness({
      records: [createRecord({ id: "a" })],
      listed: [
        {
          id: "live-new",
          cwd: `${CWD}/plans`,
          workspaceId: "ws-other",
          internal: false,
          labels: {},
          lifecycle: "running",
          pendingPermissions: new Map(),
          inFlightPermissionResponses: new Set(),
        },
      ],
    });
    await expect(run(harness)).resolves.toEqual({ kind: "kept-working" });
    expect(harness.archiveAgentCommand).not.toHaveBeenCalled();
  });
});
