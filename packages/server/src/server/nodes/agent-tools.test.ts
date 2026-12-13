import { describe, expect, it, vi } from "vitest";
import { registerExecutionNodeTools } from "./agent-tools.js";
import type { ExecutionNodeRegistry } from "./registry.js";
import type { PaseoToolConfig, PaseoToolResult } from "../agent/tools/types.js";
import { executionNodesGuidance } from "../agent/system-prompt.js";
import { resolveThreadExecutionNodeBinding } from "../session.js";

describe("registerExecutionNodeTools", () => {
  it("registers node_status, node_exec, node_fs, and node_transfer and enforces attachedNodeIds scoping", async () => {
    const handlers = new Map<
      string,
      { config: PaseoToolConfig; handler: (input: unknown) => Promise<PaseoToolResult> }
    >();
    const registerTool = (
      name: string,
      config: PaseoToolConfig,
      handler: (input: unknown) => Promise<PaseoToolResult>,
    ) => {
      handlers.set(name, { config, handler });
    };

    const fakeRegistry = {
      listNodes: vi.fn().mockResolvedValue([
        { nodeId: "node_m5", label: "M5 Max", status: "online" },
        { nodeId: "node_studio", label: "Mac Studio", status: "online" },
        { nodeId: "node_other", label: "Unattached Box", status: "online" },
      ]),
      execStart: vi.fn().mockResolvedValue({ jobId: "job_1", state: "running" }),
      fsOp: vi.fn().mockResolvedValue({ path: "/work/a.txt", content: "ok" }),
      transferPull: vi.fn().mockResolvedValue({ transferId: "xfer_1", bytes: 12, sha256: "abc" }),
    } as unknown as ExecutionNodeRegistry;

    registerExecutionNodeTools(registerTool, fakeRegistry, {
      hostId: "srv_m2",
      callerAgentId: "agent_mira",
      resolveScope: () => ({
        workspaceId: "ws_cinema",
        attachedNodeIds: ["node_m5", "node_studio"],
        primaryNodeId: "node_m5",
      }),
    });

    expect(Array.from(handlers.keys())).toEqual([
      "node_status",
      "node_exec",
      "node_fs",
      "node_transfer",
    ]);

    // node_status filters to attachedNodeIds and reports primaryNodeId
    const statusRes = await handlers.get("node_status")!.handler({});
    expect(statusRes.structuredContent).toEqual({
      primaryNodeId: "node_m5",
      attachedNodeIds: ["node_m5", "node_studio"],
      nodes: [
        { nodeId: "node_m5", label: "M5 Max", status: "online" },
        { nodeId: "node_studio", label: "Mac Studio", status: "online" },
      ],
    });

    // Attached node succeeds with full attribution
    await handlers.get("node_exec")!.handler({
      nodeId: "node_studio",
      action: "start",
      command: "ffmpeg -version",
      priority: "normal",
    });
    expect(fakeRegistry.execStart).toHaveBeenCalledWith(
      "node_studio",
      expect.objectContaining({
        command: "ffmpeg -version",
        attribution: expect.objectContaining({
          hostId: "srv_m2",
          workspaceId: "ws_cinema",
          agentId: "agent_mira",
        }),
      }),
    );

    // Unattached node is rejected cleanly
    await expect(
      handlers.get("node_fs")!.handler({
        nodeId: "node_other",
        action: "read",
        path: "/etc/passwd",
      }),
    ).rejects.toThrow(/not attached to this workspace/i);
  });

  it("normalizes, inherits, and scopes thread execution node bindings", () => {
    expect(
      resolveThreadExecutionNodeBinding({
        attachedNodeIds: ["node_studio", "node_studio"],
        primaryNodeId: "node_m5",
      }),
    ).toEqual({
      attachedNodeIds: ["node_m5", "node_studio"],
      primaryNodeId: "node_m5",
    });

    // Subagent without explicit nodes inherits parent scope
    expect(
      resolveThreadExecutionNodeBinding(
        {},
        { attachedNodeIds: ["node_m5", "node_studio"], primaryNodeId: "node_m5" },
      ),
    ).toEqual({
      attachedNodeIds: ["node_m5", "node_studio"],
      primaryNodeId: "node_m5",
    });

    // Subagent cannot escalate beyond parent's attached nodes
    expect(
      resolveThreadExecutionNodeBinding(
        { attachedNodeIds: ["node_studio", "node_unauth"], primaryNodeId: "node_unauth" },
        { attachedNodeIds: ["node_m5", "node_studio"], primaryNodeId: "node_m5" },
      ),
    ).toEqual({
      attachedNodeIds: ["node_studio"],
    });
  });

  it("emits primary and attached node guidance only when nodes are configured", () => {
    expect(executionNodesGuidance({})).toBeUndefined();
    const guidance = executionNodesGuidance({
      primaryNodeId: "node_m5",
      attachedNodeIds: ["node_m5", "node_studio"],
    });
    expect(guidance).toContain("Primary Execution Node: node_m5");
    expect(guidance).toContain("Attached Execution Nodes: node_m5, node_studio");
  });
});
