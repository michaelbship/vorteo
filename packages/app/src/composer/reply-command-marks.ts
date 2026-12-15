import AsyncStorage from "@/storage/app-storage";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { z } from "zod";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";
import { useDraftStore } from "@/stores/draft-store";
import type { DraftRecord } from "@/stores/draft-store/state";

const PersistedReplyCommandMarksSchema = z.object({ marks: z.record(z.string(), z.string()) });

interface ReplyCommandMarksState {
  /** For each draft, by its draft store key, the text that is still the agent's reply command. */
  marks: Record<string, string>;
  /** Marks the draft's text as the reply's command, or withdraws the mark (null or blank). */
  setMark: (draftKey: string, text: string | null) => void;
}

/**
 * Edit first's marks. For each draft, under the same key as the draft store uses (server and
 * thread), the text that Edit first put in the box from the agent's reply, followed through the
 * owner's edits. Saved on its own beside the drafts, never inside them, so an app that does not
 * know it never reads it. A mark counts only while it equals the text the box sends, and it
 * ends with its draft: when the draft is emptied, sent, abandoned or removed, whether or not a
 * message box is open, so no command text outlives the draft it came from.
 */
export const useReplyCommandMarks = create<ReplyCommandMarksState>()(
  persist(
    (set) => ({
      marks: {},
      setMark: (thread, text) =>
        set((state) => {
          if (text === null || text.trim() === "") {
            if (!(thread in state.marks)) return state;
            const { [thread]: _dropped, ...rest } = state.marks;
            return { marks: rest };
          }
          return state.marks[thread] === text
            ? state
            : { marks: { ...state.marks, [thread]: text } };
        }),
    }),
    {
      name: "reply-command-marks",
      version: 1,
      storage: createValidatedPersistStorage(AsyncStorage, PersistedReplyCommandMarksSchema),
      partialize: (state) => ({ marks: state.marks }),
    },
  ),
);

/** A draft that holds text the owner can still send. */
function isLiveDraft(record: DraftRecord | undefined): boolean {
  return record?.lifecycle === "active" && record.input.text.trim() !== "";
}

function dropMarks(keys: readonly string[]): void {
  for (const key of keys) useReplyCommandMarks.getState().setMark(key, null);
}

// A mark ends when its own draft does: emptied, sent, abandoned or removed, also while no
// message box is open. Only the marked draft's change counts, so Edit first's mark survives
// until the box's text reaches the draft store.
useDraftStore.subscribe((state, previous) => {
  const ended = Object.keys(useReplyCommandMarks.getState().marks).filter(
    (key) => state.drafts[key] !== previous.drafts[key] && !isLiveDraft(state.drafts[key]),
  );
  dropMarks(ended);
});

/**
 * Drops every mark that does not stand for its draft's saved text: the draft is gone, ended, or
 * holds another text (such as one an older app put there). Run once both stores are read back
 * after a reload, when no edit is waiting to be published.
 */
export function reconcileReplyCommandMarks(): void {
  const { drafts } = useDraftStore.getState();
  const { marks } = useReplyCommandMarks.getState();
  dropMarks(
    Object.keys(marks).filter(
      (key) => !isLiveDraft(drafts[key]) || drafts[key]?.input.text !== marks[key],
    ),
  );
}

function reconcileOnceRead(): void {
  if (useDraftStore.persist.hasHydrated() && useReplyCommandMarks.persist.hasHydrated()) {
    reconcileReplyCommandMarks();
  }
}
useDraftStore.persist.onFinishHydration(reconcileOnceRead);
useReplyCommandMarks.persist.onFinishHydration(reconcileOnceRead);
reconcileOnceRead();
