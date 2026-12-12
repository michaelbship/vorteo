import { expect, it } from "vitest";
import type { FactoryLeanStatus } from "../../../../../../plugins/factory/shared/lean";
import type { FactoryQueue } from "../queue";
import { leanBoardQueue } from "./lean-model";

it("keeps unclaimed GitHub issues and places a remote reviewer on its own host", () => {
  const queue: FactoryQueue = {
    fetchedAt: "2026-12-03T00:00:00Z",
    error: null,
    issues: [
      {
        number: 2,
        title: "Ready",
        url: "https://github.com/org/repo/issues/2",
        label: "ready",
        stage: "queued",
        agents: [],
        pr: null,
      },
    ],
  };
  const status: FactoryLeanStatus = {
    projectId: "p",
    mode: "lean",
    installation: "m5/p",
    revision: 1,
    lanes: [],
    alerts: [],
    escalations: [],
    issues: [
      {
        issue: 1,
        title: "In review",
        stage: "review",
        installation: "m5/p",
        runner: { role: "reviewer", agentId: "r", serverId: "m2" },
        lastActivityAt: null,
        deadline: null,
        waitingOn: null,
        pr: { number: 3, headSha: "a".repeat(40), checks: "pending" },
      },
    ],
  };
  const board = leanBoardQueue(queue, status, null, "org/repo", "m5");
  expect(board?.issues).toHaveLength(2);
  expect(board?.issues[0]).toEqual(queue.issues[0]);
  expect(board?.issues[1]).toMatchObject({
    stage: "review",
    pr: { url: "https://github.com/org/repo/pull/3" },
    agents: [{ agentId: "r", serverId: "m2" }],
  });
});
