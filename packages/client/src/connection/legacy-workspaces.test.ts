import { describe, expect, test } from "vitest";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { LegacyWorkspaces } from "./legacy-workspaces.js";

type AgentEntry = Extract<
  SessionOutboundMessage,
  { type: "fetch_agents_response" }
>["payload"]["entries"][number];

function makeEntry(id: string, overrides: Partial<AgentEntry["agent"]> = {}): AgentEntry {
  return {
    agent: {
      id,
      provider: "claude",
      cwd: "/repo/app",
      workspaceId: "/repo/app",
      model: null,
      createdAt: "2026-12-15T08:00:00.000Z",
      updatedAt: "2026-12-15T08:05:00.000Z",
      lastUserMessageAt: "2026-12-15T08:00:00.000Z",
      status: "error",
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
      title: id,
      labels: {},
      requiresAttention: false,
      attentionReason: "error",
      attentionTimestamp: "2026-12-15T08:05:00.000Z",
      archivedAt: null,
      ...overrides,
    },
    project: {
      projectKey: "proj-1",
      projectName: "App",
      checkout: {
        cwd: "/repo/app",
        repoRoot: "/repo/app",
        mainRepoRoot: "/repo/app",
        worktreeRoot: null,
        isGit: true,
        isWorktree: false,
        currentBranch: "main",
        remoteUrl: null,
        isDirty: false,
        aheadOfOrigin: 0,
        behindOfOrigin: 0,
      },
    },
  } as unknown as AgentEntry;
}

describe("LegacyWorkspaces quotaHold parity", () => {
  test("picks the earliest resetsAt across quota-held agents in the same workspace and preserves newest timestamps", () => {
    const legacy = new LegacyWorkspaces();
    const workspaces = legacy.read(
      [
        makeEntry("later", {
          provider: "codex",
          updatedAt: "2026-12-15T08:10:00.000Z",
          usageLimitHold: {
            stoppedAt: "2026-12-15T08:02:00.000Z",
            resetsAt: "2026-12-15T18:00:00.000Z",
            attempts: 0,
          },
        }),
        makeEntry("unknown-reset", {
          provider: "claude",
          updatedAt: "2026-12-15T08:12:00.000Z",
          usageLimitHold: {
            stoppedAt: "2026-12-15T08:06:00.000Z",
            attempts: 0,
          },
        }),
        makeEntry("earlier", {
          provider: "claude",
          updatedAt: "2026-12-15T08:15:00.000Z",
          usageLimitHold: {
            stoppedAt: "2026-12-15T08:04:00.000Z",
            resetsAt: "2026-12-15T15:00:00.000Z",
            attempts: 0,
          },
        }),
      ],
      true,
    );

    expect(workspaces).toHaveLength(1);
    expect(workspaces[0]?.status).toBe("done");
    expect(workspaces[0]?.quotaHold).toEqual({
      resetsAt: "2026-12-15T15:00:00.000Z",
      provider: "claude",
    });
    expect(workspaces[0]?.statusEnteredAt).toBe("2026-12-15T08:06:00.000Z");
    expect(workspaces[0]?.activityAt).toBe("2026-12-15T08:15:00.000Z");
  });
});
