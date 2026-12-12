import { describe, expect, it } from "vitest";
import { collectAllPanes, useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import {
  needsRetentionReview,
  NO_MOUNTED_CHATS,
  recordMountedChats,
  selectTimelinesToEvict,
  type LoadedTimeline,
} from "./timeline-retention";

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

it("reviews a few loaded chats once their text exceeds what an eviction leaves", () => {
  expect(needsRetentionReview(loaded(3, { characters: 5_000_000 }))).toBe(true);
  expect(needsRetentionReview(loaded(8))).toBe(false);
});

it("keeps every chat the mounted-tab hook can still mount when focus changes outpace renders", () => {
  const workspaceKey = "server:workspace";
  useWorkspaceLayoutStore.setState({
    layoutMode: "split-panes",
    layoutByWorkspace: {},
    sheetsByWorkspace: {},
  });
  const store = useWorkspaceLayoutStore.getState();
  const tabIds = ["a", "b", "c", "d", "e", "f", "g", "h"].map(
    (agentId) =>
      store.openTab({ workspaceKey, target: { kind: "agent", agentId }, intent: "new" })!,
  );
  const paneId = collectAllPanes(
    useWorkspaceLayoutStore.getState().layoutByWorkspace[workspaceKey]!.root,
  )[0]!.id;
  let mounted = NO_MOUNTED_CHATS;
  const focus = (tabId: string) => {
    useWorkspaceLayoutStore.getState().selectTabInPane(workspaceKey, paneId, tabId);
    mounted = recordMountedChats(mounted, useWorkspaceLayoutStore.getState());
  };
  // One focus change per render: the hook (cap 3) mounts c, b and a.
  for (const tabId of tabIds.slice(0, 3)) {
    focus(tabId);
    mounted = recordMountedChats(mounted, useWorkspaceLayoutStore.getState(), { settled: true });
  }
  // Five writes before the next render: the hook then mounts h with c and b.
  for (const tabId of tabIds.slice(3)) focus(tabId);
  expect([...mounted.agentIds]).toEqual(expect.arrayContaining(["h", "c", "b"]));
  mounted = recordMountedChats(mounted, useWorkspaceLayoutStore.getState(), { settled: true });
  expect([...mounted.agentIds]).toEqual(expect.arrayContaining(["h", "c", "b"]));
});
