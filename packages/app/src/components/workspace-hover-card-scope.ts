import { createContext, useContext } from "react";

/**
 * True while rendered inside an active desktop `WorkspaceHoverCard`.
 *
 * Sidebar row icons check this so they don't pop up a second overlapping tooltip bubble
 * on top of the row's unified hover card (which already shows every row icon with its explanation).
 */
export const WorkspaceHoverCardContext = createContext(false);

export function useInsideWorkspaceHoverCard(): boolean {
  return useContext(WorkspaceHoverCardContext);
}
