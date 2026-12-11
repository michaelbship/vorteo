import {
  collectAllPanes,
  collectAllTabs,
  type SheetTab,
  type WorkspaceLayout,
} from "@/stores/workspace-layout-store";
import type { StreamItem } from "@/types/stream";

/** A chat whose timeline the session store holds. */
export interface LoadedTimeline {
  agentId: string;
  /** When the chat was last on screen, in visibility order; larger is more recent. */
  lastVisible: number;
  characters: number;
  isProtected: boolean;
}

const MAX_TIMELINES = 12;
const MAX_CHARACTERS = 16_000_000;
// Evicting below the limits lets a batch of releases share one subscription rewrite.
const TIMELINES_AFTER_EVICTION = 8;
const CHARACTERS_AFTER_EVICTION = 12_000_000;

/** Fewer loaded timelines than an eviction leaves need no periodic review. */
export function needsRetentionReview(loadedTimelineCount: number): boolean {
  return loadedTimelineCount > TIMELINES_AFTER_EVICTION;
}

/** The least recently visible unprotected timelines to release, once over budget. */
export function selectTimelinesToEvict(timelines: readonly LoadedTimeline[]): string[] {
  const candidates = timelines
    .filter((timeline) => !timeline.isProtected)
    .sort((left, right) => right.lastVisible - left.lastVisible);
  let characters = candidates.reduce((total, timeline) => total + timeline.characters, 0);
  if (candidates.length <= MAX_TIMELINES && characters <= MAX_CHARACTERS) return [];
  const evicted: string[] = [];
  while (candidates.length > TIMELINES_AFTER_EVICTION || characters > CHARACTERS_AFTER_EVICTION) {
    const oldest = candidates.pop();
    if (!oldest) break;
    characters -= oldest.characters;
    evicted.push(oldest.agentId);
  }
  return evicted;
}

const itemCharacters = new WeakMap<StreamItem, number>();

function countValueCharacters(value: unknown): number {
  if (typeof value === "string") return value.length;
  if (value === null || typeof value !== "object" || value instanceof Date) return 0;
  let total = 0;
  for (const entry of Array.isArray(value) ? value : Object.values(value)) {
    total += countValueCharacters(entry);
  }
  return total;
}

/** Approximate size: the text the rows hold. Rows are immutable, so each is counted once. */
export function countTimelineCharacters(items: readonly StreamItem[]): number {
  let total = 0;
  for (const item of items) {
    let characters = itemCharacters.get(item);
    if (characters === undefined) {
      characters = countValueCharacters(item);
      itemCharacters.set(item, characters);
    }
    total += characters;
  }
  return total;
}

export interface WorkspaceTabLayouts {
  layoutByWorkspace: Record<string, WorkspaceLayout>;
  sheetsByWorkspace: Record<string, readonly SheetTab[]>;
}

/** Chats whose panels may be mounted, and each pane's recently active tabs, newest first. */
export interface MountedChats {
  agentIds: ReadonlySet<string>;
  recentTabIdsByPane: ReadonlyMap<string, readonly string[]>;
}

export const NO_MOUNTED_CHATS: MountedChats = {
  agentIds: new Set(),
  recentTabIdsByPane: new Map(),
};

// `use-mounted-tab-set.ts` keeps a pane's three most recently active tabs mounted. Its hook sees
// only rendered focus changes while this sees every store write, so it remembers two more.
const REMEMBERED_TABS_PER_PANE = 5;

/** A superset of the chats that workspace panes and sheets keep mounted. */
export function recordMountedChats(
  previous: MountedChats,
  layouts: WorkspaceTabLayouts,
): MountedChats {
  const agentIds = new Set<string>();
  const recentTabIdsByPane = new Map<string, readonly string[]>();
  for (const [workspaceKey, layout] of Object.entries(layouts.layoutByWorkspace)) {
    const agentIdByTabId = new Map<string, string>();
    for (const tab of collectAllTabs(layout.root)) {
      if (tab.target.kind === "agent") agentIdByTabId.set(tab.tabId, tab.target.agentId);
    }
    for (const pane of collectAllPanes(layout.root)) {
      const paneKey = `${workspaceKey}\u0000${pane.id}`;
      const open = new Set(pane.tabIds);
      // A pane without a valid focus shows its first tab.
      const active =
        pane.focusedTabId && open.has(pane.focusedTabId) ? pane.focusedTabId : pane.tabIds[0];
      const earlier = (previous.recentTabIdsByPane.get(paneKey) ?? []).filter(
        (tabId) => tabId !== active && open.has(tabId),
      );
      const recent = (active ? [active, ...earlier] : earlier).slice(0, REMEMBERED_TABS_PER_PANE);
      recentTabIdsByPane.set(paneKey, recent);
      for (const tabId of recent) {
        const agentId = agentIdByTabId.get(tabId);
        if (agentId) agentIds.add(agentId);
      }
    }
  }
  for (const sheets of Object.values(layouts.sheetsByWorkspace)) {
    for (const { tab } of sheets) if (tab.target.kind === "agent") agentIds.add(tab.target.agentId);
  }
  return { agentIds, recentTabIdsByPane };
}
