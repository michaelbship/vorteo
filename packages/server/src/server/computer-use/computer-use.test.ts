import type { NodeSummary } from "@getpaseo/protocol/nodes";
import { describe, expect, test, vi } from "vitest";
import type { PaseoToolResult } from "../agent/tools/types.js";
import type { NodeDesktopCallResult } from "../nodes/client.js";
import { ComputerUseBroker, type ComputerUseThreadScope } from "./broker.js";
import { COMPUTER_USE_FEATURE_ID, withComputerUseFeature } from "./feature.js";
import { extractMultipartBoundary, parseMultipartFormData } from "./multipart.js";
import { registerComputerUseTools } from "./tools.js";

function makeNode(overrides: Partial<NodeSummary> = {}): NodeSummary {
  return {
    nodeId: "node_m5",
    label: "M5 Max",
    endpoint: "m5.ts.net:9443",
    direction: "inbound",
    fingerprint: "aaaa1111bbbb2222cccc3333dddd4444",
    profile: "full-user",
    auditMode: "buffered",
    os: "darwin",
    arch: "arm64",
    version: "26.12.1900",
    channel: "beta",
    wireVersion: 1,
    status: "online",
    capabilities: ["exec", "desktop"],
    auditHeadSeq: 1,
    draining: false,
    desktop: {
      running: true,
      driverVersion: "0.78.0",
      tools: ["list_apps", "get_window_state", "click", "end_session"],
    },
    lastSeenAt: "2026-12-19T23:00:00.000Z",
    error: null,
    ...overrides,
  };
}

describe("multipart desktop response parser", () => {
  test("extracts JSON result and exact raw binary PNG bytes", () => {
    const boundary = "vorteoBoundary123";
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0x42]);
    const resultJson = JSON.stringify({
      content: [
        { type: "text", text: "Calculator" },
        { type: "image", mimeType: "image/png", part: "image-0", bytes: png.length },
      ],
    });
    const body = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="result"\r\nContent-Type: application/json\r\n\r\n${resultJson}\r\n`,
      ),
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="image-0"; filename="image-0.png"\r\nContent-Type: image/png\r\n\r\n`,
      ),
      png,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);

    expect(extractMultipartBoundary(`multipart/form-data; boundary="${boundary}"`)).toBe(boundary);
    const parts = parseMultipartFormData(body, boundary);
    expect(parts).toHaveLength(2);
    expect(parts[0]?.name).toBe("result");
    expect(parts[0]?.data.toString("utf8")).toBe(resultJson);
    expect(parts[1]?.name).toBe("image-0");
    expect(parts[1]?.contentType).toBe("image/png");
    expect(parts[1]?.data.equals(png)).toBe(true);
  });
});

