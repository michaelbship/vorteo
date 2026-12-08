import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { deriveStreamTurnTiming } from "./turn-time";
import type { StreamItem } from "@/types/stream";

function user(id: string, timestamp: Date): StreamItem {
  return {
    kind: "user_message",
    id,
    text: id,
    timestamp,
  };
}

function assistant(id: string, timestamp: Date, text = id, model?: string): StreamItem {
  return {
    kind: "assistant_message",
    id,
    text,
    timestamp,
    ...(model ? { model } : {}),
  };
}

describe("deriveStreamTurnTiming", () => {
  it("starts elapsed time from the submitted prompt", () => {
    const submittedAt = new Date("2026-05-15T00:00:00.000Z");

    const timing = deriveStreamTurnTiming({
      isTurnActive: true,
      activeTurnStartedAt: submittedAt,
      tail: [],
      head: [user("submitted", submittedAt)],
    });

    assert.equal(timing.runningStartedAt, submittedAt);
  });

  it("uses the last user message as the running turn start", () => {
    const firstUserAt = new Date("2026-05-15T00:00:00.000Z");
    const secondUserAt = new Date("2026-05-15T00:01:00.000Z");

    const timing = deriveStreamTurnTiming({
      isTurnActive: true,
      activeTurnStartedAt: secondUserAt,
      tail: [
        user("u1", firstUserAt),
        assistant("a1", new Date("2026-05-15T00:00:05.000Z")),
        user("u2", secondUserAt),
      ],
      head: [assistant("a2", new Date("2026-05-15T00:01:04.000Z"))],
    });

    assert.equal(timing.runningStartedAt, secondUserAt);
    assert.equal(timing.byItemId.has("a2"), false);
  });

  it("derives completed turn timing from user and assistant item timestamps", () => {
    const userAt = new Date("2026-05-15T00:00:00.000Z");
    const assistantAt = new Date("2026-05-15T00:00:07.000Z");

    const timing = deriveStreamTurnTiming({
      isTurnActive: false,
      activeTurnStartedAt: null,
      tail: [
        user("u1", userAt),
        assistant("a1", assistantAt),
        user("u2", new Date("2026-05-15T00:01:00.000Z")),
      ],
      head: [],
    });

    // A reply from a daemon that reports no model gets exactly the timing it had before.
    assert.deepEqual(timing.byItemId.get("a1"), {
      completedAt: assistantAt,
      durationMs: 7000,
    });
  });

  it("gives the turn footer the model of the turn's last reply", () => {
    const userAt = new Date("2026-05-15T00:00:00.000Z");
    const replyAt = new Date("2026-05-15T00:00:07.000Z");

    const timing = deriveStreamTurnTiming({
      isTurnActive: false,
      activeTurnStartedAt: null,
      tail: [
        user("u1", userAt),
        assistant("a1", new Date("2026-05-15T00:00:03.000Z"), "a1", "claude-opus-4-7"),
        assistant("a2", replyAt, "a2", "claude-haiku-4-5"),
      ],
      head: [],
    });

    assert.deepEqual(timing.byItemId.get("a2"), {
      completedAt: replyAt,
      durationMs: 7000,
      model: "claude-haiku-4-5",
    });
  });

  it("maps multiple assistant chunks in one turn to the same timing", () => {
    const userAt = new Date("2026-05-15T00:00:00.000Z");
    const firstAssistantAt = new Date("2026-05-15T00:00:03.000Z");
    const lastAssistantAt = new Date("2026-05-15T00:00:07.000Z");

    const timing = deriveStreamTurnTiming({
      isTurnActive: false,
      activeTurnStartedAt: null,
      tail: [
        user("u1", userAt),
        assistant("a1", firstAssistantAt),
        assistant("a2", lastAssistantAt),
      ],
      head: [],
    });

    const expected = {
      completedAt: lastAssistantAt,
      durationMs: 7000,
    };
    assert.deepEqual(timing.byItemId.get("a1"), expected);
    assert.deepEqual(timing.byItemId.get("a2"), expected);
  });

  it("preserves the completion timestamp when a canonical turn has no visible prompt", () => {
    const firstTurnAt = new Date("2026-05-15T00:00:00.000Z");
    const hiddenPromptTurnAt = new Date("2026-05-15T00:01:07.000Z");
    const timing = deriveStreamTurnTiming({
      isTurnActive: false,
      activeTurnStartedAt: null,
      tail: [
        { ...user("u1", firstTurnAt), turnId: "turn-1" },
        {
          ...assistant("a1", new Date("2026-05-15T00:00:07.000Z")),
          turnId: "turn-1",
        },
        {
          ...assistant("hidden-prompt-a1", new Date("2026-05-15T00:01:03.000Z")),
          turnId: "turn-2",
        },
        { ...assistant("hidden-prompt-a2", hiddenPromptTurnAt), turnId: "turn-2" },
      ],
      head: [],
    });

    assert.deepEqual(timing.byItemId.get("hidden-prompt-a2"), {
      completedAt: hiddenPromptTurnAt,
      durationMs: null,
    });
  });

  it("keeps the timing map identity while a streamed delta grows the live head", () => {
    const tail = [
      user("u1", new Date("2026-05-15T00:00:00.000Z")),
      assistant("a1", new Date("2026-05-15T00:00:07.000Z")),
      user("u2", new Date("2026-05-15T00:01:00.000Z")),
    ];
    const derive = (text: string, at: string) =>
      deriveStreamTurnTiming({
        isTurnActive: true,
        activeTurnStartedAt: tail[2]?.timestamp ?? null,
        tail,
        head: [assistant("a2", new Date(at), text)],
      });

    const first = derive("one", "2026-05-15T00:01:04.000Z");
    const second = derive("one two", "2026-05-15T00:01:05.000Z");

    assert.equal(second.byItemId, first.byItemId);
    assert.deepEqual(first.byItemId.get("a1"), {
      completedAt: tail[1]?.timestamp,
      durationMs: 7000,
    });
    assert.equal(first.byItemId.has("a2"), false);
  });

  it("keeps the timing map identity when the head closed the tail's open turn", () => {
    const lastTailAt = new Date("2026-05-15T00:00:07.000Z");
    const tail = [user("u1", new Date("2026-05-15T00:00:00.000Z")), assistant("a1", lastTailAt)];
    const derive = (text: string, at: string) =>
      deriveStreamTurnTiming({
        isTurnActive: true,
        activeTurnStartedAt: null,
        tail,
        head: [
          user("u2", new Date("2026-05-15T00:01:00.000Z")),
          assistant("a2", new Date(at), text),
        ],
      });

    const first = derive("one", "2026-05-15T00:01:04.000Z");
    const second = derive("one two", "2026-05-15T00:01:05.000Z");

    assert.equal(second.byItemId, first.byItemId);
    assert.deepEqual(first.byItemId.get("a1"), {
      completedAt: lastTailAt,
      durationMs: 7000,
    });
  });

  it("produces a new timing map when the streamed turn completes", () => {
    const tail = [user("u1", new Date("2026-05-15T00:00:00.000Z"))];
    const completedAt = new Date("2026-05-15T00:00:09.000Z");
    const head = [assistant("a1", completedAt)];

    const active = deriveStreamTurnTiming({
      isTurnActive: true,
      activeTurnStartedAt: tail[0]?.timestamp ?? null,
      tail,
      head,
    });
    const completed = deriveStreamTurnTiming({
      isTurnActive: false,
      activeTurnStartedAt: null,
      tail,
      head,
    });

    assert.notEqual(completed.byItemId, active.byItemId);
    assert.equal(active.byItemId.has("a1"), false);
    assert.deepEqual(completed.byItemId.get("a1"), { completedAt, durationMs: 9000 });
  });

  it("derives fresh timing when the tail itself changes", () => {
    const firstTail = [
      user("u1", new Date("2026-05-15T00:00:00.000Z")),
      assistant("a1", new Date("2026-05-15T00:00:07.000Z")),
      user("u2", new Date("2026-05-15T00:01:00.000Z")),
    ];
    const secondTail = [...firstTail, assistant("a2", new Date("2026-05-15T00:01:03.000Z"))];
    const derive = (tail: StreamItem[]) =>
      deriveStreamTurnTiming({ isTurnActive: false, activeTurnStartedAt: null, tail, head: [] });

    const first = derive(firstTail);
    const second = derive(secondTail);

    assert.notEqual(second.byItemId, first.byItemId);
    assert.equal(first.byItemId.has("a2"), false);
    assert.deepEqual(second.byItemId.get("a2"), {
      completedAt: secondTail[3]?.timestamp,
      durationMs: 3000,
    });
  });
});

