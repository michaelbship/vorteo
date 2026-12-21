import { describe, expect, it } from "vitest";

import {
  daemonSections,
  groupByDirectory,
  readDirectoryWorkspaceKind,
  type DirectoryNode,
  type DirectoryRecordInput,
} from "./by-directory";
import type { Agent, WorkspaceDescriptor } from "@/stores/session-store";
import { buildDirectories, listedDirectoryThreads } from "./use-directories";
import { planDirectoryMerge } from "./directory-actions";
import { samePlan } from "./merge-plan";

function record(overrides: Partial<DirectoryRecordInput> = {}): DirectoryRecordInput {
  return {
    serverId: "host-a",
    id: "redwood",
    projectId: "redwood-project",
    projectDisplayName: "Redwood Homes",
    projectRootPath: "/work/redwood-homes",
    workspaceDirectory: "/work/redwood-homes",
    workspaceKind: "local_checkout",
    projectKind: "git",
    createdAt: new Date("2026-12-01"),
    hidden: false,
    ...overrides,
  };
}

function pathOf(node: DirectoryNode): string {
  return node.path;
}

describe("groupByDirectory", () => {
  it("B1 groups three records and puts the oldest first", () => {
    const nodes = groupByDirectory({
      records: [
        record({ id: "late", createdAt: null }),
        record({
          id: "newer",
          createdAt: new Date("2026-12-02"),
          workspaceDirectory: "/work/redwood-homes/",
        }),
        record(),
      ],
      threads: [
        { serverId: "host-a", id: "initial", workspaceId: "late" },
        { serverId: "host-a", id: "follow-up", workspaceId: "redwood" },
      ],
    });

    expect(nodes).toEqual([
      {
        key: "host-a\n/work/redwood-homes",
        serverId: "host-a",
        path: "/work/redwood-homes",
        name: "Redwood Homes",
        kind: "repository",
        recordIds: ["redwood", "newer", "late"],
        threadIds: ["initial", "follow-up"],
        children: [],
      },
    ]);
  });

  it("B2 puts a separate worktree under its repository", () => {
    const nodes = groupByDirectory({
      records: [
        record(),
        record({
          id: "oak",
          workspaceDirectory: "/worktrees/redwood/oak",
          workspaceKind: "worktree",
        }),
      ],
      threads: [],
    });

    expect(nodes.map((node) => [node.path, node.children.map(pathOf)])).toEqual([
      ["/work/redwood-homes", ["/worktrees/redwood/oak"]],
    ]);
  });

  it("B3 nests a child under its enclosing directory", () => {
    const nodes = groupByDirectory({
      records: [record({ id: "plans", workspaceDirectory: "/work/redwood-homes/plans" }), record()],
      threads: [],
    });

    expect(nodes.map((node) => [node.path, node.children.map(pathOf)])).toEqual([
      ["/work/redwood-homes", ["/work/redwood-homes/plans"]],
    ]);
  });

  it("B4 requires a slash boundary for a parent", () => {
    const nodes = groupByDirectory({
      records: [record(), record({ id: "redwood-short", workspaceDirectory: "/work/redwood" })],
      threads: [],
    });

    expect(nodes.map((node) => [node.path, node.children.length])).toEqual([
      ["/work/redwood", 0],
      ["/work/redwood-homes", 0],
    ]);
  });

  it("B5 keeps the same path and record id separate on two daemons", () => {
    const nodes = groupByDirectory({
      records: [record(), record({ serverId: "host-b" })],
      threads: [
        { serverId: "host-a", id: "oak-plans", workspaceId: "redwood" },
        { serverId: "host-b", id: "cedar-plans", workspaceId: "redwood" },
      ],
    });

    expect(nodes.map((node) => [node.serverId, node.threadIds])).toEqual([
      ["host-a", ["oak-plans"]],
      ["host-b", ["cedar-plans"]],
    ]);
  });

  it("B6 omits hidden records and their threads", () => {
    const nodes = groupByDirectory({
      records: [record(), record({ id: "hidden", hidden: true })],
      threads: [{ serverId: "host-a", id: "hidden-thread", workspaceId: "hidden" }],
    });

    expect(nodes.map((node) => [node.recordIds, node.threadIds])).toEqual([[["redwood"], []]]);
  });

  it("B7 leaves threads without a record out of the tree", () => {
    const nodes = groupByDirectory({
      records: [record()],
      threads: [{ serverId: "host-a", id: "unassigned", workspaceId: undefined }],
    });

    expect(nodes.map((node) => node.threadIds)).toEqual([[]]);
  });

  it("B8 keeps path nesting when a repository fallback would form a cycle", () => {
    const nodes = groupByDirectory({
      records: [
        record({ workspaceDirectory: "/worktrees/oak", id: "oak", workspaceKind: "worktree" }),
        record({
          workspaceDirectory: "/worktrees/oak/main-repo",
          projectRootPath: "/worktrees/oak/main-repo",
        }),
      ],
      threads: [],
    });
    expect(nodes.map((node) => [node.path, node.children.map(pathOf)])).toEqual([
      ["/worktrees/oak", ["/worktrees/oak/main-repo"]],
    ]);
  });

  it("B9a takes the first repository by name then path when more than one matches", () => {
    const nodes = groupByDirectory({
      records: [
        record({ id: "z", workspaceDirectory: "/work/z", projectRootPath: "/work/z" }),
        record({
          id: "b",
          workspaceDirectory: "/work/b",
          projectRootPath: "/work/b",
          projectDisplayName: "Cedar Creek",
        }),
        record({
          id: "a",
          workspaceDirectory: "/work/a",
          projectRootPath: "/work/a",
          projectDisplayName: "Cedar Creek",
        }),
        record({ id: "oak", workspaceDirectory: "/worktrees/oak", workspaceKind: "worktree" }),
      ],
      threads: [],
    });
    expect(nodes.map((node) => [node.path, node.children.map(pathOf)])).toEqual([
      ["/work/a", ["/worktrees/oak"]],
      ["/work/b", []],
      ["/work/z", []],
    ]);
  });

  it("B9b takes the oldest qualifying repository name unless a record is a worktree", () => {
    const nodes = groupByDirectory({
      records: [
        record({ id: "oldest", createdAt: new Date("2026-11-01"), projectKind: "directory" }),
        record({ id: "newest", createdAt: null, projectDisplayName: "Redwood Plans" }),
        record(),
        record({
          id: "oak",
          projectId: "oak-project",
          workspaceDirectory: "/work/oak",
          workspaceKind: "worktree",
        }),
        record({
          id: "oak-repo",
          projectId: "oak-project",
          workspaceDirectory: "/work/oak",
          projectRootPath: "/work/oak",
        }),
      ],
      threads: [],
    });
    expect(nodes.map(({ kind, name }) => [kind, name])).toEqual([
      ["worktree", "oak"],
      ["repository", "Redwood Homes"],
    ]);
  });

  it("treats the legacy checkout kind as a local checkout", () => {
    expect(readDirectoryWorkspaceKind("checkout")).toBe("local_checkout");
  });

  it("omits unknown directories and keeps the real filesystem root", () => {
    const nodes = groupByDirectory({
      records: [
        record({ id: "unknown-a", workspaceDirectory: "" }),
        record({ id: "unknown-b", workspaceDirectory: "" }),
        record({ id: "root", workspaceDirectory: "/" }),
        record(),
      ],
      threads: [{ serverId: "host-a", id: "unknown-thread", workspaceId: "unknown-a" }],
    });
    expect(
      nodes.map(({ path, name, recordIds, threadIds, children }) => ({
        path,
        name,
        recordIds,
        threadIds,
        children: children.map(pathOf),
      })),
    ).toEqual([
      {
        path: "/",
        name: "/",
        recordIds: ["root"],
        threadIds: [],
        children: ["/work/redwood-homes"],
      },
    ]);
  });

  it("sorts an invalid date last, so its record is never the one kept", () => {
    const [node] = groupByDirectory({
      records: [
        record({ id: "a-corrupt", createdAt: new Date("not a date") }),
        record({ id: "z-real", createdAt: new Date("2026-12-05") }),
      ],
      threads: [],
    });
    expect(node?.recordIds).toEqual(["z-real", "a-corrupt"]);
  });

  it("strips every trailing slash, skips blank paths and names a blank repository by folder", () => {
    const nodes = groupByDirectory({
      records: [
        record({ id: "slashes", workspaceDirectory: "/work/redwood-homes//" }),
        record({ id: "plain", createdAt: new Date("2026-12-03") }),
        record({ id: "blank-path", workspaceDirectory: "   " }),
        record({
          id: "blank-name",
          projectId: "cedar-project",
          projectDisplayName: "  ",
          projectRootPath: "/work/cedar-lofts",
          workspaceDirectory: "/work/cedar-lofts",
        }),
      ],
      threads: [],
    });
    expect(nodes.map((node) => [node.path, node.name, node.recordIds])).toEqual([
      ["/work/cedar-lofts", "cedar-lofts", ["blank-name"]],
      ["/work/redwood-homes", "Redwood Homes", ["slashes", "plain"]],
    ]);
  });
});

