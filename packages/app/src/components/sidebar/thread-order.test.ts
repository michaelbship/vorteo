import { describe, expect, it } from "vitest";
import type { StateStorage } from "zustand/middleware";
import {
  createSidebarThreadOrderStore,
  migrateSidebarThreadOrderState,
  SIDEBAR_THREAD_ORDER_STORAGE_KEY,
} from "@/stores/sidebar-thread-order-store";
import type { WorkspaceThreadRow } from "@/utils/workspace-agent-activity";
import {
  extractThreadOrderTimestamps,
  orderWorkspaceThreadRows,
  shouldShowProjectsHeaderThreadOrderToggle,
  type ThreadOrderTimestamps,
} from "./thread-order";

const BASE_TIME = Date.parse("2026-12-16T12:00:00.000Z");

function row(
  agentId: string,
  state: WorkspaceThreadRow["state"],
  enteredOffsetMin = 0,
): WorkspaceThreadRow {
  return {
    agentId,
    title: `Thread ${agentId}`,
    state,
    openQuestions: state === "needs_input" ? 1 : 0,
    enteredAt: new Date(BASE_TIME - enteredOffsetMin * 60_000),
  };
}

function tsMap(
  entries: Array<{ id: string; createdOffsetMin: number; recentOffsetMin: number }>,
): ReadonlyMap<string, ThreadOrderTimestamps> {
  return new Map(
    entries.map(({ id, createdOffsetMin, recentOffsetMin }) => [
      id,
      {
        createdAtMs: BASE_TIME - createdOffsetMin * 60_000,
        recentActivityMs: BASE_TIME - recentOffsetMin * 60_000,
      },
    ]),
  );
}

function createMemoryStorage(initial: Record<string, string> = {}) {
  const entries = new Map<string, string>(Object.entries(initial));
  const storage: StateStorage = {
    getItem: (name) => entries.get(name) ?? null,
    setItem: (name, value) => {
      entries.set(name, value);
    },
    removeItem: (name) => {
      entries.delete(name);
    },
  };
  return { storage, entries };
}

describe("thread-order toggle visibility", () => {
  it("shows the Clock toggle strictly in Projects view and hides it in Status view", () => {
    expect(shouldShowProjectsHeaderThreadOrderToggle("project")).toBe(true);
    expect(shouldShowProjectsHeaderThreadOrderToggle("status")).toBe(false);
  });
});

describe("sidebar-thread-order persisted store", () => {
  it("defaults to created, toggles cleanly, persists across rehydration, and recovers from invalid storage", async () => {
    expect(migrateSidebarThreadOrderState(null)).toEqual({ mode: "created" });
    expect(migrateSidebarThreadOrderState({ mode: "bogus" })).toEqual({ mode: "created" });
    expect(migrateSidebarThreadOrderState({ mode: "recent" })).toEqual({ mode: "recent" });

    const { storage, entries } = createMemoryStorage();
    const first = createSidebarThreadOrderStore(storage);
    await first.persist.rehydrate();
    expect(first.getState().mode).toBe("created");

    first.getState().toggleMode();
    expect(first.getState().mode).toBe("recent");
    await Promise.resolve();
    expect(entries.has(SIDEBAR_THREAD_ORDER_STORAGE_KEY)).toBe(true);

    const restored = createSidebarThreadOrderStore(storage);
    await restored.persist.rehydrate();
    expect(restored.getState().mode).toBe("recent");

    restored.getState().toggleMode();
    expect(restored.getState().mode).toBe("created");
  });
});

