import type { AgentQuestion } from "@getpaseo/protocol/agent-questions";
import { afterEach, expect, test } from "vitest";
import { collectRetainedAttachmentIds } from "@/attachments/gc-retention";
import { __setAttachmentStoreForTests } from "@/attachments/store";
import type { AttachmentMetadata } from "@/attachments/types";
import { useSessionStore, type Agent } from "@/stores/session-store";
import {
  addQuestionDraftAttachments,
  clearQuestionDraftAttachments,
  questionDraftKey,
  useQuestionDraftStore,
} from "./drafts";

const DRAFT_TEST_HOST = "draft-test-host";

function question(overrides: Partial<AgentQuestion>): AgentQuestion {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    question: "Which layout?",
    why: "Both work.",
    recommendedDefault: "Left",
    askedAt: "2026-12-19T10:00:00.000Z",
    askedBy: "thread-a",
    status: "open",
    ...overrides,
  };
}

afterEach(() => {
  for (const draftKey of Object.keys(useQuestionDraftStore.getState().drafts)) {
    clearQuestionDraftAttachments(draftKey);
  }
  useQuestionDraftStore.setState({ drafts: {} });
  useSessionStore.getState().clearSession(DRAFT_TEST_HOST);
  __setAttachmentStoreForTests(null);
});

test("a question id reused on another thread or host never shares a draft", () => {
  const onA = question({});
  const onB = question({ askedBy: "thread-b", askedAt: "2026-12-19T10:05:00.000Z" });
  const keyA = questionDraftKey("host-1", onA);
  expect(questionDraftKey("host-1", onB)).not.toBe(keyA);
  expect(questionDraftKey("host-2", onA)).not.toBe(keyA);
  expect(questionDraftKey("host-1", { ...onA })).toBe(keyA);

  // Clearing B's photos leaves A's draft alone.
  useQuestionDraftStore.getState().update(keyA, (draft) => ({ ...draft, selected: ["kept"] }));
  clearQuestionDraftAttachments(questionDraftKey("host-1", onB));
  expect(useQuestionDraftStore.getState().drafts[keyA]?.selected).toEqual(["kept"]);
});

test("a rewritten question starts a fresh draft, so a selection never carries over to new wording", () => {
  const shown = question({ question: "Keep the drafts?" });
  const rewritten = { ...shown, question: "Remove the drafts?" };
  expect(questionDraftKey("host-1", rewritten)).not.toBe(questionDraftKey("host-1", shown));
});

function threadWithQuestions(questions: AgentQuestion[]): Map<string, Agent> {
  const date = new Date(0);
  const agent: Agent = {
    serverId: DRAFT_TEST_HOST,
    id: "thread-a",
    provider: "codex",
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: date,
    updatedAt: date,
    lastUserMessageAt: null,
    lastActivityAt: date,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: false,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: null,
    cwd: "/repo",
    model: null,
    parentAgentId: null,
    labels: {},
    questions,
  };
  return new Map([[agent.id, agent]]);
}

function photo(id: string): AttachmentMetadata {
  return {
    id,
    mimeType: "image/png",
    storageType: "web-indexeddb",
    storageKey: id,
    createdAt: 0,
  };
}

test("a rewritten or withdrawn question drops its draft and releases its photos", async () => {
  const deleted: string[] = [];
  const bothPhotosDeleted = Promise.withResolvers<void>();
  __setAttachmentStoreForTests({
    storageType: "web-indexeddb",
    async save() {
      throw new Error("Unexpected attachment save");
    },
    async encodeBase64() {
      throw new Error("Unexpected attachment encoding");
    },
    async resolvePreviewUrl() {
      throw new Error("Unexpected attachment preview");
    },
    async delete({ attachment }) {
      deleted.push(attachment.id);
      if (deleted.length === 2) bothPhotosDeleted.resolve();
    },
    async garbageCollect() {
      throw new Error("Unexpected attachment collection");
    },
  });
  const store = useSessionStore.getState();
  store.initializeSession(DRAFT_TEST_HOST, null);
  const shown = question({});
  const other = question({ id: "22222222-2222-4222-8222-222222222222" });
  store.setAgents(DRAFT_TEST_HOST, threadWithQuestions([shown, other]));
  addQuestionDraftAttachments(questionDraftKey(DRAFT_TEST_HOST, shown), [photo("photo-1")]);
  addQuestionDraftAttachments(questionDraftKey(DRAFT_TEST_HOST, other), [photo("photo-2")]);

  // The agent rewrites the first question and withdraws the second.
  const rewritten = { ...shown, question: "Which colour?" };
  store.setAgents(DRAFT_TEST_HOST, threadWithQuestions([rewritten, other]));
  expect(collectRetainedAttachmentIds().has("photo-1")).toBe(false);
  expect(collectRetainedAttachmentIds().has("photo-2")).toBe(true);
  store.setAgents(
    DRAFT_TEST_HOST,
    threadWithQuestions([rewritten, { ...other, status: "withdrawn" }]),
  );
  expect(collectRetainedAttachmentIds().has("photo-2")).toBe(false);
  await bothPhotosDeleted.promise;
  expect(deleted).toEqual(["photo-1", "photo-2"]);
  expect(useQuestionDraftStore.getState().drafts).toEqual({});
});
