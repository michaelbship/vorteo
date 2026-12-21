import type { TidyCandidate, TidyChoices, TidyPlan } from "@/folders-view/model/tidy";
import type { TidyBlock } from "@/folders-view/list/controls-model";
import {
  TIDY_BLOCKED_FILTERS,
  TIDY_BLOCKED_HOST,
  TIDY_BLOCKED_OFFLINE,
  TIDY_BLOCKED_RUNNING,
  TIDY_BLOCKED_SET_UP,
  TIDY_INCOMPLETE,
} from "./words";

export interface TidyDialogState {
  listed: TidyCandidate[];
  naming: "folder" | "thread";
  names: Record<string, string>;
  keep: Set<string>;
}

export function initialTidyState(candidates: TidyCandidate[]): TidyDialogState {
  return { listed: candidates, naming: "folder", names: {}, keep: new Set() };
}

/** The owner's choices; the caller adds whether the list is whole and the removal's `editId`. */
export function tidyChoices(
  state: TidyDialogState,
  at: string,
): Omit<TidyChoices, "complete" | "editId"> {
  const { listed, naming, names, keep } = state;
  return { listed, naming, names, keep, at };
}

export function shownName(candidate: TidyCandidate, state: TidyDialogState): string | null {
  if (Object.hasOwn(state.names, candidate.folderId)) {
    const name = state.names[candidate.folderId];
    if (name !== undefined) return name;
  }
  if (state.naming === "folder") return candidate.folderName;
  return candidate.threadTitle;
}

/**
 * The dialog after a tidy that skipped rows. The rows it folded leave the list, so they can never
 * be sent again. Every other row is shown as it is now, so the owner reviews what changed; a row
 * that is no longer a folder holding one thread leaves the list too.
 */
export function afterTidy(
  state: TidyDialogState,
  plan: Pick<TidyPlan, "skipped">,
  current: readonly TidyCandidate[],
): TidyDialogState {
  const skipped = new Set(plan.skipped.map(({ folderId }) => folderId));
  const now = new Map(current.map((candidate) => [candidate.folderId, candidate]));
  const listed: TidyCandidate[] = [];
  for (const { folderId } of state.listed) {
    const folded = !state.keep.has(folderId) && !skipped.has(folderId);
    const candidate = now.get(folderId);
    if (!folded && candidate) listed.push(candidate);
  }
  const ids = new Set(listed.map(({ folderId }) => folderId));
  const names = Object.fromEntries(Object.entries(state.names).filter(([id]) => ids.has(id)));
  const keep = new Set([...state.keep].filter((id) => ids.has(id)));
  return { ...state, listed, names, keep };
}

/** A ticked row whose typed name is blank while the folder's name is the choice. */
function hasBlankFolderName(candidate: TidyCandidate, state: TidyDialogState): boolean {
  if (state.naming !== "folder" || state.keep.has(candidate.folderId)) return false;
  const typed = state.names[candidate.folderId];
  return typed !== undefined && typed.trim() === "";
}

/**
 * Whether "Tidy now" may run: the list is whole, at least one row is ticked, and no ticked row
 * has a blank name under "Its folder", which would otherwise fall back to the folder's name
 * without saying so.
 */
export function canApplyTidy(state: TidyDialogState, complete: boolean): boolean {
  const ticked = state.listed.filter(({ folderId }) => !state.keep.has(folderId));
  return complete && ticked.length > 0 && !ticked.some((row) => hasBlankFolderName(row, state));
}

/** Rows whose blank name must be filled in or unticked before the tidy can run. */
export function blankNameRows(state: TidyDialogState): string[] {
  return state.listed
    .filter((candidate) => hasBlankFolderName(candidate, state))
    .map(({ folderId }) => folderId);
}

/** What an emptied name field shows: the name the row keeps when nothing is typed. */
export function namePlaceholder(
  candidate: TidyCandidate,
  naming: TidyDialogState["naming"],
): string | null {
  return naming === "folder" ? candidate.folderName : candidate.threadTitle;
}

/**
 * What the dialog does once its tidy is started or refused: close, show the skipped rows for
 * review, or stay as it was because another tidy was still settling and nothing was sent.
 */
export function afterTidyAnswer(
  result: "started" | "busy",
  plan: Pick<TidyPlan, "skipped">,
): "close" | "review" | "stay" {
  if (result === "busy") return "stay";
  return plan.skipped.length > 0 ? "review" : "close";
}

/** Why Tidy cannot decide now, in the owner's words. */
export function tidyBlockedReason(
  block: TidyBlock | null,
  hostLabel: (serverId: string) => string,
): string {
  switch (block?.kind) {
    case "filters":
      return TIDY_BLOCKED_FILTERS;
    case "set-up":
    case "nothing-set-up":
      return TIDY_BLOCKED_SET_UP;
    case "running":
      return TIDY_BLOCKED_RUNNING;
    case "host-offline":
      return TIDY_BLOCKED_HOST;
    case "daemons-offline":
      return TIDY_BLOCKED_OFFLINE.replace("{names}", () =>
        block.serverIds.map(hostLabel).join(", "),
      );
    default:
      return TIDY_INCOMPLETE;
  }
}
