import { describe, expect, it, beforeEach } from "vitest";
import {
  clearAttachedNodes,
  getAttachedNodesSelection,
  pruneAttachedNodes,
  removeAttachedNode,
  setPrimaryNode,
  toggleAttachedNode,
} from "./attached-nodes-store";

describe("attached-nodes-store", () => {
  beforeEach(() => {
    clearAttachedNodes("srv_m2");
    clearAttachedNodes("srv_other");
  });

  it("supports attaching multiple nodes simultaneously and designating a primary node", () => {
    expect(getAttachedNodesSelection("srv_m2")).toEqual({
      attachedNodeIds: [],
      primaryNodeId: null,
    });

    toggleAttachedNode("srv_m2", "node_m5");
    toggleAttachedNode("srv_m2", "node_studio");
    expect(getAttachedNodesSelection("srv_m2")).toEqual({
      attachedNodeIds: ["node_m5", "node_studio"],
      primaryNodeId: null,
    });

    setPrimaryNode("srv_m2", "node_m5");
    expect(getAttachedNodesSelection("srv_m2")).toEqual({
      attachedNodeIds: ["node_m5", "node_studio"],
      primaryNodeId: "node_m5",
    });

    // Setting a not-yet-attached node as primary attaches it automatically.
    setPrimaryNode("srv_m2", "node_linux");
    expect(getAttachedNodesSelection("srv_m2")).toEqual({
      attachedNodeIds: ["node_m5", "node_studio", "node_linux"],
      primaryNodeId: "node_linux",
    });

    // Detaching the primary node clears primaryNodeId cleanly.
    toggleAttachedNode("srv_m2", "node_linux");
    expect(getAttachedNodesSelection("srv_m2")).toEqual({
      attachedNodeIds: ["node_m5", "node_studio"],
      primaryNodeId: null,
    });
  });

  it("clears attached nodes for a host without affecting other hosts", () => {
    toggleAttachedNode("srv_m2", "node_m5");
    setPrimaryNode("srv_m2", "node_m5");
    toggleAttachedNode("srv_other", "node_gpu");
    setPrimaryNode("srv_other", "node_gpu");

    clearAttachedNodes("srv_m2");

    expect(getAttachedNodesSelection("srv_m2")).toEqual({
      attachedNodeIds: [],
      primaryNodeId: null,
    });
    expect(getAttachedNodesSelection("srv_other")).toEqual({
      attachedNodeIds: ["node_gpu"],
      primaryNodeId: "node_gpu",
    });
  });

  it("prunes deleted node IDs and clears primaryNodeId if the primary node was deleted", () => {
    toggleAttachedNode("srv_m2", "node_m5");
    toggleAttachedNode("srv_m2", "node_studio");
    setPrimaryNode("srv_m2", "node_m5");

    // Pruning with all current nodes still present is a no-op.
    const before = getAttachedNodesSelection("srv_m2");
    expect(pruneAttachedNodes("srv_m2", ["node_m5", "node_studio", "node_extra"])).toBe(before);

    // Pruning when the primary node was deleted drops it and clears primaryNodeId.
    expect(pruneAttachedNodes("srv_m2", ["node_studio"])).toEqual({
      attachedNodeIds: ["node_studio"],
      primaryNodeId: null,
    });

    // Pruning when all attached nodes were deleted resets to empty.
    expect(pruneAttachedNodes("srv_m2", [])).toEqual({
      attachedNodeIds: [],
      primaryNodeId: null,
    });
  });

  it("removes a single deleted node ID and preserves remaining selections", () => {
    toggleAttachedNode("srv_m2", "node_m5");
    toggleAttachedNode("srv_m2", "node_studio");
    setPrimaryNode("srv_m2", "node_studio");

    expect(removeAttachedNode("srv_m2", "node_missing")).toEqual({
      attachedNodeIds: ["node_m5", "node_studio"],
      primaryNodeId: "node_studio",
    });

    expect(removeAttachedNode("srv_m2", "node_studio")).toEqual({
      attachedNodeIds: ["node_m5"],
      primaryNodeId: null,
    });

    expect(removeAttachedNode("srv_m2", "node_m5")).toEqual({
      attachedNodeIds: [],
      primaryNodeId: null,
    });
  });
});
