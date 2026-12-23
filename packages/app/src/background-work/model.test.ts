import type { AgentBackgroundWorkItem } from "@getpaseo/protocol/agent-background-work";
import { describe, expect, it } from "vitest";
import {
  backgroundWorkStatusBucket,
  foldsEndedBackgroundWork,
  groupBackgroundWork,
  type BackgroundWorkStatus,
} from "./model";

describe("backgroundWorkStatusBucket", () => {
  // Needs input is for a next move that is the owner's. Lost work was cut off when the thread's
  // runtime closed and asks nothing of the owner, so it reads as work that did not finish.
  // Finished work asks nothing either, so it takes the idle mark, as a finished sub-agent does.
  it.each<[BackgroundWorkStatus, ReturnType<typeof backgroundWorkStatusBucket>]>([
    ["running", "running"],
    ["failed", "failed"],
    ["lost", "failed"],
    ["completed", "done"],
    ["stopped", null],
    ["other", null],
  ])("marks %s work as %s", (status, bucket) => {
    expect(backgroundWorkStatusBucket(status)).toBe(bucket);
  });
});

function item(id: string, status: string, startedMinute: number, endedMinute?: number) {
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 8, 9, minute)).toISOString();
  return {
    id,
    kind: "command",
    status,
    title: id,
    detail: null,
    summary: null,
    startedAt: at(startedMinute),
    endedAt: endedMinute === undefined ? null : at(endedMinute),
    toolCallId: null,
    ownerSubagentId: null,
  } satisfies AgentBackgroundWorkItem;
}

describe("groupBackgroundWork", () => {
  // Need decides the group; failures sort oldest first (waiting longest) and running/ended
  // sort newest first by when the row entered its state.
  it("puts what did not finish first (oldest first), then what runs, then what ended (newest first)", () => {
    const groups = groupBackgroundWork([
      item("old-dev-server", "running", 1),
      item("typecheck", "completed", 2, 3),
      item("tests", "failed", 4, 5),
      item("old-watch", "stopped", 6, 7),
      item("preview", "lost", 8, 9),
      item("ci-checks", "running", 10),
      item("unknown", "paused", 11),
    ]);
    const ids = (rows: readonly AgentBackgroundWorkItem[]) => rows.map((row) => row.id);
    expect(ids(groups.needsYou)).toEqual(["tests", "preview"]);
    expect(ids(groups.running)).toEqual(["ci-checks", "old-dev-server"]);
    expect(ids(groups.ended)).toEqual(["unknown", "old-watch", "typecheck"]);
  });

  // Ended rows fold behind one line only while something above still matters, and only once
  // there are more of them than every card list shows unfolded.
  const running = item("dev-server", "running", 0);
  const ended = (count: number) =>
    Array.from({ length: count }, (_, index) => item(`ended-${index}`, "completed", index, index));
  it.each<[string, AgentBackgroundWorkItem[], boolean]>([
    ["four ended rows beside a running one fold", [running, ...ended(4)], true],
    ["three ended rows beside a running one stay open", [running, ...ended(3)], false],
    ["four ended rows and nothing else stay open", ended(4), false],
  ])("%s", (_name, items, folds) => {
    expect(foldsEndedBackgroundWork(groupBackgroundWork(items))).toBe(folds);
  });
});