describe("daemonSections", () => {
  it("lists each daemon once and labels them only when there are several", () => {
    const labels = new Map([
      ["host-a", "Studio"],
      ["host-b", "Laptop"],
    ]);
    expect(daemonSections(["host-a"], labels)).toEqual([{ serverId: "host-a", label: null }]);
    expect(daemonSections(["host-a", "host-b", "host-a"], labels)).toEqual([
      { serverId: "host-a", label: "Studio" },
      { serverId: "host-b", label: "Laptop" },
    ]);
  });
});

function agentIn(id: string, parentAgentId: string | null = null, workspaceId = "redwood"): Agent {
  const at = new Date("2026-01-01T00:00:00.000Z");
  return {
    serverId: "host-a",
    id,
    workspaceId,
    provider: "codex",
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: at,
    updatedAt: at,
    lastUserMessageAt: null,
    lastActivityAt: at,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: id,
    cwd: "/work/redwood-homes",
    model: null,
    parentAgentId,
    labels: {},
  };
}

it("M5 and H3: By directory draws and counts only the threads today's sidebar lists, while the directory keeps every thread", () => {
  const workspace = {
    ...record(),
    workspaceKind: "local_checkout",
    name: "Redwood Homes",
  } as unknown as WorkspaceDescriptor;
  const workspaces = new Map([[workspace.id, workspace]]);
  const agents = new Map(
    [
      agentIn("framing"),
      agentIn("framing-check", "framing"),
      agentIn("windows"),
      agentIn("permits"),
    ].map((agent) => [agent.id, agent]),
  );
  const listed = listedDirectoryThreads(workspaces, agents, new Set(["permits"]));
  expect([...listed].sort()).toEqual(["framing", "windows"]);
  const nodes = buildDirectories({ serverId: "host-a", workspaces, agents });
  const all = (list: DirectoryNode[]): string[] =>
    list.flatMap((node) => [...node.threadIds, ...all(node.children)]);
  expect(all(nodes).sort()).toEqual(["framing", "framing-check", "permits", "windows"]);
});

