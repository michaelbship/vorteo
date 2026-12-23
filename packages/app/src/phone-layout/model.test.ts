import { describe, expect, it } from "vitest";
import {
  EMPTY_PHONE_THREAD_SIGNALS,
  isPhoneCapsuleLayout,
  resolvePhoneComposerRow,
  resolvePhoneMicroCards,
  resolvePhoneThreadCardRoute,
  showsPlainThreadDoor,
  type PhoneComposerRowInput,
  type PhoneThreadSignals,
} from "./model";

function row(overrides: Partial<PhoneComposerRowInput>) {
  return resolvePhoneComposerRow({
    phone: true,
    fullscreen: false,
    hasSubmission: false,
    canQueue: true,
    isSubmitLoading: false,
    ...overrides,
  });
}

const BUSY_THREAD: PhoneThreadSignals = {
  openQuestions: 2,
  hasQuestions: true,
  newArtifacts: 1,
  totalArtifacts: 4,
  liveSubagents: 3,
  tasks: { completed: 2, active: 1, blocked: 0, total: 5, credit: 2 },
  hasJournal: true,
  contextPercent: 41,
};

/** Everything answered, seen and finished: the cards exist but nothing is live. */
const QUIET_THREAD: PhoneThreadSignals = {
  openQuestions: 0,
  hasQuestions: true,
  newArtifacts: 0,
  totalArtifacts: 4,
  liveSubagents: 0,
  tasks: { completed: 5, active: 0, blocked: 0, total: 5, credit: 5 },
  hasJournal: true,
  contextPercent: 41,
};

describe("phone layout", () => {
  it("keeps stock controls and tiles unless the capsule is selected at a compact width", () => {
    const standard = isPhoneCapsuleLayout({ compact: true, setting: "docked" });
    expect(standard).toBe(false);
    expect(row({ phone: standard })).toEqual({ showQueue: true, showSend: true });
    expect(isPhoneCapsuleLayout({ compact: false, setting: "floating" })).toBe(false);
    expect(isPhoneCapsuleLayout({ compact: true, setting: "floating" })).toBe(true);
  });

  it("draws Queue and Send only while there is something to act on", () => {
    // Empty draft: nothing to send or queue, whether or not a turn is running.
    expect(row({})).toEqual({ showQueue: false, showSend: false });
    // A draft: Send, and Queue beside it. On a stopped thread with a paused queue, Queue holds
    // the draft where Send would deliver it, so it is not limited to a running turn.
    expect(row({ hasSubmission: true })).toEqual({ showQueue: true, showSend: true });
    // A thread that cannot queue never shows Queue.
    expect(row({ hasSubmission: true, canQueue: false })).toEqual({
      showQueue: false,
      showSend: true,
    });
    // A loading submit keeps its spinner.
    expect(row({ isSubmitLoading: true }).showSend).toBe(true);
  });

  it("leaves every other composer with its fixed actions", () => {
    expect(row({ phone: false })).toEqual({ showQueue: true, showSend: true });
    expect(row({ phone: false, canQueue: false })).toEqual({ showQueue: false, showSend: true });
    // The fullscreen editor keeps its own toolbar on a phone too.
    expect(row({ fullscreen: true })).toEqual({ showQueue: true, showSend: true });
  });

  it("keeps one micro card for every card the thread has, most urgent first", () => {
    expect(resolvePhoneMicroCards(EMPTY_PHONE_THREAD_SIGNALS)).toEqual([]);
    const busy = resolvePhoneMicroCards(BUSY_THREAD);
    expect(busy.map((card) => [card.id, card.tone, card.card])).toEqual([
      ["questions", "needs-you", "questions"],
      ["artifacts", "review", "previews"],
      ["subagents", "calm", "subagents"],
      ["tasks", "calm", "tasks"],
      ["journal", "calm", "journal"],
      ["context", "calm", "context"],
    ]);
    expect(busy.map(({ label }) => label.match(/\d+/g)?.map(Number) ?? [])).toEqual([
      [2],
      [1],
      [3],
      [2, 5],
      [],
      [41],
    ]);
    // Answered questions, seen artifacts and a finished checklist keep their card, calmly.
    const quiet = resolvePhoneMicroCards(QUIET_THREAD);
    expect(quiet.map((card) => [card.id, card.tone])).toEqual([
      ["questions", "calm"],
      ["artifacts", "calm"],
      ["tasks", "calm"],
      ["journal", "calm"],
      ["context", "calm"],
    ]);
    expect(quiet[0]?.label).toBe("");
    expect(Number(quiet[1]?.label)).toBe(4);
  });

  it("routes the complete card group to the selected thread's sheet, with a door even without signals", () => {
    const thread = { serverId: "host-a", agentId: "thread-a" };
    const opened = { ...thread, hostName: "card-sheet" };
    expect(
      resolvePhoneThreadCardRoute({ thread, sheet: null, hasComposer: true }).inPhoneSheet,
    ).toBe(false);
    const cards = resolvePhoneMicroCards(EMPTY_PHONE_THREAD_SIGNALS);
    expect(showsPlainThreadDoor(cards.length)).toBe(true);
    expect(
      resolvePhoneThreadCardRoute({
        thread,
        sheet: { ...thread, hostName: null },
        hasComposer: true,
      }),
    ).toEqual({ inPhoneSheet: true, hostName: null });
    expect(resolvePhoneThreadCardRoute({ thread, sheet: opened, hasComposer: true })).toEqual({
      inPhoneSheet: true,
      hostName: "card-sheet",
    });
    expect(
      resolvePhoneThreadCardRoute({
        thread,
        sheet: { ...opened, serverId: "host-b" },
        hasComposer: true,
      }).inPhoneSheet,
    ).toBe(false);
    expect(
      resolvePhoneThreadCardRoute({ thread, sheet: opened, hasComposer: false }).inPhoneSheet,
    ).toBe(false);
  });

  it("leads with a plain door only while the thread has no micro card", () => {
    expect(showsPlainThreadDoor(0)).toBe(true);
    expect(showsPlainThreadDoor(6)).toBe(false);
  });
});
