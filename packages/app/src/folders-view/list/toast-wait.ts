import type { ReactNode } from "react";
import { pendingUndoArchiveTitles } from "@/components/sidebar/undoable-archive";

export interface ArchiveWaitPorts {
  /** How many of the sidebar's archives are still inside their Undo window. */
  pending: () => number;
  wait: (ms: number) => Promise<void>;
}

const POLL_MS = 250;

export const liveArchiveWaitPorts: ArchiveWaitPorts = {
  pending: () => pendingUndoArchiveTitles().length,
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

interface HeldToast {
  show: () => () => void;
  dismiss: (() => void) | null;
  cancelled: boolean;
}

export interface ArchiveToastQueue {
  /** Shows the toast now, or once no archive's Undo is pending. Returns dismiss-or-cancel. */
  show: (show: () => () => void) => () => void;
}

/**
 * Folder sidebar toasts that wait for a thread archive's Undo. The app shows one toast at a time
 * and an archive's Undo window is short, so ours wait instead of covering it. They wait in one
 * queue with one poller, and are shown in the order they were asked for, so a newer toast is never
 * covered by an older one. A cancelled toast leaves the queue, and an empty queue stops polling.
 */
export function createArchiveToastQueue(ports: ArchiveWaitPorts): ArchiveToastQueue {
  let held: HeldToast[] = [];
  let polling = false;

  function flush(): void {
    const ready = held;
    held = [];
    for (const toast of ready) {
      if (!toast.cancelled) toast.dismiss = toast.show();
    }
  }

  async function poll(): Promise<void> {
    polling = true;
    try {
      while (held.some((toast) => !toast.cancelled) && ports.pending() > 0) {
        await ports.wait(POLL_MS);
      }
      flush();
    } finally {
      polling = false;
    }
  }

  return {
    show(show) {
      const toast: HeldToast = { show, dismiss: null, cancelled: false };
      if (held.length === 0 && ports.pending() === 0) {
        toast.dismiss = show();
      } else {
        held.push(toast);
        if (!polling) void poll();
      }
      return () => {
        toast.cancelled = true;
        held = held.filter((entry) => entry !== toast);
        toast.dismiss?.();
      };
    },
  };
}

const queues = new WeakMap<ArchiveWaitPorts, ArchiveToastQueue>();

/**
 * Shows a folder sidebar toast once no thread archive is waiting on its own Undo, after any of
 * ours already waiting. The returned function dismisses the toast, or cancels it if it is still
 * waiting. Every call with the same ports shares one queue.
 */
export function showAfterPendingArchives(
  show: () => () => void,
  ports: ArchiveWaitPorts = liveArchiveWaitPorts,
): () => void {
  let queue = queues.get(ports);
  if (queue === undefined) {
    queue = createArchiveToastQueue(ports);
    queues.set(ports, queue);
  }
  return queue.show(show);
}

/** The two toast kinds the folder sidebar uses. */
export interface FolderToastSink {
  show: (content: ReactNode) => () => void;
  error: (message: string) => void;
}

/** A plain message and an error, each shown only once no archive's Undo is pending. */
export function archiveAwareToasts(
  toast: FolderToastSink,
  queue: Pick<ArchiveToastQueue, "show"> = liveArchiveToasts(),
): { show: (content: ReactNode) => () => void; error: (message: string) => () => void } {
  return {
    show: (content) => queue.show(() => toast.show(content)),
    error: (message) =>
      queue.show(() => {
        toast.error(message);
        return () => undefined;
      }),
  };
}

/** A toast that may still be waiting behind an archive's Undo. */
export interface HeldToastHandle {
  dismiss: () => void;
  /** True while the toast waits to be shown: it is still ours to fill in. */
  waiting: () => boolean;
}

export function showHeld(
  queue: Pick<ArchiveToastQueue, "show">,
  show: () => () => void,
): HeldToastHandle {
  let waiting = true;
  const cancel = queue.show(() => {
    waiting = false;
    return show();
  });
  return {
    dismiss() {
      waiting = false;
      cancel();
    },
    waiting: () => waiting,
  };
}

/** The live queue, shared with `showAfterPendingArchives`. */
export function liveArchiveToasts(): ArchiveToastQueue {
  return { show: (show) => showAfterPendingArchives(show) };
}
