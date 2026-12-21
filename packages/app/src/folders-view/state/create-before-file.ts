import { useSidebarSyncStatus } from "@/sidebar-state/use-sidebar-sync";
import { isSyncedTransition } from "./sidebar-acknowledgement";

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

/** What the sidebar queue says about folders made here: all sent, or unable to send for now. */
export type QueueEvent = "synced" | "stalled";

export interface FolderCreations {
  /** Records a folder made on this device whose creation is still in the sidebar queue. */
  noteCreated: (folderId: string) => void;
  /**
   * Writes a thread's folder label now, or once the queue is sent when the folder was made here
   * and not sent yet. Null when the write is refused at once, as it is while the queue cannot
   * send. A wait the queue cannot finish rejects with `FolderFilingRefusedError`.
   */
  fileThread: (folderId: string | null, write: () => Promise<void> | null) => Promise<void> | null;
  /** True while a folder made on this device has not reached the Host, so filing in it waits. */
  holds: (folderId: string) => boolean;
}

interface Waiter {
  folderId: string;
  resume: () => void;
  refuse: (error: FolderFilingRefusedError) => void;
}

/**
 * `watch` calls its listener when the queue moves into "synced" or stops being able to send;
 * `canSend` says whether it can send now. A thread waiting on a folder made here never waits past
 * a stall: it is refused, and the dialog says so, instead of filing later from an old snapshot.
 */
export function createFolderCreations(
  watch: (listener: (event: QueueEvent) => void) => () => void,
  canSend: () => boolean,
): FolderCreations {
  const unsent = new Set<string>();
  let waiting: Waiter[] = [];
  let stopListening: (() => void) | null = null;

  function onQueue(event: QueueEvent): void {
    const ready = waiting;
    waiting = [];
    if (event === "synced") {
      unsent.clear();
      stopListening?.();
      stopListening = null;
      for (const waiter of ready) waiter.resume();
      return;
    }
    for (const waiter of ready) waiter.refuse(new FolderFilingRefusedError(waiter.folderId));
  }

  return {
    noteCreated(folderId) {
      unsent.add(folderId);
      stopListening ??= watch(onQueue);
    },
    fileThread(folderId, write) {
      if (folderId === null || !unsent.has(folderId)) return write();
      if (!canSend()) return null;
      const sent = new Promise<void>((resolve, reject) => {
        waiting.push({ folderId, resume: resolve, refuse: reject });
      });
      return sent.then(() => {
        const written = write();
        if (written === null) throw new FolderFilingRefusedError(folderId);
        return written;
      });
    },
    holds(folderId) {
      return unsent.has(folderId);
    },
  };
}

type SyncStatusState = ReturnType<typeof useSidebarSyncStatus.getState>;

function queueCanSend(state: SyncStatusState): boolean {
  return state.status === "syncing" || state.status === "synced";
}

function watchSidebarQueue(listener: (event: QueueEvent) => void): () => void {
  return useSidebarSyncStatus.subscribe((state, previous) => {
    if (isSyncedTransition(state, previous)) listener("synced");
    else if (
      state.serverId !== previous.serverId ||
      (queueCanSend(previous) && !queueCanSend(state))
    )
      listener("stalled");
  });
}

/** Whether the sidebar queue can send to its Host now: the one offline check for folder edits. */
export function sidebarQueueCanSend(): boolean {
  return queueCanSend(useSidebarSyncStatus.getState());
}

export const folderCreations = createFolderCreations(watchSidebarQueue, sidebarQueueCanSend);
