import { describe, expect, it } from "vitest";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import type { WorkspaceAgentActivity } from "@/utils/workspace-agent-activity";
import { deriveEffectiveWorkspaceStatus } from "./index";

function workspace(
  status: WorkspaceDescriptor["status"],
  statusEnteredAt = new Date("2026-06-01T10:00:00.000Z"),
): WorkspaceDescriptor {
  return {
    id: "ws-1",
    name: "feature",
    title: null,
    cwd: "/repo/feature",
    projectId: "proj-1",
    projectDisplayName: "Vorteo",
    projectCustomName: null,
    status,
    statusEnteredAt,
  } as unknown as WorkspaceDescriptor;
}

describe("deriveEffectiveWorkspaceStatus", () => {
  it("elevates a server-running workspace to needs_input when client activity reports needs_input", () => {
    const enteredAt = new Date("2026-06-01T10:05:00.000Z");
    const activity = new Map<string, WorkspaceAgentActivity>([
      ["ws-1", { agentId: "subagent-1", status: "needs_input", enteredAt }],
    ]);

    expect(
      deriveEffectiveWorkspaceStatus({
        serverId: "host-a",
        workspace: workspace("running"),
        workspaceAgentActivity: activity,
      }),
    ).toEqual({
      agentId: "subagent-1",
      status: "needs_input",
      enteredAt,
    });
  });

  it("preserves server statusEnteredAt when the workspace is already in needs_input", () => {
    const serverEnteredAt = new Date("2026-06-01T10:00:00.000Z");
    const activity = new Map<string, WorkspaceAgentActivity>([
      [
        "ws-1",
        {
          agentId: "root-1",
          status: "needs_input",
          enteredAt: new Date("2026-06-01T10:05:00.000Z"),
        },
      ],
    ]);

    expect(
      deriveEffectiveWorkspaceStatus({
        serverId: "host-a",
        workspace: workspace("needs_input", serverEnteredAt),
        workspaceAgentActivity: activity,
      }),
    ).toEqual({
      status: "needs_input",
      enteredAt: serverEnteredAt,
    });
  });

  it("keeps server running status when client activity is not needs_input", () => {
    const serverEnteredAt = new Date("2026-06-01T10:00:00.000Z");
    const activity = new Map<string, WorkspaceAgentActivity>([
      [
        "ws-1",
        {
          agentId: "root-1",
          status: "done",
          enteredAt: new Date("2026-06-01T10:05:00.000Z"),
        },
      ],
    ]);

    expect(
      deriveEffectiveWorkspaceStatus({
        serverId: "host-a",
        workspace: workspace("running", serverEnteredAt),
        workspaceAgentActivity: activity,
      }),
    ).toEqual({
      status: "running",
      enteredAt: serverEnteredAt,
    });
  });
});
