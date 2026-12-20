import type { AgentQuestion } from "@getpaseo/protocol/agent-questions";
import { expect, test } from "vitest";
import {
  answeredFrom,
  answeredMetaText,
  answeredRowSummary,
  blockedTasks,
  compareOpenQuestionsFifo,
  composeOptionAnswer,
  composeTextAnswer,
  formatQuestionAskedLabel,
  groupQuestions,
  nextQuestionDisclosureTransition,
  openQuestionCount,
  parseAskedDate,
  questionDisclosureThreadKey,
  questionReviewNotes,
  questionReviewTrail,
  supervisorAnswerLabel,
  triageReviewerLabel,
  workspaceOpenQuestionCount,
} from "./model";

function question(id: string, overrides: Partial<AgentQuestion> = {}): AgentQuestion {
  return {
    id,
    question: `Question ${id}`,
    why: "It blocks the release.",
    recommendedDefault: "Ship tomorrow",
    askedAt: "2026-10-18T10:00:00.000Z",
    askedBy: "agent",
    status: "open",
    ...overrides,
  };
}

test("open questions keep ask order, answered ones show newest first and withdrawn ones are hidden", () => {
  const groups = groupQuestions([
    question("a", { status: "answered", answer: "Yes", answeredAt: "2026-10-18T11:00:00.000Z" }),
    question("b"),
    question("c", { status: "withdrawn" }),
    question("d", { status: "answered", answer: "No", answeredAt: "2026-10-18T12:00:00.000Z" }),
    question("e"),
  ]);
  expect(groups.open.map((item) => item.id)).toEqual(["b", "e"]);
  expect(groups.answered.map((item) => item.id)).toEqual(["d", "a"]);
});

test("blocked tasks resolve to this thread's Vorteo task titles and skip deleted ones", () => {
  const tasks = [
    { id: "api", text: "Build API", completed: false, source: "vorteo" as const },
    { id: "native", text: "Provider task", completed: false, source: "provider" as const },
  ];
  expect(blockedTasks(question("a", { blocks: ["api", "native", "gone"] }), tasks)).toEqual([
    { id: "api", text: "Build API" },
  ]);
});

test("workspace count sums open questions across active threads only", () => {
  const agents = [
    { id: "one", workspaceId: "w", archivedAt: null, questions: [question("a"), question("b")] },
    {
      id: "two",
      workspaceId: "w",
      archivedAt: null,
      questions: [question("c", { status: "answered" })],
    },
    { id: "archived", workspaceId: "w", archivedAt: new Date(), questions: [question("d")] },
    { id: "pending", workspaceId: "w", archivedAt: null, questions: [question("e")] },
    { id: "other", workspaceId: "x", archivedAt: null, questions: [question("f")] },
    { id: "legacy", workspaceId: "w", archivedAt: null },
  ];
  expect(workspaceOpenQuestionCount(agents, "w", new Set(["pending"]))).toBe(2);
});

test("answered rows name the interface that answered", () => {
  expect(answeredFrom("mobile:client-1")).toBe("the Vorteo app");
  expect(answeredFrom("browser:client-2")).toBe("a browser");
  expect(answeredFrom("owner")).toBeNull();
  expect(answeredFrom(undefined)).toBeNull();
});

test("photo attachments synthesize fallback text when no words are typed and mark edited/option source", () => {
  const photo = {
    id: "att-1",
    mimeType: "image/png",
    storageType: "web-indexeddb" as const,
    storageKey: "att-1",
    fileName: "shot.png",
    byteSize: 512,
    createdAt: 1,
  };
  const textQ = question("t");
  expect(composeTextAnswer(textQ, "", [photo])).toEqual({
    answer: "[1 image attached]",
    source: "edited",
    attachments: [photo],
  });
  expect(composeTextAnswer(textQ, textQ.recommendedDefault, [photo])).toEqual({
    answer: textQ.recommendedDefault,
    source: "edited",
    attachments: [photo],
  });

  const choiceQ = question("c", {
    recommendedOptionIds: ["yes"],
    input: {
      kind: "choice",
      options: [
        { id: "yes", label: "Yes" },
        { id: "change", label: "Change", needsNote: true },
      ],
    },
  });
  expect(composeTextAnswer(choiceQ, "", [photo, { ...photo, id: "att-2" }])).toEqual({
    answer: "[2 images attached]",
    source: "other",
    attachments: [photo, { ...photo, id: "att-2" }],
  });
  expect(composeOptionAnswer(choiceQ, ["yes"], "", [photo])).toEqual({
    answer: "Yes",
    optionIds: ["yes"],
    source: "option",
    attachments: [photo],
  });
});

