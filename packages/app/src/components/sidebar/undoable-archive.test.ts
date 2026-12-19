import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearAllPendingUndoArchives,
  commitSidebarArchive,
  isUndoableArchivePending,
  pendingUndoArchiveTitles,
  scheduleUndoableArchive,
  undoAllPendingArchives,
  UNDO_ARCHIVE_DELAY_MS,
} from "./undoable-archive";

describe("undoable archive scheduler", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clearAllPendingUndoArchives();
  });

  afterEach(() => {
    clearAllPendingUndoArchives();
    vi.useRealTimers();
  });

  it("commits archive after the 5-second undo window expires", () => {
    const onCommit = vi.fn();
    const onUndo = vi.fn();
    const dismissToast = vi.fn();

    scheduleUndoableArchive({
      key: "srv-1:agent-1",
      onCommit,
      onUndo,
      dismissToast,
    });

    expect(isUndoableArchivePending("srv-1:agent-1")).toBe(true);
    vi.advanceTimersByTime(UNDO_ARCHIVE_DELAY_MS - 1);
    expect(onCommit).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onUndo).not.toHaveBeenCalled();
    expect(dismissToast).toHaveBeenCalledTimes(1);
    expect(isUndoableArchivePending("srv-1:agent-1")).toBe(false);
  });

  // One toast shows at a time, so a second archive must not take the first one's Undo away.
  it("undoes every archive still in its window from the newest toast", () => {
    const first = { onCommit: vi.fn(), onUndo: vi.fn() };
    const second = { onCommit: vi.fn(), onUndo: vi.fn() };
    scheduleUndoableArchive({ key: "srv-1:a", title: "Fix login", ...first });
    vi.advanceTimersByTime(3000);
    scheduleUndoableArchive({ key: "srv-1:b", title: "Write docs", ...second });
    expect(pendingUndoArchiveTitles()).toEqual(["Fix login", "Write docs"]);

    expect(undoAllPendingArchives()).toBe(2);
    vi.advanceTimersByTime(UNDO_ARCHIVE_DELAY_MS);
    for (const archive of [first, second]) {
      expect(archive.onUndo).toHaveBeenCalledTimes(1);
      expect(archive.onCommit).not.toHaveBeenCalled();
    }
    expect(pendingUndoArchiveTitles()).toEqual([]);
  });

  it("cancels archive and invokes onUndo when undone before expiry", () => {
    const onCommit = vi.fn();
    const onUndo = vi.fn();
    const dismissToast = vi.fn();

    const handle = scheduleUndoableArchive({
      key: "srv-1:agent-2",
      onCommit,
      onUndo,
      dismissToast,
    });

    vi.advanceTimersByTime(2000);
    expect(handle.undo()).toBe(true);
    expect(handle.undo()).toBe(false);

    vi.advanceTimersByTime(UNDO_ARCHIVE_DELAY_MS);
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(onCommit).not.toHaveBeenCalled();
    expect(dismissToast).toHaveBeenCalledTimes(1);
    expect(isUndoableArchivePending("srv-1:agent-2")).toBe(false);
  });

  it("skips commit when shouldCommit returns false (e.g. thread reopened during countdown)", () => {
    const onCommit = vi.fn();
    const onUndo = vi.fn();
    const dismissToast = vi.fn();

    scheduleUndoableArchive({
      key: "srv-1:agent-3",
      shouldCommit: () => false,
      onCommit,
      onUndo,
      dismissToast,
    });

    vi.advanceTimersByTime(UNDO_ARCHIVE_DELAY_MS);
    expect(onCommit).not.toHaveBeenCalled();
    expect(onUndo).not.toHaveBeenCalled();
    expect(dismissToast).toHaveBeenCalledTimes(1);
    expect(isUndoableArchivePending("srv-1:agent-3")).toBe(false);
  });
});

// A refusal as the host sends it on the archive request's error.
function hostRefusal(reason: string): Error {
  return Object.assign(new Error(`refused: ${reason}`), { code: `archive_worker_${reason}` });
}

describe("sending a sidebar archive", () => {
  it.each([
    {
      row: "idle thread: sent asking the host to refuse busy work",
      running: false,
      confirmed: false,
      answers: [],
      host: [null],
      sent: [true],
      result: "archived",
    },
    {
      row: "a worker below is running: the owner says yes, sent again without the refusal",
      running: false,
      confirmed: false,
      answers: [true],
      host: ["subagents", null],
      sent: [true, false],
      result: "archived",
    },
    {
      row: "a worker below is running: the owner says no, the line comes back",
      running: false,
      confirmed: false,
      answers: [false],
      host: ["subagents"],
      sent: [true],
      result: "kept",
    },
    {
      row: "started running during Undo: asked first, yes sends without the refusal",
      running: true,
      confirmed: false,
      answers: [true],
      host: [null],
      sent: [false],
      result: "archived",
    },
    {
      row: "already confirmed: never asked again",
      running: true,
      confirmed: true,
      answers: [],
      host: [null],
      sent: [false],
      result: "archived",
    },
    {
      row: "any other failure: the line comes back with the error",
      running: false,
      confirmed: false,
      answers: [],
      host: ["moved"],
      sent: [true],
      result: "failed",
    },
  ])("$row", async ({ running, confirmed, answers, host, sent, result }) => {
    const pendingAnswers = [...answers];
    const pendingHost = [...host];
    const calls: boolean[] = [];
    const errors: unknown[] = [];
    let restored = false;
    const outcome = await commitSidebarArchive(
      {
        isRunning: () => running,
        confirmInterrupt: async () => pendingAnswers.shift() ?? false,
        archive: async (refuseIfBusy) => {
          calls.push(refuseIfBusy);
          const refusal = pendingHost.shift();
          if (refusal) throw hostRefusal(refusal);
        },
        restore: () => {
          restored = true;
        },
        showError: (error) => errors.push(error),
      },
      confirmed,
    );
    expect(outcome).toBe(result);
    expect(calls).toEqual(sent);
    expect(pendingAnswers).toEqual([]);
    expect(restored).toBe(result !== "archived");
    expect(errors).toHaveLength(result === "failed" ? 1 : 0);
  });
});
