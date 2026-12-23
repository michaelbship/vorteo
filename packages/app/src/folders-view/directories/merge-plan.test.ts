import { describe, expect, it } from "vitest";

import {
  archiveOutcome,
  hostMovesThreads,
  mayArchiveEmptyRecord,
  planMerge,
  samePlan,
  type MergePlan,
} from "./merge-plan";

describe("planMerge", () => {
  it("P1 moves a starter before its subagent, both to the oldest record", () => {
    expect(
      planMerge({
        node: { kind: "repository", recordIds: ["keep", "secondary", "third"] },
        agents: [
          { id: "helper", workspaceId: "secondary", parentAgentId: "starter" },
          { id: "starter", workspaceId: "secondary", parentAgentId: null },
        ],
      }),
    ).toEqual({
      kind: "plan",
      keep: "keep",
      moves: [
        { agentId: "starter", from: "secondary", to: "keep" },
        { agentId: "helper", from: "secondary", to: "keep", startedBy: "starter" },
      ],
      emptied: ["secondary", "third"],
    });
  });

  it("M4a refuses to merge records at a worktree", () => {
    expect(
      planMerge({
        node: { kind: "worktree", recordIds: ["keep", "secondary"] },
        agents: [],
      }),
    ).toEqual({ kind: "refused", reason: "worktree" });
  });

  it("M4b refuses to merge a single record", () => {
    expect(
      planMerge({
        node: { kind: "directory", recordIds: ["keep"] },
        agents: [],
      }),
    ).toEqual({ kind: "refused", reason: "single-record" });
  });

  it("P2 leaves an archived thread in its original record", () => {
    expect(
      planMerge({
        node: { kind: "directory", recordIds: ["keep", "secondary"] },
        agents: [
          {
            id: "archived",
            workspaceId: "secondary",
            parentAgentId: null,
            archivedAt: new Date("2026-12-01"),
          },
        ],
      }),
    ).toEqual({ kind: "plan", keep: "keep", moves: [], emptied: ["secondary"] });
  });

  it("P3 leaves a thread already in the record being kept", () => {
    expect(
      planMerge({
        node: { kind: "directory", recordIds: ["keep", "secondary"] },
        agents: [{ id: "settled", workspaceId: "keep", parentAgentId: null }],
      }),
    ).toEqual({ kind: "plan", keep: "keep", moves: [], emptied: ["secondary"] });
  });
});

const confirmed: Extract<MergePlan, { kind: "plan" }> = {
  kind: "plan",
  keep: "keep",
  emptied: ["secondary"],
  moves: [{ agentId: "starter", from: "secondary", to: "keep" }],
};

describe("samePlan", () => {
  it("P4 rejects the plan when an extra thread appeared", () => {
    expect(
      samePlan(confirmed, {
        ...confirmed,
        moves: [...confirmed.moves, { agentId: "helper", from: "secondary", to: "keep" }],
      }),
    ).toBe(false);
  });

  it("P5 accepts a recomputed plan with the same records and moves", () => {
    expect(
      samePlan(confirmed, {
        ...confirmed,
        emptied: [...confirmed.emptied],
        moves: [{ agentId: "starter", from: "secondary", to: "keep" }],
      }),
    ).toBe(true);
  });
});

describe("mayArchiveEmptyRecord", () => {
  const emptyRecord = {
    node: { kind: "directory" as const, recordIds: ["keep", "secondary"] },
    record: { id: "secondary", archivingAt: null, scripts: [{ lifecycle: "stopped" }] },
    hasUnarchivedThread: false,
  };

  it("P6 refuses archive when a thread appeared", () => {
    expect(mayArchiveEmptyRecord({ ...emptyRecord, hasUnarchivedThread: true })).toBe(false);
  });

  it("P7 refuses archive when the record is already archiving", () => {
    expect(
      mayArchiveEmptyRecord({
        ...emptyRecord,
        record: { ...emptyRecord.record, archivingAt: "2026-12-19T12:00:00Z" },
      }),
    ).toBe(false);
  });

  it("P8 refuses archive for an empty worktree record", () => {
    expect(
      mayArchiveEmptyRecord({
        ...emptyRecord,
        node: { ...emptyRecord.node, kind: "worktree" },
      }),
    ).toBe(false);
  });

  it("P9 allows archive for a visible, secondary, empty directory record", () => {
    expect(mayArchiveEmptyRecord(emptyRecord)).toBe(true);
  });

  it("never offers a protected, standing or busy record as empty", () => {
    const busyOrHeld = [
      { ...emptyRecord.record, protected: true },
      { ...emptyRecord.record, standing: true },
      { ...emptyRecord.record, scripts: [{ lifecycle: "running" }] },
      { ...emptyRecord.record, setupStatus: "running" },
    ];
    for (const record of busyOrHeld) {
      expect(mayArchiveEmptyRecord({ ...emptyRecord, record }), JSON.stringify(record)).toBe(false);
    }
  });
});

describe("hostMovesThreads", () => {
  it("offers Merge only to a Host that advertises agentMove", () => {
    expect(hostMovesThreads(undefined)).toBe(false);
    expect(hostMovesThreads({})).toBe(false);
    expect(hostMovesThreads({ agentMove: false })).toBe(false);
    expect(hostMovesThreads({ agentMove: true })).toBe(true);
  });
});

describe("archiveOutcome", () => {
  it("reads the Host's record_not_empty refusal as a changed directory", () => {
    expect(
      archiveOutcome({ error: "Workspace still has 1 thread", errorCode: "record_not_empty" }),
    ).toEqual({ kind: "changed" });
  });

  it("passes any other error through, and a clean answer as archived", () => {
    expect(archiveOutcome({ error: "Workspace not found", errorCode: null })).toEqual({
      kind: "failed",
      error: "Workspace not found",
    });
    expect(archiveOutcome({ error: null })).toEqual({ kind: "archived" });
  });
});
