import { useSidebarSyncStatus } from "@/sidebar-state/use-sidebar-sync";

export interface SidebarAcknowledgement {
  /** Resolves the next time the sidebar queue reports everything sent and answered. */
  acknowledged: Promise<void>;
  stop: () => void;
}

/**
 * Start waiting before committing the edit: the queue reports "syncing" as soon as the edit is
 * recorded and "synced" once the Host has answered, and an answer may arrive quickly.
 */
export function waitForSidebarSynced(): SidebarAcknowledgement {
  let stop = () => {};
  const acknowledged = new Promise<void>((resolve) => {
    const unsubscribe = useSidebarSyncStatus.subscribe((state) => {
      if (state.status !== "synced") return;
      unsubscribe();
      resolve();
    });
    stop = unsubscribe;
  });
  return { acknowledged, stop: () => stop() };
}
