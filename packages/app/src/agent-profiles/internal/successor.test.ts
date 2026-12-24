import { WorkspaceDescriptorPayloadSchema } from "@getpaseo/protocol/messages";
import { describe, expect, it, vi } from "vitest";
import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import {
  createProfileSuccessor,
  createEnvironmentProfileSuccessor,
  readProfileHandoff,
} from "./successor";

const source = {
  id: "source",
  workspaceId: "workspace",
  cwd: "/work",
  provider: "codex-one",
  title: "Fix tests",
  currentModeId: "auto-review",
  status: "idle",
  activeTurn: null,
  updatedAt: "2026-09-09T00:00:00Z",
} as AgentSnapshotPayload;
const profile = {
  id: "other",
  name: "Other account",
  provider: "codex-two",
  modeId: "full-access",
};
function client() {
  return {
    fetchAgents: vi.fn().mockResolvedValue({ entries: [] }),
    fetchAgentTimeline: vi.fn().mockResolvedValue({
      entries: [
        { item: { type: "user_message", text: "Fix tests" } },
        { item: { type: "tool_call", text: "secret tool result" } },
        { item: { type: "assistant_message", text: "First step completed" } },
      ],
    }),
    fetchAgent: vi.fn().mockResolvedValue({ agent: source }),
    getDaemonConfig: vi.fn().mockResolvedValue({ config: { agentProfiles: [profile] } }) as never,
    createAgent: vi.fn().mockResolvedValue({ id: "successor" }),
  };
}
describe("explicit preset handoff", () => {
  it("copies bounded recorded text and uses the selected profile permissions without waking the old task", async () => {
    const api = client();
    const context = await readProfileHandoff(api, source);
    await createProfileSuccessor(api, source, profile, context);
    expect(api.createAgent).toHaveBeenCalledOnce();
    const request = api.createAgent.mock.calls[0][0];
    expect(request.config).toMatchObject({
      profileId: "other",
      provider: "codex-two",
    });
    expect(request.config).not.toHaveProperty("modeId");
    expect(request.labels).toEqual({ "paseo:continued-from": "source" });
    expect(request.initialPrompt).toContain("First step completed");
    expect(request.initialPrompt).not.toContain("secret tool result");
  });
  it("rejects active or changed source tasks without starting a successor", async () => {
    const api = client();
    await expect(
      createProfileSuccessor(api, { ...source, status: "running" }, profile, "context"),
    ).rejects.toThrow("Stop");
    api.fetchAgent.mockResolvedValue({ agent: { ...source, updatedAt: "changed" } });
    await expect(createProfileSuccessor(api, source, profile, "context")).rejects.toThrow(
      "changed",
    );
    expect(api.createAgent).not.toHaveBeenCalled();
  });
  it("refuses handoff while a managed worker is active", async () => {
    const api = client();
    api.fetchAgents.mockResolvedValue({ entries: [{ id: "worker" }] });
    await expect(createProfileSuccessor(api, source, profile, "context")).rejects.toThrow(
      "active workers",
    );
    expect(api.createAgent).not.toHaveBeenCalled();
  });
  it("preserves attached execution nodes, primary node, and hostExcluded across handoffs", async () => {
    const api = client();
    const nodeSource = {
      ...source,
      attachedNodeIds: ["node_m5", "node_studio"],
      primaryNodeId: "node_m5",
      hostExcluded: true,
    } as AgentSnapshotPayload;
    api.fetchAgent.mockResolvedValue({ agent: nodeSource });
    await createProfileSuccessor(api, nodeSource, profile, "context");
    expect(api.createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        attachedNodeIds: ["node_m5", "node_studio"],
        primaryNodeId: "node_m5",
        hostExcluded: true,
      }),
    );
  });

  it("never widens legacy threads with undefined attachedNodeIds (S3)", async () => {
    const api = client();
    const legacySource = { ...source };
    delete (legacySource as { attachedNodeIds?: string[] }).attachedNodeIds;
    api.fetchAgent.mockResolvedValue({ agent: legacySource });
    await createProfileSuccessor(api, legacySource, profile, "Reviewed handoff");
    expect(api.createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        attachedNodeIds: [],
      }),
    );
  });
});

it("cross-environment handoff uses the reviewed destination workspace instead of the source path", async () => {
  const sourceApi = client();
  const destinationWorkspace = WorkspaceDescriptorPayloadSchema.parse({
    id: "destination-workspace",
    projectId: "destination-project",
    projectDisplayName: "Destination",
    projectRootPath: "/destination/project",
    workspaceDirectory: "/destination/worktree",
    projectKind: "git",
    workspaceKind: "worktree",
    name: "Destination work",
    status: "done",
    activityAt: null,
  });
  const destinationApi = {
    fetchWorkspaces: vi.fn(async () => ({
      requestId: "workspaces",
      entries: [destinationWorkspace],
      emptyProjects: [],
      pageInfo: { nextCursor: null, prevCursor: null, hasMore: false },
    })),
    getDaemonConfig: vi.fn(async () => ({
      config: { agentProfiles: [profile] },
    })) as never,
    createAgent: vi.fn(async () => ({
      ...source,
      id: "destination-successor",
      cwd: destinationWorkspace.workspaceDirectory,
      workspaceId: destinationWorkspace.id,
    })),
  };
  await createEnvironmentProfileSuccessor({
    sourceClient: sourceApi,
    destinationClient: destinationApi,
    source,
    sourceServerId: "source-server",
    profile,
    reviewedContext: "Reviewed context",
    workspaceId: destinationWorkspace.id,
  });
  expect(destinationApi.createAgent).toHaveBeenCalledWith(
    expect.objectContaining({
      workspaceId: "destination-workspace",
      attachedNodeIds: [],
      config: expect.objectContaining({
        cwd: "/destination/worktree",
        profileId: "other",
        provider: "codex-two",
      }),
      labels: { "paseo:continued-from": "source", "paseo:continued-from-server": "source-server" },
    }),
  );
  sourceApi.fetchAgent.mockResolvedValue({ agent: { ...source, updatedAt: "changed" } });
  await expect(
    createEnvironmentProfileSuccessor({
      sourceClient: sourceApi,
      destinationClient: destinationApi,
      source,
      sourceServerId: "source-server",
      profile,
      reviewedContext: "Reviewed context",
      workspaceId: destinationWorkspace.id,
    }),
  ).rejects.toThrow("source thread changed");
  expect(destinationApi.createAgent).toHaveBeenCalledOnce();
  sourceApi.fetchAgent.mockResolvedValue({ agent: source });
  destinationApi.fetchWorkspaces.mockResolvedValue({
    requestId: "workspaces",
    entries: [],
    emptyProjects: [],
    pageInfo: { nextCursor: null, prevCursor: null, hasMore: false },
  });
  await expect(
    createEnvironmentProfileSuccessor({
      sourceClient: sourceApi,
      destinationClient: destinationApi,
      source,
      sourceServerId: "source-server",
      profile,
      reviewedContext: "Reviewed context",
      workspaceId: destinationWorkspace.id,
    }),
  ).rejects.toThrow("destination workspace is no longer available");
  expect(destinationApi.createAgent).toHaveBeenCalledOnce();
});
