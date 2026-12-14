import { useCallback, useId, useRef } from "react";
import { create } from "zustand";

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
    (change: (current: DraftComposer) => DraftComposer) =>
      update(questionId, (current) => {
        const composer = change(current.composer ?? null);
        if (sameComposer(composer, current.composer ?? null)) return current;
        // Moving to another box keeps the words typed so far; closing a box clears them everywhere.
        return {
          ...current,
          composer,
          composerOpener: me,
          ...(composer === null
            ? { composerText: nextField(current.composerText, "", EVERY_CARD) }
            : {}),
        };
      }),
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
  };
}

function composerKey(composer: DraftComposer): string {
  if (composer === null) return "none";
  return composer.kind === "note" ? `note:${composer.optionId}` : composer.kind;
}
