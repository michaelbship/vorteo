import { describe, expect, it } from "vitest";
import type { SidebarStatusKeyState } from "@/utils/sidebar-agent-state";
import { orderCardRows } from "./order";

interface Row {
  id: string;
  bucket: SidebarStatusKeyState | null;
  minute: number | null;
}

function at(minute: number | null) {
  return minute === null ? null : new Date(Date.UTC(2026, 11, 14, 10, minute));
}

describe("orderCardRows", () => {
  it("orders needs_input and failed oldest-first, while keeping running, waiting, attention, and done newest-first", () => {
    const rows: Row[] = [
      { id: "done-old", bucket: "done", minute: 1 },
      { id: "done-new", bucket: "done", minute: 5 },
      { id: "wait-old", bucket: "waiting", minute: 2 },
      { id: "wait-new", bucket: "waiting", minute: 6 },
      { id: "run-old", bucket: "running", minute: 3 },
      { id: "run-new", bucket: "running", minute: 7 },
      { id: "attn-old", bucket: "attention", minute: 4 },
      { id: "attn-new", bucket: "attention", minute: 8 },
      { id: "fail-new", bucket: "failed", minute: 9 },
      { id: "fail-old", bucket: "failed", minute: 2 },
      { id: "ask-new", bucket: "needs_input", minute: 10 },
      { id: "ask-old", bucket: "needs_input", minute: 1 },
      { id: "ask-untimed", bucket: "needs_input", minute: null },
    ];

    const ordered = orderCardRows(rows, (row) => ({
      bucket: row.bucket,
      enteredAt: at(row.minute),
    }));

    expect(ordered.map((row) => row.id)).toEqual([
      "ask-old",
      "ask-new",
      "ask-untimed",
      "fail-old",
      "fail-new",
      "attn-new",
      "attn-old",
      "run-new",
      "run-old",
      "wait-new",
      "wait-old",
      "done-new",
      "done-old",
    ]);
  });
});
