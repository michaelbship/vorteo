import { describe, expect, it, beforeEach } from "vitest";
import {
  clearAttachedNodes,
  getAttachedNodesSelection,
  setPrimaryNode,
  toggleAttachedNode,
} from "./attached-nodes-store";

describe("attached-nodes-store", () => {
  beforeEach(() => {
    clearAttachedNodes("srv_m2");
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
});