describe("extractThreadOrderTimestamps & orderWorkspaceThreadRows", () => {
  it("keeps createdAt immutable while taking the latest valid activity timestamp", () => {
    const sampleRow = row("a", "done", 30);
    const extracted = extractThreadOrderTimestamps(
      sampleRow,
      {
        createdAt: new Date(BASE_TIME - 180 * 60_000),
        updatedAt: new Date(BASE_TIME - 20 * 60_000),
        lastActivityAt: new Date(BASE_TIME - 10 * 60_000),
        lastUserMessageAt: new Date(BASE_TIME - 15 * 60_000),
        attentionTimestamp: null,
      },
      new Date(BASE_TIME - 2 * 60_000),
    );
    expect(extracted.createdAtMs).toBe(BASE_TIME - 180 * 60_000);
    expect(extracted.recentActivityMs).toBe(BASE_TIME - 2 * 60_000);
  });

  it("puts a thread back in its place once it is read, though its row still holds the unread time", () => {
    const rowMadeWhileUnread = row("a", "running", 0);
    const extracted = extractThreadOrderTimestamps(rowMadeWhileUnread, {
      createdAt: new Date(BASE_TIME - 180 * 60_000),
      updatedAt: new Date(BASE_TIME - 20 * 60_000),
      lastActivityAt: new Date(BASE_TIME - 30 * 60_000),
      lastUserMessageAt: null,
      attentionTimestamp: null,
    });
    expect(extracted.recentActivityMs).toBe(BASE_TIME - 20 * 60_000);
  });

  it("orders deterministically in Newest-first (created) and Recent-activity modes with stable tie-breakers", () => {
    const sampleRows: WorkspaceThreadRow[] = [
      row("oldest-urgent", "needs_input", 5),
      row("mid-running", "running", 1),
      row("older-attention", "attention", 20),
      row("newest-done", "done", 12),
      row("old-done-just-updated", "done", 2),
    ];

    const timestamps = tsMap([
      { id: "newest-done", createdOffsetMin: 10, recentOffsetMin: 12 },
      { id: "mid-running", createdOffsetMin: 40, recentOffsetMin: 1 },
      { id: "older-attention", createdOffsetMin: 90, recentOffsetMin: 20 },
      { id: "old-done-just-updated", createdOffsetMin: 120, recentOffsetMin: 2 },
      { id: "oldest-urgent", createdOffsetMin: 240, recentOffsetMin: 5 },
    ]);

    expect(
      orderWorkspaceThreadRows({
        layout: "newest",
        rows: sampleRows,
        mode: "created",
        timestampsByAgentId: timestamps,
      }).map((r) => r.agentId),
    ).toEqual([
      "newest-done",
      "mid-running",
      "older-attention",
      "old-done-just-updated",
      "oldest-urgent",
    ]);

    expect(
      orderWorkspaceThreadRows({
        layout: "newest",
        rows: sampleRows,
        mode: "recent",
        timestampsByAgentId: timestamps,
      }).map((r) => r.agentId),
    ).toEqual([
      "mid-running",
      "old-done-just-updated",
      "oldest-urgent",
      "newest-done",
      "older-attention",
    ]);

    const tiedRows = [row("z-thread", "done", 1), row("a-thread", "running", 1)];
    const tiedTs = tsMap([
      { id: "z-thread", createdOffsetMin: 10, recentOffsetMin: 1 },
      { id: "a-thread", createdOffsetMin: 10, recentOffsetMin: 1 },
    ]);
    expect(
      orderWorkspaceThreadRows({
        layout: "newest",
        rows: tiedRows,
        mode: "created",
        timestampsByAgentId: tiedTs,
      }).map((r) => r.agentId),
    ).toEqual(["a-thread", "z-thread"]);
  });
});

it("preserves input identity in standard layout and when a focused list has one thread", () => {
  const rows = [row("urgent", "needs_input"), row("newer", "done")];
  const timestampsByAgentId = tsMap([
    { id: "urgent", createdOffsetMin: 10, recentOffsetMin: 0 },
    { id: "newer", createdOffsetMin: 1, recentOffsetMin: 1 },
  ]);
  expect(
    orderWorkspaceThreadRows({ rows, mode: "created", layout: "urgency", timestampsByAgentId }),
  ).toBe(rows);

  const one = rows.slice(0, 1);
  expect(
    orderWorkspaceThreadRows({
      rows: one,
      mode: "created",
      layout: "newest",
      timestampsByAgentId,
    }),
  ).toBe(one);
});

it("keeps creation order when a turn changes the urgency order, including a missing creation date", () => {
  const known = row("a-known", "done", 10);
  const missing = row("z-missing", "running", 1);
  const timestampsByAgentId = tsMap([
    { id: known.agentId, createdOffsetMin: 40, recentOffsetMin: 1 },
  ]);
  const after = [row("z-missing", "needs_input", 0), known];
  for (const rows of [[known, missing], after]) {
    expect(
      orderWorkspaceThreadRows({
        rows,
        mode: "created",
        layout: "newest",
        timestampsByAgentId,
      }).map((thread) => thread.agentId),
    ).toEqual([known.agentId, missing.agentId]);
  }
});
