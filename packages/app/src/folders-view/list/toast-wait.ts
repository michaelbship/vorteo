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

/**
 * Shows a folder sidebar Undo toast once no thread archive is waiting on its own Undo. The app
 * shows one toast at a time, and an archive's Undo window is short, so ours waits instead of
 * covering it. The returned function dismisses the toast, or cancels it if it is still waiting.
 */
export function showAfterPendingArchives(
  show: () => () => void,
  ports: ArchiveWaitPorts = liveArchiveWaitPorts,
): () => void {
  let dismiss: (() => void) | null = null;
  let cancelled = false;
  if (ports.pending() === 0) {
    dismiss = show();
  } else {
    void (async () => {
      while (ports.pending() > 0) await ports.wait(POLL_MS);
      if (!cancelled) dismiss = show();
    })();
  }
  return () => {
    cancelled = true;
    dismiss?.();
  };
}