test("supervisor-stage open questions are excluded from owner open groups and counts", () => {
  const list = [
    question("owner-open"),
    question("boss-review", { audience: "supervisor", reviewerAgentId: "boss-1" }),
    question("boss-answered", {
      status: "answered",
      answer: "Use dark default.",
      answeredBy: "boss-1",
      answeredByRole: "supervisor",
      answeredByTitle: "Coordinator",
      answeredAt: "2026-10-18T12:00:00.000Z",
    }),
  ];
  const groups = groupQuestions(list);
  expect(groups.open.map((item) => item.id)).toEqual(["owner-open"]);
  expect(groups.answered.map((item) => item.id)).toEqual(["boss-answered"]);
  expect(openQuestionCount(list)).toBe(1);
});

test("questionReviewTrail and questionReviewNotes format escalation chains cleanly", () => {
  expect(questionReviewTrail(question("solo"))).toBeNull();
  expect(
    questionReviewTrail(
      question("asked-only", {
        escalationTrail: [
          {
            agentId: "helper-1",
            agentTitle: "Quote Checker",
            action: "asked",
            at: "2026-12-15T01:00:00.000Z",
          },
        ],
      }),
    ),
  ).toBeNull();

  const climbed = question("climbed", {
    escalationTrail: [
      {
        agentId: "helper-1",
        agentTitle: "Quote Checker",
        action: "asked",
        at: "2026-12-15T01:00:00.000Z",
      },
      {
        agentId: "task-1",
        agentTitle: "Roof Task",
        action: "escalated",
        at: "2026-12-15T01:02:00.000Z",
        note: "Added full bid comparison.",
      },
      {
        agentId: "coord-1",
        agentTitle: "Coordinator",
        action: "escalated",
        at: "2026-12-15T01:04:00.000Z",
        note: "Genuine owner preference call.",
      },
    ],
  });
  expect(questionReviewTrail(climbed)).toBe("Reviewed by Roof Task → Coordinator");
  expect(questionReviewNotes(climbed)).toEqual([
    {
      key: "task-1:2026-12-15T01:02:00.000Z:escalated:Added full bid comparison.",
      reviewer: "Roof Task",
      note: "Added full bid comparison.",
      autoPromoted: false,
    },
    {
      key: "coord-1:2026-12-15T01:04:00.000Z:escalated:Genuine owner preference call.",
      reviewer: "Coordinator",
      note: "Genuine owner preference call.",
      autoPromoted: false,
    },
  ]);

  const autoOnly = question("stalled", {
    escalationTrail: [
      {
        agentId: "task-1",
        agentTitle: "Roof Task",
        action: "stall_escalated",
        at: "2026-12-15T01:12:00.000Z",
        note: "Supervisor review timed out; auto-promoted.",
      },
    ],
  });
  expect(questionReviewTrail(autoOnly)).toBe("Auto-promoted past Roof Task");

  const mixed = question("mixed", {
    escalationTrail: [
      {
        agentId: "task-1",
        agentTitle: "Roof Task",
        action: "escalated",
        at: "2026-12-15T01:02:00.000Z",
      },
      {
        agentId: "coord-1",
        action: "stall_escalated",
        at: "2026-12-15T01:12:00.000Z",
      },
    ],
  });
  expect(questionReviewTrail(mixed)).toBe("Reviewed by Roof Task · Auto-promoted past Supervisor");

  // Distinct unnamed supervisors keep both hops; identical duplicate records collapse cleanly.
  const distinctAndDuplicate = question("dedup", {
    escalationTrail: [
      {
        agentId: "sup-1",
        action: "escalated",
        at: "2026-12-15T01:01:00.000Z",
        note: "Needs wider context.",
      },
      {
        agentId: "sup-1",
        action: "escalated",
        at: "2026-12-15T01:01:00.000Z",
        note: "Needs wider context.",
      },
      {
        agentId: "sup-2",
        action: "escalated",
        at: "2026-12-15T01:03:00.000Z",
        note: "Passing up to owner.",
      },
    ],
  });
  expect(questionReviewTrail(distinctAndDuplicate)).toBe("Reviewed by Supervisor → Supervisor");
  expect(questionReviewNotes(distinctAndDuplicate)).toHaveLength(2);
});

