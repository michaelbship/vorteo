import { describe, expect, it } from "vitest";

import type { MergePlan } from "./merge-plan";
import { runMerge } from "./run-merge";

const threads = [
  { id: "starter", midTurn: false },
  { id: "helper", midTurn: true },
  { id: "follow-up", midTurn: false },
];
const plan: Extract<MergePlan, { kind: "plan" }> = {
  kind: "plan",
  keep: "keep",
  emptied: ["secondary"],
  moves: threads.map(({ id }) => ({ agentId: id, from: "secondary", to: "keep" })),
};

describe("runMerge", () => {
  it("M2 continues after the second move is refused", async () => {
    const result = await runMerge({
      plan,
      isConnected: () => true,
      async moveAgent(agentId) {
        if (agentId === "helper") throw new Error("Thread is protected");
      },
    }).catch((error: unknown) => error);

    expect(result).toEqual({
      moved: ["starter", "follow-up"],
      refused: [{ agentId: "helper", message: "Thread is protected" }],
    });
  });

  it("M1 sends only ordered move calls, including the mid-turn thread", async () => {
    const calls: Array<[string, string]> = [];
    const result = await runMerge({
      plan,
      isConnected: () => true,
      async moveAgent(agentId, workspaceId) {
        calls.push([agentId, workspaceId]);
      },
    });

    expect(result).toEqual({ moved: ["starter", "helper", "follow-up"], refused: [] });
    expect(calls).toEqual(threads.map(({ id }) => [id, "keep"]));
  });

  it("M7 resolves with a refusal for every attempt when the Host rejects all moves", async () => {
    const result = await runMerge({
      plan,
      isConnected: () => true,
      async moveAgent() {
        throw new Error("Record is unavailable");
      },
    });

    expect(result).toEqual({
      moved: [],
      refused: threads.map(({ id }) => ({ agentId: id, message: "Record is unavailable" })),
    });
  });

  it("does not move a subagent whose starter was not moved", async () => {
    const calls: string[] = [];
    const result = await runMerge({
      plan: {
        kind: "plan",
        keep: "keep",
        emptied: ["secondary"],
        moves: [
          { agentId: "starter", from: "secondary", to: "keep" },
          { agentId: "helper", from: "secondary", to: "keep", startedBy: "starter" },
          { agentId: "nested", from: "secondary", to: "keep", startedBy: "helper" },
        ],
      },
      isConnected: () => true,
      async moveAgent(agentId) {
        calls.push(agentId);
        if (agentId === "starter") throw new Error("Thread is busy");
      },
    });

    expect(calls).toEqual(["starter"]);
    expect(result.moved).toEqual([]);
    expect(result.refused.map(({ agentId }) => agentId)).toEqual(["starter", "helper", "nested"]);
  });

  it("stops at a disconnect and moves nothing after it", async () => {
    const calls: string[] = [];
    let connected = true;
    const result = await runMerge({
      plan,
      isConnected: () => connected,
      async moveAgent(agentId) {
        calls.push(agentId);
        connected = false;
        throw new Error("Socket closed");
      },
    });

    expect(calls).toEqual(["starter"]);
    expect(result.moved).toEqual([]);
    expect(result.refused).toHaveLength(3);
  });
});
