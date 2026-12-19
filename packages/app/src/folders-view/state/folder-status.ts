import { STATUS_KEY_ORDER, type SidebarStatusKeyState } from "@/utils/sidebar-agent-state";

// New state strings can arrive before the sidebar's status order includes them.
export function rollUpFolderStatus(states: Iterable<string>): SidebarStatusKeyState {
  const order: readonly string[] = STATUS_KEY_ORDER;
  let rank = order.length - 1;
  for (const state of states) {
    const stateRank = order.indexOf(state);
    if (stateRank !== -1) rank = Math.min(rank, stateRank);
  }
  return STATUS_KEY_ORDER[rank] ?? "done";
}
