import os from "node:os";
import path from "node:path";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { createTestLogger } from "../test-utils/test-logger.js";
import { AgentStorage } from "./agent/agent-storage.js";
import { createNoopWorkspaceGitService } from "./test-utils/workspace-git-service-stub.js";
import type { WorkspaceGitService } from "./workspace-git-service.js";
import { FileBackedProjectRegistry, FileBackedWorkspaceRegistry } from "./workspace-registry.js";
import {
  bootstrapWorkspaceRegistries,
  reconcileOrphanedWorkspaceAgents,
} from "./workspace-registry-bootstrap.js";
import { deriveProjectKey } from "./project-key.js";

let NON_GIT_PROJECT: string;
let ARCHIVED_PROJECT: string;
let GIT_PROJECT: string;
let GIT_WORKTREE: string;

describe("bootstrapWorkspaceRegistries", () => {
  let tmpDir: string;
  let paseoHome: string;
  let agentStorage: AgentStorage;
  let projectRegistry: FileBackedProjectRegistry;
  let workspaceRegistry: FileBackedWorkspaceRegistry;
  let workspaceGitService: WorkspaceGitService;
  const logger = createTestLogger();

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), "workspace-bootstrap-"));
    NON_GIT_PROJECT = path.join(tmpDir, "non-git-project");
    ARCHIVED_PROJECT = path.join(tmpDir, "archived-project");
    GIT_PROJECT = path.join(tmpDir, "legacy-git-project");
    GIT_WORKTREE = path.join(tmpDir, "legacy-git-project-feature");
    paseoHome = path.join(tmpDir, ".paseo");
    agentStorage = new AgentStorage(path.join(paseoHome, "agents"), logger);
    projectRegistry = new FileBackedProjectRegistry(
      path.join(paseoHome, "projects", "projects.json"),
      logger,
    );
    workspaceRegistry = new FileBackedWorkspaceRegistry(
      path.join(paseoHome, "projects", "workspaces.json"),
      logger,
    );
    workspaceGitService = createNoopWorkspaceGitService();
    for (const directory of [NON_GIT_PROJECT, ARCHIVED_PROJECT, GIT_PROJECT, GIT_WORKTREE]) {
      mkdirSync(directory, { recursive: true });
    }
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test("skips a legacy agent whose directory no longer exists", async () => {
    const missingDirectory = path.join(tmpDir, "missing-project");
    const getCheckout = async () => {
      throw new Error("Git must not inspect a missing directory");
    };
    workspaceGitService = { ...createNoopWorkspaceGitService(), getCheckout };
    await agentStorage.initialize();
    await agentStorage.upsert({
      id: "agent-missing-directory",
      provider: "codex",
      cwd: missingDirectory,
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
      lastActivityAt: null,
      lastUserMessageAt: null,
      title: null,
      labels: {},
      lastStatus: "idle",
      lastModeId: null,
      config: null,
      runtimeInfo: { provider: "codex", sessionId: null },
      persistence: null,
      archivedAt: null,
    });

    await bootstrapWorkspaceRegistries({
      paseoHome,
      agentStorage,
      projectRegistry,
      workspaceRegistry,
      workspaceGitService,
      logger,
    });

    expect(await projectRegistry.list()).toEqual([]);
    expect(await workspaceRegistry.list()).toEqual([]);
  });

  test("skips a legacy agent whose cwd is a file", async () => {
    const cwd = path.join(tmpDir, "not-a-directory");
    writeFileSync(cwd, "not a directory");
    workspaceGitService = {
      ...createNoopWorkspaceGitService(),
      getCheckout: async () => {
        throw new Error("Git must not inspect a file");
      },
    };
    await agentStorage.initialize();
    await agentStorage.upsert({
      id: "agent-file-cwd",
      provider: "codex",
      cwd,
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
      lastActivityAt: null,
      lastUserMessageAt: null,
      title: null,
      labels: {},
      lastStatus: "idle",
      lastModeId: null,
      config: null,
      runtimeInfo: { provider: "codex", sessionId: null },
      persistence: null,
      archivedAt: null,
    });

    await bootstrapWorkspaceRegistries({
      paseoHome,
      agentStorage,
      projectRegistry,
      workspaceRegistry,
      workspaceGitService,
      logger,
    });

    expect(await projectRegistry.list()).toEqual([]);
    expect(await workspaceRegistry.list()).toEqual([]);
  });

  test("propagates a Git failure for an existing legacy directory", async () => {
    const gitFailure = new Error("Git is unavailable");
    workspaceGitService = {
      ...createNoopWorkspaceGitService(),
      getCheckout: async () => {
        throw gitFailure;
      },
    };
    await agentStorage.initialize();
    await agentStorage.upsert({
      id: "agent-existing-directory",
      provider: "codex",
      cwd: NON_GIT_PROJECT,
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
      lastActivityAt: null,
      lastUserMessageAt: null,
      title: null,
      labels: {},
      lastStatus: "idle",
      lastModeId: null,
      config: null,
      runtimeInfo: { provider: "codex", sessionId: null },
      persistence: null,
      archivedAt: null,
    });

    await expect(
      bootstrapWorkspaceRegistries({
        paseoHome,
        agentStorage,
        projectRegistry,
        workspaceRegistry,
        workspaceGitService,
        logger,
      }),
    ).rejects.toBe(gitFailure);
  });

  test("materializes workspace registries from non-archived agent records", async () => {
    await agentStorage.initialize();
    await agentStorage.upsert({
      id: "agent-1",
      provider: "codex",
      cwd: NON_GIT_PROJECT,
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-02T00:00:00.000Z",
      lastActivityAt: "2026-03-02T00:00:00.000Z",
      lastUserMessageAt: null,
      title: null,
      labels: {},
      lastStatus: "idle",
      lastModeId: null,
      config: null,
      runtimeInfo: { provider: "codex", sessionId: null },
      persistence: null,
      archivedAt: null,
    });
    await agentStorage.upsert({
      id: "agent-2",
      provider: "codex",
      cwd: NON_GIT_PROJECT,
      createdAt: "2026-03-01T01:00:00.000Z",
      updatedAt: "2026-03-03T00:00:00.000Z",
      lastActivityAt: "2026-03-03T00:00:00.000Z",
      lastUserMessageAt: null,
      title: null,
      labels: {},
      lastStatus: "running",
      lastModeId: null,
      config: null,
      runtimeInfo: { provider: "codex", sessionId: null },
      persistence: null,
      archivedAt: null,
    });
    await agentStorage.upsert({
      id: "agent-archived",
      provider: "codex",
      cwd: ARCHIVED_PROJECT,
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
      lastActivityAt: "2026-03-01T00:00:00.000Z",
      lastUserMessageAt: null,
      title: null,
      labels: {},
      lastStatus: "idle",
      lastModeId: null,
      config: null,
      runtimeInfo: { provider: "codex", sessionId: null },
      persistence: null,
      archivedAt: "2026-03-02T00:00:00.000Z",
    });

    await bootstrapWorkspaceRegistries({
      paseoHome,
      agentStorage,
      projectRegistry,
      workspaceRegistry,
      workspaceGitService,
      logger,
    });

    const workspaces = await workspaceRegistry.list();
    expect(workspaces).toHaveLength(1);
    expect(workspaces[0]?.workspaceId).toMatch(/^wks_[0-9a-f]{16}$/);
    expect(workspaces[0]?.cwd).toBe(NON_GIT_PROJECT);
    expect(workspaces[0]?.createdAt).toBe("2026-03-01T00:00:00.000Z");
    expect(workspaces[0]?.updatedAt).toBe("2026-03-03T00:00:00.000Z");

    const projects = await projectRegistry.list();
    expect(projects).toHaveLength(1);
    expect(projects[0]?.projectId).toBe(NON_GIT_PROJECT);
    expect(projects[0]?.projectKey).toBe(
      deriveProjectKey({
        rootPath: NON_GIT_PROJECT,
        remoteUrl: null,
        worktreeRoot: null,
        mainRepoRoot: null,
      }),
    );
    expect(projects[0]?.createdAt).toBe("2026-03-01T00:00:00.000Z");
    expect(projects[0]?.updatedAt).toBe("2026-03-03T00:00:00.000Z");
  });

  test("does not rematerialize when registry files already exist", async () => {
    await projectRegistry.initialize();
    await workspaceRegistry.initialize();
    await projectRegistry.upsert({
      projectId: "proj-existing",
      rootPath: "/tmp/existing",
      kind: "non_git",
      displayName: "existing",
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
      archivedAt: null,
    });
    await workspaceRegistry.upsert({
      workspaceId: "ws-existing",
      projectId: "proj-existing",
      cwd: "/tmp/existing",
      kind: "directory",
      displayName: "existing",
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
      archivedAt: null,
    });

    await agentStorage.initialize();
    await agentStorage.upsert({
      id: "agent-1",
      provider: "codex",
      cwd: "/tmp/another-project",
      createdAt: "2026-03-02T00:00:00.000Z",
      updatedAt: "2026-03-02T00:00:00.000Z",
      lastActivityAt: "2026-03-02T00:00:00.000Z",
      lastUserMessageAt: null,
      title: null,
      labels: {},
      lastStatus: "idle",
      lastModeId: null,
      config: null,
      runtimeInfo: { provider: "codex", sessionId: null },
      persistence: null,
      archivedAt: null,
    });

    await bootstrapWorkspaceRegistries({
      paseoHome,
      agentStorage,
      projectRegistry,
      workspaceRegistry,
      workspaceGitService,
      logger,
    });

    expect(await projectRegistry.list()).toHaveLength(1);
    expect(await workspaceRegistry.list()).toHaveLength(1);
    expect((await workspaceRegistry.list())[0]?.workspaceId).toBe("ws-existing");
  });

  test("materializes legacy remote worktrees into one readable project", async () => {
    workspaceGitService = createNoopWorkspaceGitService({
      getCheckout: async (cwd) => ({
        cwd,
        isGit: true,
        currentBranch: cwd === GIT_PROJECT ? "main" : "feature/plain",
        remoteUrl: "git@github.com:acme/legacy-project.git",
        worktreeRoot: cwd,
        isPaseoOwnedWorktree: false,
        mainRepoRoot: cwd === GIT_PROJECT ? null : GIT_PROJECT,
      }),
    });
    await agentStorage.initialize();
    for (const [id, cwd] of [
      ["main-agent", GIT_PROJECT],
      ["worktree-agent", GIT_WORKTREE],
    ]) {
      await agentStorage.upsert({
        id,
        provider: "codex",
        cwd,
        createdAt: "2026-03-01T00:00:00.000Z",
        updatedAt: "2026-03-02T00:00:00.000Z",
        lastActivityAt: "2026-03-02T00:00:00.000Z",
        lastUserMessageAt: null,
        title: null,
        labels: {},
        lastStatus: "idle",
        lastModeId: null,
        config: null,
        runtimeInfo: { provider: "codex", sessionId: null },
        persistence: null,
        archivedAt: null,
      });
    }

    await bootstrapWorkspaceRegistries({
      paseoHome,
      agentStorage,
      projectRegistry,
      workspaceRegistry,
      workspaceGitService,
      logger,
    });

    const projects = await projectRegistry.list();
    expect(projects).toHaveLength(1);
    expect(projects[0]).toMatchObject({
      projectId: "remote:github.com/acme/legacy-project",
      projectKey: "remote:github.com/acme/legacy-project",
      rootPath: GIT_PROJECT,
      kind: "git",
      displayName: "acme/legacy-project",
    });

    const workspaces = await workspaceRegistry.list();
    expect(
      workspaces
        .map(({ projectId, cwd, kind, displayName }) => ({ projectId, cwd, kind, displayName }))
        .sort((left, right) => left.cwd.localeCompare(right.cwd)),
    ).toEqual([
      {
        projectId: "remote:github.com/acme/legacy-project",
        cwd: GIT_PROJECT,
        kind: "local_checkout",
        displayName: "main",
      },
      {
        projectId: "remote:github.com/acme/legacy-project",
        cwd: GIT_WORKTREE,
        kind: "worktree",
        displayName: "feature/plain",
      },
    ]);
  });

  test("migrates cwd-only agents to the oldest existing same-cwd workspace", async () => {
    await projectRegistry.initialize();
    await workspaceRegistry.initialize();
    await projectRegistry.upsert({
      projectId: NON_GIT_PROJECT,
      rootPath: NON_GIT_PROJECT,
      kind: "non_git",
      displayName: "non-git-project",
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
      archivedAt: null,
    });
    await workspaceRegistry.upsert({
      workspaceId: "ws-newer",
      projectId: NON_GIT_PROJECT,
      cwd: NON_GIT_PROJECT,
      kind: "directory",
      displayName: "newer",
      createdAt: "2026-03-02T00:00:00.000Z",
      updatedAt: "2026-03-02T00:00:00.000Z",
      archivedAt: null,
    });
    await workspaceRegistry.upsert({
      workspaceId: "ws-older",
      projectId: NON_GIT_PROJECT,
      cwd: NON_GIT_PROJECT,
      kind: "directory",
      displayName: "older",
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
      archivedAt: null,
    });

    await agentStorage.initialize();
    await agentStorage.upsert({
      id: "legacy-agent",
      provider: "codex",
      cwd: NON_GIT_PROJECT,
      createdAt: "2026-03-01T12:00:00.000Z",
      updatedAt: "2026-03-01T12:00:00.000Z",
      lastActivityAt: "2026-03-01T12:00:00.000Z",
      lastUserMessageAt: null,
      title: null,
      labels: {},
      lastStatus: "idle",
      lastModeId: null,
      config: null,
      runtimeInfo: { provider: "codex", sessionId: null },
      persistence: null,
      archivedAt: null,
    });

    await bootstrapWorkspaceRegistries({
      paseoHome,
      agentStorage,
      projectRegistry,
      workspaceRegistry,
      workspaceGitService,
      logger,
    });

    expect((await agentStorage.get("legacy-agent"))?.workspaceId).toBe("ws-older");
    expect(await workspaceRegistry.list()).toHaveLength(2);
  });

  test("migrated legacy agents stay owned by the deterministic workspace when a same-cwd workspace is added later", async () => {
    await projectRegistry.initialize();
    await workspaceRegistry.initialize();
    await projectRegistry.upsert({
      projectId: NON_GIT_PROJECT,
      rootPath: NON_GIT_PROJECT,
      kind: "non_git",
      displayName: "non-git-project",
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
      archivedAt: null,
    });
    await workspaceRegistry.upsert({
      workspaceId: "ws-original-owner",
      projectId: NON_GIT_PROJECT,
      cwd: NON_GIT_PROJECT,
      kind: "directory",
      displayName: "original",
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
      archivedAt: null,
    });

    await agentStorage.initialize();
    await agentStorage.upsert({
      id: "legacy-agent",
      provider: "codex",
      cwd: NON_GIT_PROJECT,
      createdAt: "2026-03-01T12:00:00.000Z",
      updatedAt: "2026-03-01T12:00:00.000Z",
      lastActivityAt: "2026-03-01T12:00:00.000Z",
      lastUserMessageAt: null,
      title: null,
      labels: {},
      lastStatus: "idle",
      lastModeId: null,
      config: null,
      runtimeInfo: { provider: "codex", sessionId: null },
      persistence: null,
      archivedAt: null,
    });

    await bootstrapWorkspaceRegistries({
      paseoHome,
      agentStorage,
      projectRegistry,
      workspaceRegistry,
      workspaceGitService,
      logger,
    });
    await workspaceRegistry.upsert({
      workspaceId: "ws-created-later",
      projectId: NON_GIT_PROJECT,
      cwd: NON_GIT_PROJECT,
      kind: "directory",
      displayName: "created later",
      createdAt: "2026-03-04T00:00:00.000Z",
      updatedAt: "2026-03-04T00:00:00.000Z",
      archivedAt: null,
    });
    await bootstrapWorkspaceRegistries({
      paseoHome,
      agentStorage,
      projectRegistry,
      workspaceRegistry,
      workspaceGitService,
      logger,
    });

    expect((await agentStorage.get("legacy-agent"))?.workspaceId).toBe("ws-original-owner");
    expect(await workspaceRegistry.get("ws-created-later")).toMatchObject({
      cwd: NON_GIT_PROJECT,
    });
  });

  test("preserves existing workspace IDs when only the projects file is missing", async () => {
    await workspaceRegistry.initialize();
    await workspaceRegistry.upsert({
      workspaceId: "ws-existing",
      projectId: NON_GIT_PROJECT,
      cwd: NON_GIT_PROJECT,
      kind: "directory",
      displayName: "non-git-project",
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
      archivedAt: null,
    });

    await agentStorage.initialize();
    await agentStorage.upsert({
      id: "agent-1",
      provider: "codex",
      cwd: NON_GIT_PROJECT,
      createdAt: "2026-03-02T00:00:00.000Z",
      updatedAt: "2026-03-02T00:00:00.000Z",
      lastActivityAt: "2026-03-02T00:00:00.000Z",
      lastUserMessageAt: null,
      title: null,
      labels: {},
      lastStatus: "idle",
      lastModeId: null,
      config: null,
      runtimeInfo: { provider: "codex", sessionId: null },
      persistence: null,
      archivedAt: null,
    });

    await bootstrapWorkspaceRegistries({
      paseoHome,
      agentStorage,
      projectRegistry,
      workspaceRegistry,
      workspaceGitService,
      logger,
    });

    const workspaces = await workspaceRegistry.list();
    expect(workspaces).toHaveLength(1);
    expect(workspaces[0]?.workspaceId).toBe("ws-existing");
    expect(workspaces[0]?.cwd).toBe(NON_GIT_PROJECT);

    const projects = await projectRegistry.list();
    expect(projects).toHaveLength(1);
    expect(projects[0]?.projectId).toBe(NON_GIT_PROJECT);
  });

  test("reconciles closed unarchived orphans in archived workspaces while preserving journal and tasks, and restores recoverable workspaces for open-question orphans", async () => {
    await projectRegistry.initialize();
    await workspaceRegistry.initialize();
    await agentStorage.initialize();

    await projectRegistry.upsert({
      projectId: "prj_active",
      rootPath: NON_GIT_PROJECT,
      kind: "non_git",
      displayName: "non-git-project",
      projectKey: `host:srv_local:${NON_GIT_PROJECT}`,
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
      archivedAt: null,
    });
    await workspaceRegistry.upsert({
      workspaceId: "wks_archived_closed",
      projectId: "prj_active",
      cwd: NON_GIT_PROJECT,
      kind: "directory",
      displayName: "Archived closed",
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-02T00:00:00.000Z",
      archivedAt: "2026-03-02T00:00:00.000Z",
    });
    await workspaceRegistry.upsert({
      workspaceId: "wks_archived_question",
      projectId: "prj_active",
      cwd: NON_GIT_PROJECT,
      kind: "directory",
      displayName: "Archived with open question",
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-02T00:00:00.000Z",
      archivedAt: "2026-03-02T00:00:00.000Z",
    });

    await agentStorage.upsert({
      id: "agent-closed-orphan",
      provider: "codex",
      cwd: NON_GIT_PROJECT,
      workspaceId: "wks_archived_closed",
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-03T00:00:00.000Z",
      lastActivityAt: "2026-03-03T00:00:00.000Z",
      lastUserMessageAt: null,
      title: "Closed orphan",
      labels: {},
      lastStatus: "closed",
      lastModeId: null,
      config: null,
      runtimeInfo: { provider: "codex", sessionId: null },
      persistence: null,
      archivedAt: null,
      requiresAttention: true,
      attentionReason: "finished",
      journal: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          sequence: 1,
          timestamp: "2026-03-01T01:00:00.000Z",
          text: "Recorded decision.",
        },
      ],
      tasks: [
        {
          id: "task-1",
          text: "Preserve task",
          status: "completed",
          source: "vorteo",
        },
      ],
    });
    await agentStorage.upsert({
      id: "agent-question-orphan",
      provider: "codex",
      cwd: NON_GIT_PROJECT,
      workspaceId: "wks_archived_question",
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-03T00:00:00.000Z",
      lastActivityAt: "2026-03-03T00:00:00.000Z",
      lastUserMessageAt: null,
      title: "Open question orphan",
      labels: {},
      lastStatus: "idle",
      lastModeId: null,
      config: null,
      runtimeInfo: { provider: "codex", sessionId: null },
      persistence: null,
      archivedAt: null,
      questions: [
        {
          id: "00000000-0000-4000-8000-000000000002",
          question: "Proceed with release?",
          why: "Owner decision required.",
          recommendedDefault: "Wait",
          status: "open",
          askedAt: "2026-03-03T00:00:00.000Z",
          updatedAt: "2026-03-03T00:00:00.000Z",
        },
      ],
    });

    const warnings: Array<Record<string, unknown>> = [];
    const auditLogger = {
      ...logger,
      warn: (obj: Record<string, unknown>) => {
        warnings.push(obj);
      },
      info: () => {},
      error: () => {},
      debug: () => {},
      trace: () => {},
      child: () => auditLogger,
    } as unknown as typeof logger;

    await bootstrapWorkspaceRegistries({
      paseoHome,
      agentStorage,
      projectRegistry,
      workspaceRegistry,
      workspaceGitService,
      logger: auditLogger,
    });

    const reconciledClosed = await agentStorage.get("agent-closed-orphan");
    expect(reconciledClosed?.archivedAt).toEqual(expect.any(String));
    expect(reconciledClosed?.requiresAttention).toBe(false);
    expect(reconciledClosed?.journal).toHaveLength(1);
    expect(reconciledClosed?.tasks).toHaveLength(1);
    expect(warnings).toContainEqual(
      expect.objectContaining({
        agentId: "agent-closed-orphan",
        workspaceId: "wks_archived_closed",
        action: "cascade_archived",
      }),
    );

    const restoredWorkspace = await workspaceRegistry.get("wks_archived_question");
    expect(restoredWorkspace?.archivedAt).toBeNull();
    expect((await agentStorage.get("agent-question-orphan"))?.archivedAt).toBeNull();
  });

  test("reconcileOrphanedWorkspaceAgents is deterministic for mixed closed and open-question orphans regardless of order, handles unrecoverable Case B, and preserves missing-workspace agents", async () => {
    await projectRegistry.initialize();
    await workspaceRegistry.initialize();
    await agentStorage.initialize();

    await projectRegistry.upsert({
      projectId: "prj_active",
      rootPath: NON_GIT_PROJECT,
      kind: "non_git",
      displayName: "non-git-project",
      projectKey: `host:srv_local:${NON_GIT_PROJECT}`,
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
      archivedAt: null,
    });
    const missingDir = path.join(tmpDir, "deleted-workspace-dir");
    await workspaceRegistry.upsert({
      workspaceId: "wks_mixed_a_first",
      projectId: "prj_active",
      cwd: NON_GIT_PROJECT,
      kind: "directory",
      displayName: "Mixed A first",
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-02T00:00:00.000Z",
      archivedAt: "2026-03-02T00:00:00.000Z",
    });
    await workspaceRegistry.upsert({
      workspaceId: "wks_mixed_b_first",
      projectId: "prj_active",
      cwd: NON_GIT_PROJECT,
      kind: "directory",
      displayName: "Mixed B first",
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-02T00:00:00.000Z",
      archivedAt: "2026-03-02T00:00:00.000Z",
    });
    await workspaceRegistry.upsert({
      workspaceId: "wks_unrecoverable_running",
      projectId: "prj_active",
      cwd: missingDir,
      kind: "directory",
      displayName: "Unrecoverable running",
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-02T00:00:00.000Z",
      archivedAt: "2026-03-02T00:00:00.000Z",
    });

    const openQuestion = {
      id: "00000000-0000-4000-8000-000000000099",
      question: "Keep going?",
      why: "Owner decision pending.",
      recommendedDefault: "Wait",
      status: "open" as const,
      askedAt: "2026-03-03T00:00:00.000Z",
      updatedAt: "2026-03-03T00:00:00.000Z",
    };

    const baseRecord = {
      provider: "codex" as const,
      cwd: NON_GIT_PROJECT,
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-03T00:00:00.000Z",
      lastActivityAt: "2026-03-03T00:00:00.000Z",
      lastUserMessageAt: null,
      title: "Orphan",
      labels: {},
      lastModeId: null,
      config: null,
      runtimeInfo: { provider: "codex" as const, sessionId: null },
      persistence: null,
      archivedAt: null,
    };

    // Order 1: closed id sorts before question id
    await agentStorage.upsert({
      ...baseRecord,
      id: "a-closed-first",
      workspaceId: "wks_mixed_a_first",
      lastStatus: "closed",
    });
    await agentStorage.upsert({
      ...baseRecord,
      id: "z-question-second",
      workspaceId: "wks_mixed_a_first",
      lastStatus: "idle",
      questions: [openQuestion],
    });

    // Order 2: question id sorts before closed id
    await agentStorage.upsert({
      ...baseRecord,
      id: "a-question-first",
      workspaceId: "wks_mixed_b_first",
      lastStatus: "idle",
      questions: [openQuestion],
    });
    await agentStorage.upsert({
      ...baseRecord,
      id: "z-closed-second",
      workspaceId: "wks_mixed_b_first",
      lastStatus: "closed",
    });

    // Unrecoverable Case B: running orphan whose directory no longer exists
    await agentStorage.upsert({
      ...baseRecord,
      id: "agent-unrecoverable-running",
      cwd: missingDir,
      workspaceId: "wks_unrecoverable_running",
      lastStatus: "running",
    });

    // Missing workspace record: must be preserved untouched
    await agentStorage.upsert({
      ...baseRecord,
      id: "agent-missing-workspace",
      workspaceId: "wks_does_not_exist",
      lastStatus: "closed",
    });

    const warnings: Array<Record<string, unknown>> = [];
    const errors: Array<Record<string, unknown>> = [];
    const auditLogger = {
      ...logger,
      warn: (obj: Record<string, unknown>) => warnings.push(obj),
      error: (obj: Record<string, unknown>) => errors.push(obj),
      info: () => {},
      debug: () => {},
      trace: () => {},
      child: () => auditLogger,
    } as unknown as typeof logger;

    const result = await reconcileOrphanedWorkspaceAgents({
      agentStorage,
      projectRegistry,
      workspaceRegistry,
      logger: auditLogger,
    });

    // Both mixed workspaces restore once and leave BOTH siblings unarchived deterministically.
    expect(result.restoredWorkspaceIds.sort()).toEqual(["wks_mixed_a_first", "wks_mixed_b_first"]);
    expect((await workspaceRegistry.get("wks_mixed_a_first"))?.archivedAt).toBeNull();
    expect((await workspaceRegistry.get("wks_mixed_b_first"))?.archivedAt).toBeNull();
    expect((await agentStorage.get("a-closed-first"))?.archivedAt).toBeNull();
    expect((await agentStorage.get("z-question-second"))?.archivedAt).toBeNull();
    expect((await agentStorage.get("a-question-first"))?.archivedAt).toBeNull();
    expect((await agentStorage.get("z-closed-second"))?.archivedAt).toBeNull();

    // Unrecoverable Case B is cascade-archived with explicit audit action.
    expect(result.cascadeArchivedAgentIds).toEqual(["agent-unrecoverable-running"]);
    expect((await agentStorage.get("agent-unrecoverable-running"))?.archivedAt).toEqual(
      expect.any(String),
    );
    expect(warnings).toContainEqual(
      expect.objectContaining({
        agentId: "agent-unrecoverable-running",
        workspaceId: "wks_unrecoverable_running",
        action: "cascade_archived_unrecoverable",
      }),
    );

    // Missing workspace orphan is preserved without deletion or archival.
    expect(result.missingWorkspaceAgentIds).toEqual(["agent-missing-workspace"]);
    expect((await agentStorage.get("agent-missing-workspace"))?.archivedAt).toBeNull();
    expect(errors).toContainEqual(
      expect.objectContaining({
        agentId: "agent-missing-workspace",
        workspaceId: "wks_does_not_exist",
        action: "missing_workspace_preserved",
      }),
    );
  });
});