it("times a heartbeat that ends with tools and no assistant text", () => {
  const trigger: StreamItem = {
    kind: "tool_call",
    id: "trigger",
    timestamp: new Date("2026-05-15T00:00:00Z"),
    turnId: "heartbeat",
    payload: {
      source: "agent",
      data: {
        provider: "claude",
        callId: "trigger",
        name: "heartbeat",
        status: "completed",
        error: null,
        detail: { type: "plain_text", text: "Check progress" },
      },
    },
  };
  const tool: StreamItem = { ...trigger, id: "last", timestamp: new Date("2026-05-15T00:00:05Z") };
  const timing = deriveStreamTurnTiming({
    tail: [trigger, tool],
    head: [],
    isTurnActive: false,
    activeTurnStartedAt: null,
  });
  assert.equal(timing.byItemId.get("last")?.durationMs, 5000);
});

describe("turn timing counts only time spent working", () => {
  const at = (iso: string) => new Date(iso);
  // The owner's thread began this turn with a background-task notification; any trigger behaves
  // the same here, and a prompt is one on every base this change merges into.
  const stoppedPrompt: StreamItem = {
    ...user("stopped-prompt", at("2026-12-06T09:39:00Z")),
    turnId: "stopped",
  };
  const switchMarker = (timestamp: Date): StreamItem => ({
    kind: "profile_switch",
    id: "switch",
    timestamp,
    switchId: "switch",
    reason: "manual",
    from: { provider: "claude", model: "claude-fable-5-2" },
    to: { provider: "claude-personal", model: "claude-opus-5-5" },
    carriedContextChars: 0,
  });
  const laterRowWithoutTurn: StreamItem = {
    kind: "tool_call",
    id: "owner-command",
    timestamp: at("2026-12-06T12:39:05Z"),
    payload: {
      source: "agent",
      data: {
        provider: "claude",
        callId: "owner-command",
        name: "owner_command",
        status: "completed",
        error: null,
        detail: { type: "shell", command: "git status" },
        metadata: { ownerCommand: true },
      },
    },
  };
  const cases: Array<{
    name: string;
    items: StreamItem[];
    expected: Record<string, { completedAt: Date; durationMs: number | null }>;
  }> = [
    {
      // The owner's thread: a turn stopped at once on a usage limit; 63 hours later the owner
      // switched accounts and asked a question.
      name: "a turn stopped at a usage limit, then a switch and a new prompt days later",
      items: [
        stoppedPrompt,
        { ...assistant("limit", at("2026-12-06T09:39:04Z")), turnId: "stopped" },
        switchMarker(at("2026-12-09T00:34:00Z")),
        { ...user("question", at("2026-12-09T00:35:00Z")), turnId: "after" },
        { ...assistant("answer", at("2026-12-09T00:35:20Z")), turnId: "after" },
      ],
      expected: {
        limit: { completedAt: at("2026-12-06T09:39:04Z"), durationMs: 4000 },
        answer: { completedAt: at("2026-12-09T00:35:20Z"), durationMs: 20_000 },
      },
    },
    {
      name: "a reply on the new account with no new prompt times from the switch",
      items: [
        stoppedPrompt,
        { ...assistant("limit", at("2026-12-06T09:39:04Z")), turnId: "stopped" },
        switchMarker(at("2026-12-09T00:34:00Z")),
        { ...assistant("continued", at("2026-12-09T00:34:30Z")), turnId: "continued" },
      ],
      expected: {
        limit: { completedAt: at("2026-12-06T09:39:04Z"), durationMs: 4000 },
        continued: { completedAt: at("2026-12-09T00:34:30Z"), durationMs: 30_000 },
      },
    },
    {
      // A switch needs an idle thread and closes its session, so work after it is a new run even
      // when the new session numbers its turns from the start again and repeats the identity.
      name: "a reply on the new account with no new prompt and the stopped turn's identity",
      items: [
        stoppedPrompt,
        { ...assistant("limit", at("2026-12-06T09:39:04Z")), turnId: "stopped" },
        switchMarker(at("2026-12-09T00:34:00Z")),
        { ...assistant("continued", at("2026-12-09T00:34:30Z")), turnId: "stopped" },
      ],
      expected: {
        limit: { completedAt: at("2026-12-06T09:39:04Z"), durationMs: 4000 },
        continued: { completedAt: at("2026-12-09T00:34:30Z"), durationMs: 30_000 },
      },
    },
    {
      // Seen end to end: the prompt after a switch can carry the stopped run's identity. The
      // switch still separates the turns on screen, so their times must stay separate too.
      name: "a prompt after a switch that is filed under the stopped run",
      items: [
        stoppedPrompt,
        { ...assistant("limit", at("2026-12-06T09:39:04Z")), turnId: "stopped" },
        switchMarker(at("2026-12-09T00:34:00Z")),
        { ...user("question", at("2026-12-09T00:35:00Z")), turnId: "stopped" },
        { ...assistant("answer", at("2026-12-09T00:35:20Z")), turnId: "stopped" },
      ],
      expected: {
        limit: { completedAt: at("2026-12-06T09:39:04Z"), durationMs: 4000 },
        answer: { completedAt: at("2026-12-09T00:35:20Z"), durationMs: 20_000 },
      },
    },
    {
      name: "a row the owner or daemon adds hours later without a turn",
      items: [
        stoppedPrompt,
        { ...assistant("reply", at("2026-12-06T09:39:05Z")), turnId: "stopped" },
        laterRowWithoutTurn,
      ],
      expected: { reply: { completedAt: at("2026-12-06T09:39:05Z"), durationMs: 5000 } },
    },
    {
      name: "history without turn identities, then a switch hours later",
      items: [
        user("old-prompt", at("2026-12-06T09:00:00Z")),
        assistant("old-reply", at("2026-12-06T09:00:06Z")),
        switchMarker(at("2026-12-06T14:00:00Z")),
        user("next-prompt", at("2026-12-06T14:01:00Z")),
      ],
      expected: { "old-reply": { completedAt: at("2026-12-06T09:00:06Z"), durationMs: 6000 } },
    },
  ];

  it.each(cases)("$name", ({ items, expected }) => {
    const timing = deriveStreamTurnTiming({
      isTurnActive: false,
      activeTurnStartedAt: null,
      tail: items,
      head: [],
    });
    for (const [id, value] of Object.entries(expected)) {
      assert.deepEqual(timing.byItemId.get(id), value, id);
    }
  });
});
