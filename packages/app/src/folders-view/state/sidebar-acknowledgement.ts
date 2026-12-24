import { useSidebarSyncStatus } from "@/sidebar-state/use-sidebar-sync";

type SyncStatusState = ReturnType<typeof useSidebarSyncStatus.getState>;

export interface SidebarAcknowledgement {
  /**
   * Resolves `true` the next time the sidebar queue moves into "synced", and `false` when the
   * sidebar's Host changes first, so a waiter is never left behind on an old Host.
   */
  acknowledged: Promise<boolean>;
  stop: () => void;
}

/** The queue finished a round: it moved into "synced" from any other status. */
export function isSyncedTransition(state: SyncStatusState, previous: SyncStatusState): boolean {
  return state.status === "synced" && previous.status !== "synced";
}

let syncedRounds = 0;
useSidebarSyncStatus.subscribe((state, previous) => {
  if (isSyncedTransition(state, previous)) syncedRounds += 1;
});

/**
 * How many times the queue has moved into "synced". An edit is acknowledged only by a round that
 * ended after it was committed; a status that merely stays "synced" while another field changes
 * acknowledges nothing.
 */
export function sidebarSyncedRounds(): number {
  return syncedRounds;
}

/**
 * Start waiting before committing the edit: the queue reports "syncing" as soon as the edit is
 * recorded and "synced" once the Host has answered, and an answer may arrive quickly.
 */
export function waitForSidebarSynced(): SidebarAcknowledgement {
  const authority = useSidebarSyncStatus.getState().serverId;
  let stop = () => {};
  const acknowledged = new Promise<boolean>((resolve) => {
    const unsubscribe = useSidebarSyncStatus.subscribe((state, previous) => {
      const answered = isSyncedTransition(state, previous);
      const moved = state.serverId !== authority;
      if (!answered && !moved) return;
      unsubscribe();
      resolve(answered && !moved);
    });
    stop = () => {
      unsubscribe();
      resolve(false);
    };
  });
  return { acknowledged, stop: () => stop() };
}
