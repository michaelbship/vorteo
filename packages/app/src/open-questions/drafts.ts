import {
  QUESTION_ANSWER_MAX_ATTACHMENTS,
  questionFingerprint,
  type AgentQuestion,
} from "@getpaseo/protocol/agent-questions";
import { useCallback, useId, useRef } from "react";
import { create } from "zustand";
import { retainAttachmentForGarbageCollection } from "@/attachments/gc-retention";
import { deleteAttachments } from "@/attachments/service";
import type { AttachmentMetadata } from "@/attachments/types";

const EMPTY_ATTACHMENTS: AttachmentMetadata[] = [];
const draftRetainers = new Map<string, () => void>();

function retainDraftAttachment(questionId: string, attachmentId: string): void {
  const key = `${questionId}:${attachmentId}`;
  if (draftRetainers.has(key)) return;
  draftRetainers.set(key, retainAttachmentForGarbageCollection(attachmentId));
}

function releaseDraftAttachment(questionId: string, attachmentId: string): void {
  const key = `${questionId}:${attachmentId}`;
  const release = draftRetainers.get(key);
  if (!release) return;
  draftRetainers.delete(key);
  release();
}

function disposeDraftAttachments(
  questionId: string,
  attachments: readonly AttachmentMetadata[] | undefined,
): void {
  if (!attachments?.length) return;
  for (const attachment of attachments) {
    releaseDraftAttachment(questionId, attachment.id);
  }
  void deleteAttachments(attachments);
}

/**
 * Unsent answers, shared by every card that shows the same question. The left sidebar and the
 * thread's own card show one question twice; typing, notes, Other answers and selections in
 * either appear in the other. Drafts live in memory and are keyed by question ID, which is a
 * UUID, so questions from different threads and hosts never collide.
 */

/**
 * The one open answer box: a note on one option, the Other answer, or the note on a tick-box
 * selection. Each box sits with what it belongs to, so the owner never has to guess.
 */
export type DraftComposer =
  | { kind: "note"; optionId: string }
  | { kind: "other" }
  | { kind: "selection" }
  | null;

export function sameComposer(left: DraftComposer, right: DraftComposer): boolean {
  if (left === null || right === null) return left === right;
  if (left.kind === "note" && right.kind === "note") return left.optionId === right.optionId;
  return left.kind === right.kind;
}

interface TextField {
  value: string;
  /** Which card wrote it last; `*` means everyone must take it, as after Reset. */
  writer: string;
  version: number;
}

export interface QuestionDraft {
  /** Free-text answer, tied to the recommendation it started from. */
  text?: TextField & { basis: string };
  selected?: string[];
  composer?: DraftComposer;
  composerText?: TextField;
  /** The card that opened the box; only it takes the cursor. */
  composerOpener?: string;
  /** Unsent local photos attached to this question's reply. */
  attachments?: AttachmentMetadata[];
}

interface DraftStore {
  drafts: Record<string, QuestionDraft>;
  update: (questionId: string, change: (draft: QuestionDraft) => QuestionDraft) => void;
}

export const useQuestionDraftStore = create<DraftStore>((set) => ({
  drafts: {},
  update: (questionId, change) =>
    set((state) => ({
      drafts: { ...state.drafts, [questionId]: change(state.drafts[questionId] ?? {}) },
    })),
}));

export const EVERY_CARD = "*";

/**
 * A draft belongs to one version of one question on one thread of one host. Agents may reuse a
 * question id on another thread, so the asking thread and time are part of the key; a question
 * rewritten while the owner composes starts a fresh draft, so nothing chosen for the earlier
 * wording is sent as the answer to the new one.
 */
export function questionDraftKey(serverId: string | undefined, question: AgentQuestion): string {
  return [
    serverId ?? "",
    question.askedBy,
    question.askedAt,
    question.id,
    questionFingerprint(question),
  ].join("|");
}

/** Releases and deletes any unsent draft images for a question after a successful answer. */
export function clearQuestionDraftAttachments(questionId: string): void {
  const current = useQuestionDraftStore.getState().drafts[questionId]?.attachments;
  if (!current?.length) return;
  useQuestionDraftStore
    .getState()
    .update(questionId, (draft) => ({ ...draft, attachments: undefined }));
  disposeDraftAttachments(questionId, current);
}

function nextField(previous: TextField | undefined, value: string, writer: string): TextField {
  return { value, writer, version: (previous?.version ?? 0) + 1 };
}

/**
 * A field's reset key changes only when another card, or a Reset, wrote the text. The card the
 * owner is typing in never resets itself, so the caret never jumps.
 */
