import { describe, expect, it } from "vitest";
import { selectTimelinesToEvict, type LoadedTimeline } from "./timeline-retention";

function loaded(count: number, overrides: Partial<LoadedTimeline> = {}): LoadedTimeline[] {
  return Array.from({ length: count }, (_, index) => ({
    agentId: `agent-${String(index).padStart(2, "0")}`,
    lastVisible: index,
    characters: 1_000,
    isProtected: false,
    ...overrides,
  }));
}

describe("timeline retention", () => {
  it.each([
    {
      name: "keeps everything within budget",
      timelines: loaded(12),
      evicted: [],
    },
    {
      name: "evicts the least recently visible down to eight, never a protected chat",
      timelines: [
        ...loaded(14),
        { agentId: "protected-oldest", lastVisible: -1, characters: 1_000, isProtected: true },
      ],
      evicted: ["agent-00", "agent-01", "agent-02", "agent-03", "agent-04", "agent-05"],
    },
    {
      name: "evicts by size when a few chats hold too much text",
      timelines: loaded(3, { characters: 7_000_000 }),
      evicted: ["agent-00", "agent-01"],
    },
  ])("$name", ({ timelines, evicted }) => {
    expect(selectTimelinesToEvict(timelines)).toEqual(evicted);
  });
});
