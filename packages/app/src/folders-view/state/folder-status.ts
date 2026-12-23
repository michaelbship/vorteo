import {
  aggregateSidebarStatusKeyStates,
  STATUS_KEY_ORDER,
  type SidebarStatusKeyState,
} from "@/utils/sidebar-agent-state";

function isStatusKeyState(state: string): state is SidebarStatusKeyState {
  const known: readonly string[] = STATUS_KEY_ORDER;
  return known.includes(state);
}

/**
 * A folder's mark: the sidebar's one rule for folding many states into one, as a folded project
 * reads its workspaces. New state strings can arrive before the sidebar knows them; they are
 * skipped, never allowed to hide a known urgent state.
 */
export function rollUpFolderStatus(states: Iterable<string>): SidebarStatusKeyState {
  return aggregateSidebarStatusKeyStates(Array.from(states).filter(isStatusKeyState));
}