describe("ComputerUseBroker and registerComputerUseTools", () => {
  function setupHarness(options: {
    nodes?: NodeSummary[];
    scopeByAgent?: Record<string, ComputerUseThreadScope>;
    desktopResult?: NodeDesktopCallResult;
    broker?: ComputerUseBroker;
  }) {
    let nowMs = 1_700_000_000_000;
    const broker = options.broker ?? new ComputerUseBroker({ now: () => nowMs });
    const nodes = options.nodes ?? [makeNode()];
    const desktopCalls: Array<{ nodeId: string; tool: string; args?: Record<string, unknown> }> =
      [];
    const registry = {
      listNodes: vi.fn(async () => nodes),
      refreshNodesByIds: vi.fn(async (ids: readonly string[]) =>
        nodes.filter((n) => ids.includes(n.nodeId)),
      ),
      getNode: vi.fn(async (id: string) => nodes.find((n) => n.nodeId === id) ?? null),
      desktopCall: vi.fn(
        async (
          nodeId: string,
          input: { tool: string; arguments?: Record<string, unknown> },
        ): Promise<NodeDesktopCallResult> => {
          desktopCalls.push({ nodeId, tool: input.tool, args: input.arguments });
          return (
            options.desktopResult ?? {
              response: { content: [{ type: "text", text: `ok:${input.tool}` }] },
              images: [],
            }
          );
        },
      ),
    };

    const registerForAgent = (agentId: string) => {
      const tools = new Map<string, (input: unknown, ctx?: unknown) => Promise<PaseoToolResult>>();
      registerComputerUseTools({
        registerTool: (name, _config, handler) => {
          tools.set(name, (input) => handler(input));
        },
        broker,
        resolveRegistry: () => registry,
        resolveScope: () => options.scopeByAgent?.[agentId] ?? null,
      });
      return tools;
    };

    return {
      broker,
      registry,
      desktopCalls,
      registerForAgent,
      advanceTime: (ms: number) => {
        nowMs += ms;
      },
    };
  }

  test("refuses computer_call when owner-only thread toggle is off and records audit denial", async () => {
    const node = makeNode();
    const { broker, desktopCalls, registerForAgent } = setupHarness({
      nodes: [node],
      scopeByAgent: {
        "agent-1": {
          agentId: "agent-1",
          workspaceId: "wks-1",
          computerUseEnabled: false,
          attachedNodeIds: [node.nodeId],
          attachedNodeFingerprints: { [node.nodeId]: node.fingerprint },
          primaryNodeId: node.nodeId,
        },
      },
    });
    const tools = registerForAgent("agent-1");

    const listed = await tools.get("computer_targets")!({}, {});
    expect(listed.content[0]).toEqual(
      expect.objectContaining({ type: "text", text: expect.stringContaining("OFF") }),
    );

    const res = await tools.get("computer_call")!({ target: "M5 Max", tool: "list_apps" }, {});
    expect(res.isError).toBe(true);
    expect(desktopCalls).toHaveLength(0);
    expect(broker.getAuditEntries().at(-1)).toMatchObject({
      decision: "denied",
      agentId: "agent-1",
      tool: "list_apps",
    });
  });

  test("targets node by name, enforces pinned cert and one-controller lease, and returns binary screenshots as MCP images", async () => {
    const node = makeNode();
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02]);
    const { broker, desktopCalls, registerForAgent } = setupHarness({
      nodes: [node],
      scopeByAgent: {
        "agent-a": {
          agentId: "agent-a",
          workspaceId: "wks-1",
          computerUseEnabled: true,
          attachedNodeIds: [node.nodeId],
          attachedNodeFingerprints: { [node.nodeId]: node.fingerprint },
          primaryNodeId: node.nodeId,
        },
        "agent-b": {
          agentId: "agent-b",
          workspaceId: "wks-2",
          computerUseEnabled: true,
          attachedNodeIds: [node.nodeId],
          attachedNodeFingerprints: { [node.nodeId]: node.fingerprint },
        },
        "agent-badpin": {
          agentId: "agent-badpin",
          workspaceId: "wks-3",
          computerUseEnabled: true,
          attachedNodeIds: [node.nodeId],
          attachedNodeFingerprints: { [node.nodeId]: "deadbeef" },
        },
      },
      desktopResult: {
        response: {
          content: [
            { type: "text", text: "Calculator window" },
            { type: "image", mimeType: "image/png", part: "image-0", bytes: png.length },
          ],
        },
        images: [{ part: "image-0", mimeType: "image/png", data: png }],
      },
    });

    const toolsA = registerForAgent("agent-a");
    const toolsB = registerForAgent("agent-b");
    const toolsBadPin = registerForAgent("agent-badpin");

    // Certificate fingerprint mismatch is refused.
    const badPinRes = await toolsBadPin.get("computer_call")!(
      { target: "M5 Max", tool: "get_window_state" },
      {},
    );
    expect(badPinRes.isError).toBe(true);
    expect(desktopCalls).toHaveLength(0);

    // Agent A targets by human label "M5 Max" and receives text + MCP image block.
    const callA = await toolsA.get("computer_call")!(
      { target: "M5 Max", tool: "get_window_state", arguments: { pid: 42 } },
      {},
    );
    expect(callA.isError).toBeUndefined();
    expect(callA.content).toEqual([
      { type: "text", text: "Calculator window" },
      { type: "image", data: png.toString("base64"), mimeType: "image/png" },
    ]);
    expect(broker.getAuditEntries().at(-1)).toMatchObject({
      decision: "allowed",
      targetId: "node_m5",
      imageCount: 1,
    });

    // Agent B is blocked by one-controller lease while Agent A holds the desktop.
    const callB = await toolsB.get("computer_call")!({ target: "node_m5", tool: "list_apps" }, {});
    expect(callB.isError).toBe(true);
    expect(callB.content[0]).toEqual(
      expect.objectContaining({
        type: "text",
        text: expect.stringContaining("currently controlled by another thread"),
      }),
    );

    // Agent A stops, releasing the lease immediately for Agent B.
    const stopA = await toolsA.get("computer_stop")!({ target: "M5 Max" }, {});
    expect(stopA.isError).toBeUndefined();
    const callBAfterStop = await toolsB.get("computer_call")!(
      { target: "node_m5", tool: "list_apps" },
      {},
    );
    expect(callBAfterStop.isError).toBeUndefined();
  });

  test("routes node browser tools with named profiles when browserEnabled is on, and refuses when off", async () => {
    const nodeBrowserOff = makeNode({
      nodeId: "node_off",
      label: "Linux Off",
      desktop: { running: true, driverVersion: "0.78.0", tools: ["list_apps"] },
    });
    const nodeBrowserOn = makeNode({
      nodeId: "node_on",
      label: "M5 Browser",
      desktop: {
        running: true,
        driverVersion: "0.78.0",
        tools: ["list_apps", "browser_prepare", "browser_navigate", "page"],
      },
    });
    const { desktopCalls, registerForAgent } = setupHarness({
      nodes: [nodeBrowserOff, nodeBrowserOn],
      scopeByAgent: {
        "agent-1": {
          agentId: "agent-1",
          workspaceId: "wks-1",
          computerUseEnabled: true,
          attachedNodeIds: [nodeBrowserOff.nodeId, nodeBrowserOn.nodeId],
          attachedNodeFingerprints: {
            [nodeBrowserOff.nodeId]: nodeBrowserOff.fingerprint,
            [nodeBrowserOn.nodeId]: nodeBrowserOn.fingerprint,
          },
        },
      },
    });
    const tools = registerForAgent("agent-1");

    // Node with browser off denies browser_navigate locally before hitting node.
    const denied = await tools.get("computer_call")!(
      { target: "Linux Off", tool: "browser_navigate", arguments: { url: "https://example.com" } },
      {},
    );
    expect(denied.isError).toBe(true);
    expect(desktopCalls).toHaveLength(0);

    // Node with browser on forwards browser_prepare with named profile cleanly.
    const ok = await tools.get("computer_call")!(
      {
        target: "M5 Browser",
        tool: "browser_prepare",
        arguments: { profile_mode: "isolated_named", profile_name: "lab-qa" },
      },
      {},
    );
    expect(ok.isError).toBeUndefined();
    expect(desktopCalls).toEqual([
      {
        nodeId: "node_on",
        tool: "browser_prepare",
        args: { profile_mode: "isolated_named", profile_name: "lab-qa" },
      },
    ]);
  });

  test("computer_stop enforces computerUseEnabled, active lease ownership, and pinned node certificate", async () => {
    const node = makeNode();
    const { broker, desktopCalls, registerForAgent } = setupHarness({
      nodes: [node],
      scopeByAgent: {
        "agent-off": {
          agentId: "agent-off",
          workspaceId: "wks-off",
          computerUseEnabled: false,
          attachedNodeIds: [node.nodeId],
          attachedNodeFingerprints: { [node.nodeId]: node.fingerprint },
        },
        "agent-owner": {
          agentId: "agent-owner",
          workspaceId: "wks-1",
          computerUseEnabled: true,
          attachedNodeIds: [node.nodeId],
          attachedNodeFingerprints: { [node.nodeId]: node.fingerprint },
          primaryNodeId: node.nodeId,
        },
        "agent-other": {
          agentId: "agent-other",
          workspaceId: "wks-2",
          computerUseEnabled: true,
          attachedNodeIds: [node.nodeId],
          attachedNodeFingerprints: { [node.nodeId]: node.fingerprint },
        },
        "agent-badpin": {
          agentId: "agent-badpin",
          workspaceId: "wks-3",
          computerUseEnabled: true,
          attachedNodeIds: [node.nodeId],
          attachedNodeFingerprints: { [node.nodeId]: "deadbeef" },
        },
      },
    });

    const toolsOff = registerForAgent("agent-off");
    const toolsOwner = registerForAgent("agent-owner");
    const toolsOther = registerForAgent("agent-other");
    const toolsBadPin = registerForAgent("agent-badpin");

    // 1. Thread with computerUseEnabled=false cannot stop a target or dispatch end_session.
    const offRes = await toolsOff.get("computer_stop")!({ target: "M5 Max" }, {});
    expect(offRes.isError).toBe(true);
    expect(desktopCalls).toHaveLength(0);

    // Acquire active lease as agent-owner.
    const startRes = await toolsOwner.get("computer_call")!(
      { target: "M5 Max", tool: "list_apps" },
      {},
    );
    expect(startRes.isError).toBeUndefined();
    expect(desktopCalls).toHaveLength(1);

    // 2. Another thread cannot forcibly terminate agent-owner's active lease or dispatch end_session.
    const hijackRes = await toolsOther.get("computer_stop")!({ target: "M5 Max" }, {});
    expect(hijackRes.isError).toBe(true);
    expect(broker.getActiveController(node.nodeId)?.agentId).toBe("agent-owner");
    expect(desktopCalls).toHaveLength(1);

    // Owner stops its own session cleanly.
    const ownerStop = await toolsOwner.get("computer_stop")!({ target: "M5 Max" }, {});
    expect(ownerStop.isError).toBeUndefined();
    expect(broker.getActiveController(node.nodeId)).toBeNull();
    expect(desktopCalls).toHaveLength(2);
    expect(desktopCalls[1]).toMatchObject({ nodeId: node.nodeId, tool: "end_session" });

    // 3. Thread with mismatched certificate pin cannot dispatch end_session to the replaced node.
    const badPinStop = await toolsBadPin.get("computer_stop")!({ target: "M5 Max" }, {});
    expect(badPinStop.isError).toBe(true);
    expect(desktopCalls).toHaveLength(2);
  });

  test("withComputerUseFeature appends a single owner-only toggle", () => {
    const once = withComputerUseFeature([], true);
    expect(once).toHaveLength(1);
    expect(once[0]).toMatchObject({ id: COMPUTER_USE_FEATURE_ID, type: "toggle", value: true });
    const twice = withComputerUseFeature(once, false);
    expect(twice).toHaveLength(1);
    expect(twice[0]).toMatchObject({ id: COMPUTER_USE_FEATURE_ID, value: false });
  });
});
