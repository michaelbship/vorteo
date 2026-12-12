import { describe, expect, it } from "vitest";
import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import { fetchAllAgents } from "./agent-directory.js";

function agent(id: string, title: string): AgentSnapshotPayload {
  return { id, title } as AgentSnapshotPayload;
}

describe("fetchAllAgents", () => {
  it("lists an agent a later page repeats once, as the later page has it", async () => {
    const pages = [
      { entries: [{ agent: agent("a", "old") }, { agent: agent("b", "b") }], cursor: "1" },
      { entries: [{ agent: agent("c", "c") }, { agent: agent("a", "new") }], cursor: null },
    ];
    let index = 0;
    const agents = await fetchAllAgents({
      fetchAgents: async () => {
        const page = pages[index++];
        return { entries: page.entries, pageInfo: { nextCursor: page.cursor } };
      },
    });

    expect(agents.map(({ id, title }) => ({ id, title }))).toEqual([
      { id: "a", title: "new" },
      { id: "b", title: "b" },
      { id: "c", title: "c" },
    ]);
  });
});
