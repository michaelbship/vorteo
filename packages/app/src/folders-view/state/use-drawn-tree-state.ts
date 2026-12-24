import { useMemo } from "react";
import { withFoldersHeldOpen } from "@/folders-view/model/reveal";
import type { TreeState } from "@/folders-view/model/tree-wire";
import { useThreadReveal } from "./reveal-on-open";
import { useSpaceFolds, withSpaceFolds } from "./space-folds";

/**
 * The saved tree as this device draws it: over the saved folds lie those that entering a Space
 * made, and over both the folders held open around the open Space and the open thread.
 */
export function useDrawnTreeState(saved: TreeState): TreeState {
  const folds = useSpaceFolds((state) => state.folds);
  const aroundSpace = useSpaceFolds((state) => state.heldOpen);
  const aroundThread = useThreadReveal((state) => state.heldOpen);
  return useMemo(
    () => withFoldersHeldOpen(withSpaceFolds(saved, folds), [...aroundSpace, ...aroundThread]),
    [aroundSpace, aroundThread, folds, saved],
  );
}