it("B1: a secondary record's starter and its subagent merge with the screen's plan equal to the action's", () => {
  const descriptor = (id: string, createdAt: string) =>
    ({
      ...record({ id, createdAt: new Date(createdAt) }),
      workspaceKind: "local_checkout",
      name: id,
    }) as unknown as WorkspaceDescriptor;
  const workspaces = new Map([
    ["redwood", descriptor("redwood", "2026-01-01T00:00:00.000Z")],
    ["redwood-again", descriptor("redwood-again", "2026-02-01T00:00:00.000Z")],
  ]);
  const agents = new Map(
    [
      agentIn("plans"),
      agentIn("framing", null, "redwood-again"),
      agentIn("framing-check", "framing", "redwood-again"),
    ].map((agent) => [agent.id, agent]),
  );
  const [node] = buildDirectories({ serverId: "host-a", workspaces, agents });
  // The screen plans from the directory's threads; the action re-plans from every agent.
  const screenAgents = node!.threadIds.flatMap((id) => agents.get(id) ?? []);
  const screen = planDirectoryMerge(node!, screenAgents);
  const action = planDirectoryMerge(node!, agents.values());
  expect(screen.kind).toBe("plan");
  expect(action.kind).toBe("plan");
  if (screen.kind !== "plan" || action.kind !== "plan") return;
  expect(samePlan(screen, action)).toBe(true);
  expect(screen.moves.map(({ agentId }) => agentId).sort()).toEqual(["framing", "framing-check"]);
});
