import type { TidyCandidate, TidyChoices } from "@/folders-view/model/tidy";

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