function useForeignVersion(field: TextField | undefined, me: string): number {
  const foreign = useRef(field?.version ?? 0);
  if (field && field.writer !== me) foreign.current = field.version;
  return foreign.current;
}

export function useQuestionDraft(questionId: string, recommended: string) {
  const me = useId();
  const draft = useQuestionDraftStore((state) => state.drafts[questionId]) ?? {};
  const update = useQuestionDraftStore((state) => state.update);
  // A revised recommendation replaces the draft, so the owner never accepts a stale default.
  const text = draft.text?.basis === recommended ? draft.text : undefined;
  const textVersion = useForeignVersion(text, me);
  const composerVersion = useForeignVersion(draft.composerText, me);

  const setText = useCallback(
    (value: string, writer: string = me) =>
      update(questionId, (current) => {
        const previous = current.text?.basis === recommended ? current.text : undefined;
        if (writer === me && previous?.value === value) return current;
        return { ...current, text: { ...nextField(previous, value, writer), basis: recommended } };
      }),
    [me, questionId, recommended, update],
  );
  const setSelected = useCallback(
    (change: (current: string[] | undefined) => string[]) =>
      update(questionId, (current) => ({ ...current, selected: change(current.selected) })),
    [questionId, update],
  );
  const setComposer = useCallback(
    (change: (current: DraftComposer) => DraftComposer) => {
      let clearedAttachments: AttachmentMetadata[] | undefined;
      update(questionId, (current) => {
        const composer = change(current.composer ?? null);
        if (sameComposer(composer, current.composer ?? null)) return current;
        // Moving to another box keeps the words and photos added so far; closing clears them everywhere.
        if (composer === null && current.attachments?.length) {
          clearedAttachments = current.attachments;
        }
        return {
          ...current,
          composer,
          composerOpener: me,
          ...(composer === null
            ? {
                composerText: nextField(current.composerText, "", EVERY_CARD),
                attachments: undefined,
              }
            : {}),
        };
      });
      if (clearedAttachments?.length) {
        disposeDraftAttachments(questionId, clearedAttachments);
      }
    },
    [me, questionId, update],
  );
  const setComposerText = useCallback(
    (value: string) =>
      update(questionId, (current) =>
        current.composerText?.value === value
          ? current
          : { ...current, composerText: nextField(current.composerText, value, me) },
      ),
    [me, questionId, update],
  );
  const addAttachments = useCallback(
    (incoming: readonly AttachmentMetadata[]) => {
      if (incoming.length === 0) return;
      let overflow: AttachmentMetadata[] = [];
      update(questionId, (current) => {
        const existing = current.attachments ?? [];
        const existingIds = new Set(existing.map((item) => item.id));
        const unique = incoming.filter((item) => !existingIds.has(item.id));
        const room = Math.max(0, QUESTION_ANSWER_MAX_ATTACHMENTS - existing.length);
        const accepted = unique.slice(0, room);
        overflow = unique.slice(room);
        for (const item of accepted) {
          retainDraftAttachment(questionId, item.id);
        }
        if (accepted.length === 0) return current;
        return { ...current, attachments: [...existing, ...accepted] };
      });
      if (overflow.length > 0) {
        void deleteAttachments(overflow);
      }
    },
    [questionId, update],
  );
  const removeAttachment = useCallback(
    (attachmentId: string) => {
      let removed: AttachmentMetadata | undefined;
      update(questionId, (current) => {
        const existing = current.attachments ?? [];
        removed = existing.find((item) => item.id === attachmentId);
        if (!removed) return current;
        const remaining = existing.filter((item) => item.id !== attachmentId);
        return { ...current, attachments: remaining.length > 0 ? remaining : undefined };
      });
      if (removed) {
        disposeDraftAttachments(questionId, [removed]);
      }
    },
    [questionId, update],
  );
  const clearAttachments = useCallback(() => {
    clearQuestionDraftAttachments(questionId);
  }, [questionId]);

  const composer = draft.composer ?? null;
  return {
    text: text?.value ?? recommended,
    textResetKey: `${recommended}:${textVersion}`,
    setText,
    selected: draft.selected,
    setSelected,
    composer,
    setComposer,
    composerText: draft.composerText?.value ?? "",
    composerOpenedHere: draft.composerOpener === me,
    composerResetKey: `${composerKey(composer)}:${composerVersion}`,
    setComposerText,
    attachments: draft.attachments ?? EMPTY_ATTACHMENTS,
    addAttachments,
    removeAttachment,
    clearAttachments,
  };
}

function composerKey(composer: DraftComposer): string {
  if (composer === null) return "none";
  return composer.kind === "note" ? `note:${composer.optionId}` : composer.kind;
}
