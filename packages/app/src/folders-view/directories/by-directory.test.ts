import { describe, expect, it } from "vitest";

import {
  groupByDirectory,
  readDirectoryWorkspaceKind,
  type DirectoryNode,
  type DirectoryRecordInput,
} from "./by-directory";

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
});