test("triageReviewerLabel and supervisor answer labels distinguish bosses from owners", () => {
  expect(triageReviewerLabel("Roof Task")).toBe("Under review by Roof Task");
  expect(triageReviewerLabel("   ")).toBe("Under boss review");
  expect(triageReviewerLabel(null)).toBe("Under boss review");

  const bossAnswered = question("boss-ans", {
    status: "answered",
    answer: "Use dark default",
    answeredBy: "coord-1",
    answeredByRole: "supervisor",
    answeredByTitle: "Coordinator",
    answerDeliveredAt: "2026-12-15T02:00:00.000Z",
  });
  expect(supervisorAnswerLabel(bossAnswered)).toBe("Coordinator");
  expect(answeredMetaText(bossAnswered, "2m ago")).toBe("Answered 2m ago by Coordinator");
  expect(answeredRowSummary(bossAnswered, "2m ago")).toBe(
    "Answered by Coordinator: Use dark default · 2m ago",
  );

  const ownerAnswered = question("owner-ans", {
    status: "answered",
    answer: "Require ice shield",
    answeredBy: "mobile:client-1",
  });
  expect(supervisorAnswerLabel(ownerAnswered)).toBeNull();
  expect(answeredMetaText(ownerAnswered, "just now")).toBe(
    "Answered just now from the Vorteo app. Queued for the thread",
  );
  expect(answeredRowSummary(ownerAnswered, "just now")).toBe(
    "Answered: Require ice shield · just now",
  );
});

test("nextQuestionDisclosureTransition collapses on 0-open arrival/switch and 1->0, preserves manual reopen on same thread, and expands on open questions", () => {
  const threadA = questionDisclosureThreadKey("srv-1", "agent-a");
  const threadB = questionDisclosureThreadKey("srv-1", "agent-b");
  const threadC = questionDisclosureThreadKey("srv-1", "agent-c");
  const otherHostA = questionDisclosureThreadKey("srv-2", "agent-a");

  // Initial arrival with open questions expands (and on desktop collapses Global).
  let step = nextQuestionDisclosureTransition(null, {
    threadKey: threadA,
    openCount: 2,
    ready: true,
  });
  expect(step.action).toBe("expand");
  expect(step.tracker).toEqual({ threadKey: threadA, openCount: 2 });

  // Answering 1 of 2 (2 -> 1) keeps the question box open.
  step = nextQuestionDisclosureTransition(step.tracker, {
    threadKey: threadA,
    openCount: 1,
    ready: true,
  });
  expect(step.action).toBeNull();
  expect(step.tracker).toEqual({ threadKey: threadA, openCount: 1 });

  // Answering the last open question (1 -> 0) auto-minimizes the question box.
  step = nextQuestionDisclosureTransition(step.tracker, {
    threadKey: threadA,
    openCount: 0,
    ready: true,
  });
  expect(step.action).toBe("collapse");
  expect(step.tracker).toEqual({ threadKey: threadA, openCount: 0 });

  // Manual reopen while openCount stays 0 (0 -> 0) on the same thread stays open.
  step = nextQuestionDisclosureTransition(step.tracker, {
    threadKey: threadA,
    openCount: 0,
    ready: true,
  });
  expect(step.action).toBeNull();

  // Switching from manually-reopened threadA (0 open) to threadC (0 open) collapses threadC
  // so manual reopen never leaks onto other answered-only threads.
  step = nextQuestionDisclosureTransition(step.tracker, {
    threadKey: threadC,
    openCount: 0,
    ready: true,
  });
  expect(step.action).toBe("collapse");
  expect(step.tracker).toEqual({ threadKey: threadC, openCount: 0 });

  // Brand-new open question arriving later on the same thread (0 -> 1) re-expands automatically.
  step = nextQuestionDisclosureTransition(step.tracker, {
    threadKey: threadC,
    openCount: 1,
    ready: true,
  });
  expect(step.action).toBe("expand");
  expect(step.tracker).toEqual({ threadKey: threadC, openCount: 1 });

  // Switching from threadC (openCount=1) to threadB (openCount=0) collapses threadB cleanly.
  step = nextQuestionDisclosureTransition(step.tracker, {
    threadKey: threadB,
    openCount: 0,
    ready: true,
  });
  expect(step.action).toBe("collapse");
  expect(step.tracker).toEqual({ threadKey: threadB, openCount: 0 });

  // Same agentId on a different server with 0 open questions also starts collapsed.
  const serverStep = nextQuestionDisclosureTransition(
    { threadKey: threadA, openCount: 2 },
    { threadKey: otherHostA, openCount: 0, ready: true },
  );
  expect(serverStep.action).toBe("collapse");
  expect(serverStep.tracker).toEqual({ threadKey: otherHostA, openCount: 0 });

  // Switching to an unhydrated/unsupported thread emits no action until ready, then applies
  // arrival state (collapse on 0 open, expand on > 0 open).
  step = nextQuestionDisclosureTransition(
    { threadKey: threadA, openCount: 2 },
    { threadKey: threadB, openCount: 0, ready: false },
  );
  expect(step).toEqual({ tracker: null, action: null });
  step = nextQuestionDisclosureTransition(step.tracker, {
    threadKey: threadB,
    openCount: 0,
    ready: true,
  });
  expect(step.action).toBe("collapse");
  expect(step.tracker).toEqual({ threadKey: threadB, openCount: 0 });
});

