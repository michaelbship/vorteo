import pino from "pino";
import { expect, test } from "vitest";
import type { AgentManager } from "./agent/agent-manager.js";
import type { ProviderSnapshotManager } from "./agent/provider-snapshot-manager.js";
import { WorkspaceAutoName } from "./workspace-auto-name.js";
import { createPersistedWorkspaceRecord, type WorkspaceRegistry } from "./workspace-registry.js";
import type { WorkspaceGitService } from "./workspace-git-service.js";

function deferred(): { promise: Promise<void>; resolve(): void } {
  let resolve!: () => void;
  const promise = new Promise<void>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

test("auto-name preserves workspace archival that lands during its metadata write", async () => {
  let workspace = createPersistedWorkspaceRecord({
    workspaceId: "workspace-auto-name",
    projectId: "project-auto-name",
    cwd: "/workspace",
    kind: "directory",
    displayName: "workspace",
    createdAt: "2026-08-08T00:00:00.000Z",
    updatedAt: "2026-08-08T00:00:00.000Z",
  });
  const mutationStarted = deferred();
  const allowMutation = deferred();
  const updateEmitted = deferred();
  const workspaceRegistry = {
    update: async (_workspaceId, updater) => {
      mutationStarted.resolve();
      await allowMutation.promise;
      workspace = updater(workspace);
      return workspace;
    },
  } satisfies Pick<WorkspaceRegistry, "update">;
  const autoName = new WorkspaceAutoName({
    agentManager: {} as AgentManager,
    workspaceRegistry,
    workspaceGitService: {} as WorkspaceGitService,
    providerSnapshotManager: {} as ProviderSnapshotManager,
    readDaemonConfig: () => ({}),
    gitMutation: { notifyGitMutation: async () => {} },
    emitWorkspaceUpdateForCwd: async () => {},
    emitWorkspaceUpdateForWorkspaceId: async () => updateEmitted.resolve(),
    logger: pino({ level: "silent" }),
    generateWorkspaceName: async () => ({ title: "generated", branch: null }),
  });

  autoName.scheduleForDirectory({
    workspaceId: workspace.workspaceId,
    cwd: workspace.cwd,
    firstAgentContext: { prompt: "Name this workspace" },
  });
  await mutationStarted.promise;
  const archivedAt = "2026-08-08T00:01:00.000Z";
  workspace = { ...workspace, updatedAt: archivedAt, archivedAt };
  allowMutation.resolve();
  await updateEmitted.promise;

  expect(workspace).toMatchObject({
    title: "generated",
    archivedAt,
  });
});

test("a workspace created with its first message is named only on that thread's own account", async () => {
  const records = new Map(
    ["created-with-thread", "created-without-thread"].map((workspaceId) => [
      workspaceId,
      createPersistedWorkspaceRecord({
        workspaceId,
        projectId: "project",
        cwd: `/${workspaceId}`,
        kind: "directory",
        displayName: workspaceId,
        createdAt: "2026-12-08T00:00:00.000Z",
        updatedAt: "2026-12-08T00:00:00.000Z",
      }),
    ]),
  );
  const candidates = new Map<string, unknown>();
  const emitted = [deferred(), deferred()];
  const autoName = new WorkspaceAutoName({
    agentManager: { supportsToolLessLaunch: () => true } as unknown as AgentManager,
    workspaceRegistry: {
      get: async (workspaceId) => records.get(workspaceId) ?? null,
      update: async (workspaceId, updater) => updater(records.get(workspaceId)!),
    },
    workspaceGitService: {} as WorkspaceGitService,
    // Two Claude accounts offer Haiku; the Automatic list alone would pick the first.
    providerSnapshotManager: {
      listProviders: async () =>
        ["claude-account-1", "claude-account-2"].map((provider) => ({
          provider,
          enabled: true,
          status: "ready",
          models: [{ id: "claude-haiku", label: "Haiku" }],
        })),
    } as unknown as ProviderSnapshotManager,
    readDaemonConfig: () => ({}),
    gitMutation: { notifyGitMutation: async () => {} },
    emitWorkspaceUpdateForCwd: async () => {},
    emitWorkspaceUpdateForWorkspaceId: async (workspaceId) =>
      emitted[workspaceId === "created-with-thread" ? 0 : 1]!.resolve(),
    logger: pino({ level: "silent" }),
    generateWorkspaceName: async (options) => {
      candidates.set(options.cwd, options.providers);
      return { title: "generated", branch: null };
    },
  });

  autoName.rememberFirstThread("created-with-thread", { provider: "claude-account-2" });
  for (const workspaceId of records.keys()) {
    autoName.scheduleForDirectory({
      workspaceId,
      cwd: `/${workspaceId}`,
      firstAgentContext: { prompt: "Name this workspace" },
    });
  }
  await Promise.all(emitted.map((signal) => signal.promise));

  const own = candidates.get("/created-with-thread") as Array<{ provider: string; model?: string }>;
  expect(own[0]).toEqual({ provider: "claude-account-2", model: "claude-haiku" });
  expect(own.every((candidate) => candidate.provider === "claude-account-2")).toBe(true);
  // Without a known thread, no account reads the message.
  expect(candidates.get("/created-without-thread")).toEqual([]);
});
