import type { JsonValue } from "@getpaseo/protocol/agent-types";
import type { WorkspaceTab } from "@/workspace-tabs/model";

/**
 * Going to a thread (a sidebar row, a notification, a "go to thread" link) shows it in the
 * workspace's one navigation tab, replacing the thread that navigation showed before. Threads
 * opened beside the current one (the Threads card, the tab strip, a split) are ordinary tabs and
 * stay.
 *
 * The mark rides in the tab's `state`, which thread tabs do not otherwise use: the saved layout
 * schema is strict, so a new field would make an older interface discard the whole layout, while
 * `state` already round-trips through every build.
 */
export type WorkspaceTabSlot = "navigation";

export const NAVIGATION_TAB_STATE: JsonValue = { slot: "navigation" };

export function isNavigationTab(tab: WorkspaceTab): boolean {
  const state = tab.state;
  return (
    tab.target.kind === "agent" &&
    typeof state === "object" &&
    state !== null &&
    !Array.isArray(state) &&
    state.slot === "navigation"
  );
}