test("groupQuestions and compareOpenQuestionsFifo enforce strict FIFO order oldest-first", () => {
  const newerBlocking = question("q-new", {
    question: "Countertop edge profile",
    askedAt: "2026-12-15T10:30:00.000Z",
    blocks: ["task-1", "task-2"],
  });
  const oldest = question("q-old", {
    question: "Cabinet measurements",
    askedAt: "2026-12-15T10:00:00.000Z",
  });
  const middleSeq2 = question("q-mid-2", {
    question: "Tile grout colors",
    askedAt: "2026-12-15T10:15:00.000Z",
    askedSeq: 20,
  });
  const middleSeq1 = question("q-mid-1", {
    question: "Backsplash height",
    askedAt: "2026-12-15T10:15:00.000Z",
    askedSeq: 10,
  });

  const grouped = groupQuestions([newerBlocking, middleSeq2, oldest, middleSeq1]);
  expect(grouped.open.map((item) => item.id)).toEqual(["q-old", "q-mid-1", "q-mid-2", "q-new"]);
  expect(compareOpenQuestionsFifo(oldest, newerBlocking)).toBeLessThan(0);
  expect(compareOpenQuestionsFifo(middleSeq1, middleSeq2)).toBeLessThan(0);
});

test("parseAskedDate and formatQuestionAskedLabel produce consistent Asked timestamps", () => {
  const now = new Date("2026-12-15T10:10:00.000Z");
  expect(parseAskedDate("2026-12-15T10:05:00.000Z")?.toISOString()).toBe(
    "2026-12-15T10:05:00.000Z",
  );
  expect(parseAskedDate("")).toBeNull();
  expect(parseAskedDate("not-a-date")).toBeNull();
  expect(formatQuestionAskedLabel("2026-12-15T10:09:40.000Z", now)).toBe("Asked just now");
  expect(formatQuestionAskedLabel("2026-12-15T10:05:00.000Z", now)).toBe("Asked 5m ago");
  expect(formatQuestionAskedLabel("2026-12-15T08:10:00.000Z", now)).toBe("Asked 2h ago");
  expect(formatQuestionAskedLabel(undefined, now)).toBeNull();
});
