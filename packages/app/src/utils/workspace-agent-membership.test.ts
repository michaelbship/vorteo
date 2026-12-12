import { describe, expect, it } from "vitest";
import type { Agent } from "@/stores/session-store";
import {
  presentedWorkspaceAgentIds,
  recordedWorkspaceAgentIds,
} from "./workspace-agent-membership";

type MembershipAgent = Pick<Agent, "id" | "workspaceId" | "parentAgentId" | "archivedAt">;

class WalkCountingAgents extends Map<string, MembershipAgent> {
  walks = 0;
  override values() {
    this.walks += 1;
    return super.values();
  }
}

function agents(...entries: Array<Partial<MembershipAgent> & Pick<MembershipAgent, "id">>) {
  return new WalkCountingAgents(
    entries.map((entry) => [
      entry.id,
      { workspaceId: undefined, parentAgentId: null, archivedAt: null, ...entry },
    ]),
  );
}

describe("workspace agent membership", () => {
  // Each sidebar row asked for its threads by copying, filtering and sorting the host's whole
  // agent map, on every store write. Twenty rows must share one walk and keep their lists.
  it("answers every workspace from one walk and returns the same list until the map changes", () => {
    const host = agents(
      { id: "b-root", workspaceId: "ws-b" },
      { id: "a-root", workspaceId: "ws-a" },
      { id: "a-second", workspaceId: "ws-a" },
      { id: "a-archived", workspaceId: "ws-a", archivedAt: new Date("2026-03-08T10:00:00.000Z") },
      // Recorded in its own workspace, shown under its parent's.
      { id: "a-child", workspaceId: "ws-child", parentAgentId: "a-root" },
      { id: "detached" },
    );

    const recorded = recordedWorkspaceAgentIds(host, "ws-a");
    expect(recorded).toEqual(["a-root", "a-second"]);
    expect(recordedWorkspaceAgentIds(host, "ws-child")).toEqual(["a-child"]);
    for (let row = 0; row < 20; row += 1) {
      expect(recordedWorkspaceAgentIds(host, "ws-a")).toBe(recorded);
      expect(recordedWorkspaceAgentIds(host, `ws-empty-${row}`)).toEqual([]);
    }
    expect(host.walks).toBe(1);

    // A child's queue stays with its recorded workspace; its sub-agent count goes to its root's.
    const presented = presentedWorkspaceAgentIds(host, undefined, "ws-a");
    expect(presented).toEqual(["a-child", "a-root", "a-second"]);
    expect(presentedWorkspaceAgentIds(host, undefined, "ws-child")).toEqual([]);
    expect(presentedWorkspaceAgentIds(host, undefined, "ws-a")).toBe(presented);

    const moved = agents(
      { id: "a-root", workspaceId: "ws-a" },
      { id: "a-second", workspaceId: "ws-b" },
    );
    expect(recordedWorkspaceAgentIds(moved, "ws-a")).toEqual(["a-root"]);
    expect(recordedWorkspaceAgentIds(moved, "ws-b")).toEqual(["a-second"]);
    expect(recordedWorkspaceAgentIds(host, "ws-a")).toBe(recorded);
  });
});
