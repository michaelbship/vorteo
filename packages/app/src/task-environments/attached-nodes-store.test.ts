import { describe, expect, it, beforeEach } from "vitest";
import {
  clearAttachedNodes,
  getAttachedNodesSelection,
  pruneAttachedNodes,
  removeAttachedNode,
  replaceDraftAttachedNodeOptions,
  resetAttachedNodesStore,
  resolveDraftNodeCreationPayload,
  setHostAsPrimary,
  setHostExecution,
  setKnownNodes,
  setPrimaryNode,
  toggleAttachedNode,
  toggleHostExecution,
} from "./attached-nodes-store";

describe("attached-nodes-store", () => {
  beforeEach(() => {
    resetAttachedNodesStore("srv_m2");
    resetAttachedNodesStore("srv_other");
  });

  it("defaults new workspaces to all known nodes (online or offline) unless manually excluded", () => {
    setKnownNodes("srv_m2", ["node_m5", "node_studio"]);
    expect(getAttachedNodesSelection("srv_m2")).toEqual({
      includeHost: true,
      knownNodeIds: ["node_m5", "node_studio"],
      excludedNodeIds: [],
      attachedNodeIds: ["node_m5", "node_studio"],
      primaryNodeId: null,
      explicit: false,
    });
    expect(resolveDraftNodeCreationPayload("srv_m2")).toEqual({
      attachedNodeIds: ["node_m5", "node_studio"],
    });

    // Manually disabling M5 excludes only M5 while keeping Studio attached.
    toggleAttachedNode("srv_m2", "node_m5");
    expect(getAttachedNodesSelection("srv_m2").attachedNodeIds).toEqual(["node_studio"]);
    expect(resolveDraftNodeCreationPayload("srv_m2")).toEqual({
      attachedNodeIds: ["node_studio"],
    });

    // Manually disabling all nodes sends explicit attachedNodeIds: [] so the server does not re-attach them.
    toggleAttachedNode("srv_m2", "node_studio");
    expect(resolveDraftNodeCreationPayload("srv_m2")).toEqual({
      attachedNodeIds: [],
    });

    // Clearing after thread creation resets user overrides while keeping all known nodes defaulted on.
    clearAttachedNodes("srv_m2");
    expect(getAttachedNodesSelection("srv_m2").attachedNodeIds).toEqual(["node_m5", "node_studio"]);
    expect(getAttachedNodesSelection("srv_m2").explicit).toBe(false);
  });

  it("supports exclusive Primary switching and independent Host toggling", () => {
    setKnownNodes("srv_m2", ["node_m5", "node_studio"]);

    // Promote M5 to Primary while Host stays included as burst.
    setPrimaryNode("srv_m2", "node_m5");
    expect(getAttachedNodesSelection("srv_m2")).toMatchObject({
      includeHost: true,
      attachedNodeIds: ["node_m5", "node_studio"],
      primaryNodeId: "node_m5",
    });

    // Promote Studio to Primary; M5 is demoted automatically.
    setPrimaryNode("srv_m2", "node_studio");
    expect(getAttachedNodesSelection("srv_m2").primaryNodeId).toBe("node_studio");

    // Promote Host back to Primary.
    setHostAsPrimary("srv_m2");
    expect(getAttachedNodesSelection("srv_m2")).toMatchObject({
      includeHost: true,
      primaryNodeId: null,
    });

    // Deselecting Host promotes the first remaining attached node to Primary.
    toggleHostExecution("srv_m2");
    expect(getAttachedNodesSelection("srv_m2")).toMatchObject({
      includeHost: false,
      attachedNodeIds: ["node_m5", "node_studio"],
      primaryNodeId: "node_m5",
    });
    expect(resolveDraftNodeCreationPayload("srv_m2")).toEqual({
      attachedNodeIds: ["node_m5", "node_studio"],
      primaryNodeId: "node_m5",
      hostExcluded: true,
    });

    // Deselecting the primary remote node while Host is off shifts Primary to the next node.
    toggleAttachedNode("srv_m2", "node_m5");
    expect(getAttachedNodesSelection("srv_m2")).toMatchObject({
      includeHost: false,
      attachedNodeIds: ["node_studio"],
      primaryNodeId: "node_studio",
    });

    // Re-enabling Host keeps Studio primary until Host is made primary explicitly.
    setHostExecution("srv_m2", true);
    expect(getAttachedNodesSelection("srv_m2").includeHost).toBe(true);
  });

  it("prunes deleted node IDs and clears primaryNodeId if the primary node was deleted", () => {
    setKnownNodes("srv_m2", ["node_m5", "node_studio"]);
    setPrimaryNode("srv_m2", "node_m5");

    const before = getAttachedNodesSelection("srv_m2");
    expect(pruneAttachedNodes("srv_m2", ["node_m5", "node_studio", "node_extra"])).toBe(before);

    expect(pruneAttachedNodes("srv_m2", ["node_studio"])).toMatchObject({
      attachedNodeIds: ["node_studio"],
      primaryNodeId: null,
    });

    expect(pruneAttachedNodes("srv_m2", [])).toMatchObject({
      attachedNodeIds: [],
      primaryNodeId: null,
    });
  });

  it("removes a single deleted node ID and preserves remaining selections", () => {
    setKnownNodes("srv_m2", ["node_m5", "node_studio"]);
    setPrimaryNode("srv_m2", "node_studio");

    expect(removeAttachedNode("srv_m2", "node_missing").attachedNodeIds).toEqual([
      "node_m5",
      "node_studio",
    ]);
    expect(removeAttachedNode("srv_m2", "node_studio")).toMatchObject({
      attachedNodeIds: ["node_m5"],
      primaryNodeId: null,
    });
  });

  it("replaces stale options with the final draft Node selection", () => {
    const request = {
      title: "Draft",
      attachedNodeIds: ["removed-node", "current-node"],
      primaryNodeId: "removed-node",
      hostExcluded: true,
    };
    setKnownNodes("srv_m2", ["current-node"]);
    expect(replaceDraftAttachedNodeOptions(request, "srv_m2")).toEqual({
      title: "Draft",
      attachedNodeIds: ["current-node"],
    });

    setKnownNodes("srv_m2", []);
    clearAttachedNodes("srv_m2");
    expect(replaceDraftAttachedNodeOptions(request, "srv_m2")).toEqual({ title: "Draft" });
  });

  it("capability-gates default-all and hostExcluded against older daemons (S1/S2)", () => {
    setKnownNodes("srv_old", ["node_m5", "node_studio"]);

    // Daemon without executionNodes support receives nothing
    expect(
      resolveDraftNodeCreationPayload("srv_old", {
        supportsExecutionNodes: false,
        supportsLiveAttach: false,
      }),
    ).toEqual({});

    // Older daemon with executionNodes but without executionNodesLiveAttach does NOT get silent default-all
    expect(
      resolveDraftNodeCreationPayload("srv_old", {
        supportsExecutionNodes: true,
        supportsLiveAttach: false,
      }),
    ).toEqual({});

    // Explicit user toggle on older daemon sends only attachedNodeIds + primaryNodeId (omits hostExcluded)
    toggleHostExecution("srv_old");
    expect(
      resolveDraftNodeCreationPayload("srv_old", {
        supportsExecutionNodes: true,
        supportsLiveAttach: false,
      }),
    ).toEqual({
      attachedNodeIds: ["node_m5", "node_studio"],
      primaryNodeId: "node_m5",
    });

    // New daemon with executionNodesLiveAttach receives full payload including hostExcluded
    expect(
      resolveDraftNodeCreationPayload("srv_old", {
        supportsExecutionNodes: true,
        supportsLiveAttach: true,
      }),
    ).toEqual({
      attachedNodeIds: ["node_m5", "node_studio"],
      primaryNodeId: "node_m5",
      hostExcluded: true,
    });
    resetAttachedNodesStore("srv_old");
  });
});
