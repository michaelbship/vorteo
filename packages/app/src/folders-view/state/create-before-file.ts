import { useSidebarSyncStatus } from "@/sidebar-state/use-sidebar-sync";

/**
 * A folder made on this device reaches the sidebar's Host through the sidebar queue, while a
 * thread is filed by a label written on the thread's own daemon. If the label went first, a
 * folder made and removed before the queue was sent would never reach the Host, which then
 * keeps no forward for it, and the thread would lose its place. So a thread filed in a folder
 * made here waits until the queue reports everything sent.
 */
export class FolderFilingRefusedError extends Error {
  readonly folderId: string;

  constructor(folderId: string) {
    super(`The thread could not be filed in folder ${folderId}.`);
    this.name = "FolderFilingRefusedError";
    this.folderId = folderId;
  }
}

export interface FolderCreations {
  /** Records a folder made on this device whose creation is still in the sidebar queue. */
  noteCreated: (folderId: string) => void;
  /**
   * Writes a thread's folder label now, or once the queue is sent when the folder was made here
   * and not sent yet. Null when the write is refused at once.
   */
  fileThread: (folderId: string | null, write: () => Promise<void> | null) => Promise<void> | null;
}

/** `onSynced` calls its listener each time the sidebar queue reports everything sent. */
export function createFolderCreations(
  onSynced: (listener: () => void) => () => void,
): FolderCreations {
  const unsent = new Set<string>();
  let waiting: (() => void)[] = [];
  let stopListening: (() => void) | null = null;

  function settle(): void {
    unsent.clear();
    const ready = waiting;
    waiting = [];
    stopListening?.();
    stopListening = null;
    for (const resume of ready) resume();
  }

  return {
    noteCreated(folderId) {
      unsent.add(folderId);
      stopListening ??= onSynced(settle);
    },
    fileThread(folderId, write) {
      if (folderId === null || !unsent.has(folderId)) return write();
      const sent = new Promise<void>((resolve) => {
        waiting.push(resolve);
      });
      return sent.then(() => {
        const written = write();
        if (written === null) throw new FolderFilingRefusedError(folderId);
        return written;
      });
    },
  };
}

function onSidebarSynced(listener: () => void): () => void {
  return useSidebarSyncStatus.subscribe((state) => {
    if (state.status === "synced") listener();
  });
}

export const folderCreations = createFolderCreations(onSidebarSynced);
