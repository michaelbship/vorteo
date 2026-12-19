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
      async moveAgent() {
        throw new Error("Record is unavailable");
      },
    });

    expect(result).toEqual({
      moved: [],
      refused: threads.map(({ id }) => ({ agentId: id, message: "Record is unavailable" })),
    });
  });
});
