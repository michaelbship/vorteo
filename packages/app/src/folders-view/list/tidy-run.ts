import { planTidyUndo, type TidyPlan, type TidyUndo } from "@/folders-view/model/tidy";
import {
  treeThreadEntry,
  type ThreadRef,
  type TreePatch,
  type TreeState,
} from "@/folders-view/model/tree-wire";

export const TIDY_UNDO_MS = 30_000;

export interface TidyEffects {
  commit: (patch: TreePatch) => void;
  /** Rejects when the thread's daemon is not online or refuses the title. */
  setTitle: (thread: ThreadRef, title: string) => Promise<void>;
}

/** What the sidebar queue reports once the committed patches are sent. */
export interface TidyAnswer {
  /** Resolves once the Host has answered the committed patches. */
  answered: Promise<void>;
  /** Whether a folder is still stored after the answer, as it is when the Host kept it. */
  isStored: (folderId: string) => boolean;
  /** False once the owner has undone the tidy; no title is written after that. */
  stillWanted: () => boolean;
}

export interface TidyOutcome {
  folded: number;
  kept: number;
  titleFailures: ThreadRef[];
  /** The record Undo puts back: the folds the Host took. */
  undo: TidyUndo;
}

/** Commits each patch in turn, one commit each, so the sidebar queue keeps their order. */
export function commitTidyPatches(
  patches: readonly TreePatch[],
  commit: TidyEffects["commit"],
): void {
  for (const patch of patches) commit(patch);
}

async function writeTitles(
  titles: TidyPlan["titles"],
  setTitle: TidyEffects["setTitle"],
  stillWanted: () => boolean,
): Promise<ThreadRef[]> {
  const failures: ThreadRef[] = [];
  for (const { thread, title } of titles) {
    if (!stillWanted()) break;
    try {
      await setTitle(thread, title);
    } catch {
      failures.push(thread);
    }
  }
  return failures;
}

/**
 * After the Host has answered a tidy: a fold it refused leaves its folder stored. Those folders
 * are counted as kept and leave the undo record, because nothing of theirs changed.
 */
export function settleTidyUndo(
  undo: TidyUndo,
  stillStored: (folderId: string) => boolean,
): { kept: number; undo: TidyUndo } {
  const folders = undo.folders.filter(({ folder }) => !stillStored(folder.id));
  return { kept: undo.folders.length - folders.length, undo: { at: undo.at, folders } };
}

/** The titles of the threads whose folders the Host folded. A kept fold renames nothing. */
export function titlesForTakenFolds(
  titles: TidyPlan["titles"],
  taken: TidyUndo,
): TidyPlan["titles"] {
  const threads = new Set(
    taken.folders.map(({ thread }) => treeThreadEntry(thread.serverId, thread.threadId)),
  );
  return titles.filter(({ thread }) =>
    threads.has(treeThreadEntry(thread.serverId, thread.threadId)),
  );
}

/** Waits for the Host's answer to the committed patches, then names only the folds it took. */
export async function finishTidy(
  plan: TidyPlan,
  answer: TidyAnswer,
  setTitle: TidyEffects["setTitle"],
): Promise<TidyOutcome> {
  if (plan.patches.length > 0) await answer.answered;
  const settled = settleTidyUndo(plan.undo, answer.isStored);
  const titles = titlesForTakenFolds(plan.titles, settled.undo);
  const titleFailures = await writeTitles(titles, setTitle, answer.stillWanted);
  return {
    folded: settled.undo.folders.length,
    kept: settled.kept,
    titleFailures,
    undo: settled.undo,
  };
}

/** Folds first, then, once the Host has answered, writes the titles of the folds it took. */
export function applyTidy(
  plan: TidyPlan,
  effects: TidyEffects,
  answer: TidyAnswer,
): Promise<TidyOutcome> {
  commitTidyPatches(plan.patches, effects.commit);
  return finishTidy(plan, answer, effects.setTitle);
}

/** Puts the folders back and the titles the model says may return. */
export async function undoTidy(input: {
  state: TreeState;
  undo: TidyUndo;
  currentTitle: (thread: ThreadRef) => string | null;
  editId: string;
  effects: TidyEffects;
}): Promise<{ restored: number; titleFailures: ThreadRef[] }> {
  const { patches, titles } = planTidyUndo({
    state: input.state,
    undo: input.undo,
    currentTitle: input.currentTitle,
    editId: input.editId,
  });
  commitTidyPatches(patches, input.effects.commit);
  const titleFailures = await writeTitles(titles, input.effects.setTitle, () => true);
  return { restored: patches[0]?.restoreFolders?.length ?? 0, titleFailures };
}
