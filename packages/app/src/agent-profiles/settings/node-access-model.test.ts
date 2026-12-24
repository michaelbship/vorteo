import { describe, expect, it } from "vitest";
import type { NodeSummary } from "@getpaseo/protocol/nodes";
import { editSharedProfile } from "./shared-profile-edits";
import {
  buildNodeAccessCards,
  describeProfileNodeAccess,
  makeLinkedNodePrimary,
  makeMainHostPrimary,
  setNodeAccessMode,
  toggleLinkedNode,
  toggleMainHost,
  orderNodeAccessCards,
  reorderSelectedNodes,
} from "./node-access-model";

function makeNode(
  overrides: Partial<NodeSummary> & { nodeId: string; label: string },
): NodeSummary {
  return {
    endpoint: "https://node.local",
    direction: "both",
    fingerprint: "fp",
    profile: "full-user",
    auditMode: "buffered",
    os: "darwin",
    arch: "arm64",
    version: "26.12.1403",
    channel: "stable",
    wireVersion: 1,
    status: "online",
    capabilities: [],
    auditHeadSeq: 0,
    draining: false,
    lastSeenAt: null,
    error: null,
    ...overrides,
  };
}

describe("node-access-model", () => {
  const macStudio = makeNode({
    nodeId: "studio-box",
    label: "Studio Box",
    profile: "full-user",
    status: "online",
  });
  const buildBox = makeNode({
    nodeId: "build-box",
    label: "Build Box",
    profile: "scoped-user",
    status: "offline",
  });

  it("defaults omitted nodeAccess to Home selected and primary", () => {
    const cards = buildNodeAccessCards({
      nodeAccess: undefined,
      nodes: [macStudio, buildBox],
    });
    expect(cards.map((c) => [c.id, c.selected, c.isPrimary, c.tierLabel, c.statusLabel])).toEqual([
      ["main-host", true, true, "Full access", "Online"],
      ["studio-box", false, false, "Full access", "Online"],
      ["build-box", false, false, "Workspace only", "Offline"],
    ]);
    expect(describeProfileNodeAccess(undefined, [macStudio, buildBox])).toBe("Home");
  });

  it("switches cleanly between None (Chat only) and Selected nodes", () => {
    expect(setNodeAccessMode(undefined, "none")).toEqual({ mode: "none" });
    expect(setNodeAccessMode({ mode: "none" }, "selected")).toEqual({
      mode: "selected",
      includeMainHost: true,
    });
    expect(describeProfileNodeAccess({ mode: "none" })).toBe("None (Chat only)");
  });

  it("toggles linked nodes, switches Primary star, and promotes remaining node when unchecking primary", () => {
    let access = toggleLinkedNode(undefined, "studio-box");
    expect(access).toEqual({
      mode: "selected",
      includeMainHost: true,
      nodeIds: ["studio-box"],
    });

    access = makeLinkedNodePrimary(access, "studio-box");
    expect(access).toEqual({
      mode: "selected",
      includeMainHost: true,
      nodeIds: ["studio-box"],
      primaryNodeId: "studio-box",
    });

    const cards = buildNodeAccessCards({ nodeAccess: access, nodes: [macStudio, buildBox] });
    expect(cards[0]).toMatchObject({
      id: "main-host",
      selected: true,
      isPrimary: false,
      canMakePrimary: true,
    });
    expect(cards[1]).toMatchObject({
      id: "studio-box",
      selected: true,
      isPrimary: true,
      canMakePrimary: false,
    });

    access = makeMainHostPrimary(access);
    expect(access).toEqual({
      mode: "selected",
      includeMainHost: true,
      nodeIds: ["studio-box"],
    });

    // Unchecking Home promotes mac-studio to primary.
    access = toggleMainHost(access);
    expect(access).toEqual({
      mode: "selected",
      includeMainHost: false,
      nodeIds: ["studio-box"],
      primaryNodeId: "studio-box",
    });

    // Unchecking the last remaining node fails closed to None (Chat only).
    access = toggleLinkedNode(access, "studio-box");
    expect(access).toEqual({ mode: "none" });
  });

  it("renders removed/unknown saved node IDs gracefully with Unavailable status", () => {
    const cards = buildNodeAccessCards({
      nodeAccess: {
        mode: "selected",
        includeMainHost: true,
        nodeIds: ["removed-gpu"],
        primaryNodeId: "removed-gpu",
      },
      nodes: [macStudio],
    });
    const removed = cards.find((c) => c.id === "removed-gpu");
    expect(removed).toMatchObject({
      id: "removed-gpu",
      label: "removed-gpu",
      online: false,
      statusLabel: "Unavailable",
      selected: true,
      isPrimary: true,
      missing: true,
    });
  });

  it("clears stale nodeAccess in editSharedProfile when value omits nodeAccess", () => {
    const edited = editSharedProfile(
      {
        defaults: {},
        preferredModels: [],
        preferredThinkingOptions: [],
        defaultWorkflowId: null,
        workflows: [
          {
            id: "shared-profile/claude/chat",
            name: "Chat",
            provider: "claude",
            nodeAccess: { mode: "none" },
          },
        ],
      },
      "shared-profile/claude/chat",
      "claude",
      {
        name: "Chat",
        provider: "claude",
        model: "claude-opus-4-6",
      },
    );
    expect(edited.nodeAccess).toBeUndefined();
    expect("nodeAccess" in edited).toBe(false);
  });
});

it("saves a dragged node order, with the top node as the primary", () => {
  const access = {
    mode: "selected" as const,
    includeMainHost: true,
    nodeIds: ["a", "b"],
  };
  const dragged = reorderSelectedNodes(access, ["b", "main-host", "a"]);
  expect(dragged).toEqual({
    mode: "selected",
    includeMainHost: true,
    nodeIds: ["b", "a"],
    primaryNodeId: "b",
  });
  // Home on top is the primary again, and the linked order is kept.
  expect(reorderSelectedNodes(dragged, ["main-host", "b", "a"])).toEqual({
    mode: "selected",
    includeMainHost: true,
    nodeIds: ["b", "a"],
  });
  const cards = buildNodeAccessCards({ nodeAccess: dragged, nodes: [] });
  expect(orderNodeAccessCards(cards, dragged).selected.map((card) => card.id)).toEqual([
    "b",
    "a",
    "main-host",
  ]);
});
