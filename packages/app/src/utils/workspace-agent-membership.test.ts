import { describe, expect, it } from "vitest";
import { shallow } from "zustand/shallow";
import type { Agent, WorkspaceDescriptor } from "@/stores/session-store";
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

  // Sub-agent badges follow where a thread is shown. Every row must share one walk per
  // presentation, and the walk must be redone when hydration or an archive changes placement.
  it("shares presented membership across rows and redoes it when placement changes", () => {
    const host = agents(
      { id: "root", workspaceId: "ws-root" },
      { id: "child", workspaceId: "ws-child", parentAgentId: "root" },
      { id: "other", workspaceId: "ws-other" },
    );
    function workspaces(archivingRoot: boolean): Map<string, WorkspaceDescriptor> {
      const entry = (
        id: string,
        archivingAt: string | null,
        workspaceKind: WorkspaceDescriptor["workspaceKind"] = "worktree",
      ) => [id, { id, archivingAt, workspaceKind } as unknown as WorkspaceDescriptor] as const;
      return new Map([
        entry("ws-root", archivingRoot ? "2026-03-08T10:00:00.000Z" : null, "local_checkout"),
        entry("ws-child", null, "worktree"),
        entry("ws-other", null, "local_checkout"),
      ]);
    }

    // Before workspaces hydrate, the child is shown under its root.
    host.walks = 0;
    const rows = ["ws-root", "ws-child", "ws-other", "ws-a", "ws-b"];
    const beforeHydration = rows.map((row) => presentedWorkspaceAgentIds(host, undefined, row));
    expect(beforeHydration.slice(0, 3)).toEqual([["child", "root"], [], ["other"]]);
    // One walk to place the threads (the presentation index) and one to group them.
    expect(host.walks).toBe(2);
    for (const row of rows) presentedWorkspaceAgentIds(host, undefined, row);
    expect(host.walks).toBe(2);

    // Hydrated, with the root's workspace being archived: the child stays in its own workspace.
    const archiving = workspaces(true);
    expect(presentedWorkspaceAgentIds(host, archiving, "ws-root")).toEqual(["root"]);
    expect(presentedWorkspaceAgentIds(host, archiving, "ws-child")).toEqual(["child"]);

    // The archive is undone: a new workspace map places the child under its root again.
    const restored = workspaces(false);
    expect(presentedWorkspaceAgentIds(host, restored, "ws-root")).toEqual(["child", "root"]);
    expect(presentedWorkspaceAgentIds(host, restored, "ws-child")).toEqual([]);
  });

  // The queue badge watches each listed thread's queue. A change elsewhere on the host rebuilds
  // the grouping, and the row's list must stay shallow-equal so no watch is released and taken.
  it("gives a row an equal list when only another workspace changed", () => {
    const before = agents(
      { id: "a-root", workspaceId: "ws-a" },
      { id: "a-second", workspaceId: "ws-a" },
      { id: "b-root", workspaceId: "ws-b" },
    );
    const after = agents(
      { id: "a-root", workspaceId: "ws-a" },
      { id: "a-second", workspaceId: "ws-a" },
      { id: "b-root", workspaceId: "ws-b" },
      { id: "b-new", workspaceId: "ws-b" },
    );
    expect(
      shallow(recordedWorkspaceAgentIds(before, "ws-a"), recordedWorkspaceAgentIds(after, "ws-a")),
    ).toBe(true);
    expect(
      shallow(recordedWorkspaceAgentIds(before, "ws-b"), recordedWorkspaceAgentIds(after, "ws-b")),
    ).toBe(false);
  });
});
