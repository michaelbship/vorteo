import { expect, it } from "vitest";
import type { FactoryLeanStatus } from "../../../../../../plugins/factory/shared/lean";
import type { FactoryQueue } from "../queue";
import { leanBoardQueue } from "./lean-model";
import { editPolicy, parsePolicy, policyDiff } from "./policy-model";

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

it("keeps the primary on the Host roster and preserves unrelated policy fields", () => {
  const policy = {
    schema: "vorteo-factory",
    version: 1,
    mode: "lean",
    runners: { placement: "host" },
    order: ["m5/p"],
    machines: { "m5/p": {}, "m2/p": { friendlyName: "M2" } },
    custom: { retained: true },
  };
  const before = JSON.stringify(policy, null, 2).replace('[\n    "m5/p"\n  ]', '[ "m5/p" ]');
  expect(parsePolicy(before)?.roster).toContainEqual({ value: "m2/p", label: "M2" });
  expect(editPolicy(before, { primary: "m5/p" })).toBe(before);
  const after = editPolicy(before, { primary: "m2/p" });
  expect(after).toBe(before.replace('[ "m5/p" ]', '[ "m2/p" ]'));
  expect(JSON.parse(after)).toEqual({ ...policy, order: ["m2/p"] });
  expect(
    policyDiff(before, after)
      .map((line) => line.kind)
      .sort(),
  ).toEqual(["add", "remove"]);
  expect(() => editPolicy(before, { primary: "outside/p" })).toThrow();
  expect(() => editPolicy(before, { builderProvider: "claude" })).toThrow();
  expect(parsePolicy(JSON.stringify({ ...policy, lanes: { intake: "m5/p" } }))).toBeNull();
});

it("updates pinned local lanes and provider aliases together without retargeting scratch accounts", () => {
  const raw = {
    schema: "vorteo-factory",
    version: 1,
    mode: "lean",
    order: ["a/p"],
    lanes: { intake: "a/p", merge: ["a/p"], delivery: { holders: ["a/p"], pinned: true } },
    builder: { provider: "codex" },
    providers: { builder: "codex", reviewer: "claude" },
  };
  const edited = editPolicy(JSON.stringify(raw), { primary: "b/p", builderProvider: "claude" });
  expect(JSON.parse(edited)).toEqual({
    ...raw,
    order: ["b/p"],
    lanes: {
      intake: "b/p",
      merge: ["b/p"],
      delivery: { holders: ["b/p"], pinned: true },
    },
    builder: { provider: "claude" },
    providers: { builder: "claude", reviewer: "claude" },
  });
  expect(parsePolicy(JSON.stringify({ ...raw, reviewer: { provider: "codex" } }))).toBeNull();
  expect(() =>
    editPolicy(JSON.stringify({ ...raw, scratch: true }), { builderProvider: "claude" }),
  ).toThrow();
});
