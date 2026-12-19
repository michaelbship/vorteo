import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { Text, View, type GestureResponderEvent } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { PressHighlight } from "@/components/ui/press-highlight";
import { isWeb } from "@/constants/platform";
import { hoverStyle } from "@/styles/hover";
import { useVortonTouch } from "@/vorton-touch";
import { parseArchiveWorkerRefusal } from "@getpaseo/protocol/archive-worker-refusal";

/** What sending a sidebar archive needs: the thread's state, the owner's answer and the host. */
export interface SidebarArchiveCommitDeps {
  /** The thread itself is running now. */
  isRunning: () => boolean;
  /** Asks the owner whether to interrupt the work; resolves true for yes. */
  confirmInterrupt: () => Promise<boolean>;
  /** Sends the archive; rejects with the host's refusal or any other failure. */
  archive: (refuseIfBusy: boolean) => Promise<void>;
  /** Brings the thread's line back. */
  restore: () => void;
  showError: (error: unknown) => void;
}

/** The host refused an archive because the thread, or a worker it would take, is busy. */
export function isBusyArchiveRefusal(error: unknown): boolean {
  const code =
    error instanceof Error && "code" in error && typeof error.code === "string"
      ? error.code
      : undefined;
  const refusal = parseArchiveWorkerRefusal(code);
  return refusal === "working" || refusal === "subagents";
}

/**
 * Sends a sidebar archive when its Undo window ends. Work the owner has not confirmed is never
 * interrupted silently, and never blocks the archive either: a thread that started running asks
 * first, and when the host refuses because the thread or a worker below is busy, the owner is
 * asked and, on yes, the archive is sent again without the refusal.
 */
export async function commitSidebarArchive(
  deps: SidebarArchiveCommitDeps,
  interruptConfirmed: boolean,
): Promise<"archived" | "kept" | "failed"> {
  let confirmed = interruptConfirmed;
  if (!confirmed && deps.isRunning()) {
    if (!(await deps.confirmInterrupt())) {
      deps.restore();
      return "kept";
    }
    confirmed = true;
  }
  try {
    await deps.archive(!confirmed);
    return "archived";
  } catch (error) {
    if (confirmed || !isBusyArchiveRefusal(error)) {
      deps.restore();
      deps.showError(error);
      return "failed";
    }
  }
  if (!(await deps.confirmInterrupt())) {
    deps.restore();
    return "kept";
  }
  try {
    await deps.archive(false);
    return "archived";
  } catch (error) {
    deps.restore();
    deps.showError(error);
    return "failed";
  }
}

export const UNDO_ARCHIVE_DELAY_MS = 5000;
export const UNDO_ARCHIVE_TOAST_DURATION_MS = UNDO_ARCHIVE_DELAY_MS + 300;

interface PendingUndoArchiveEntry {
  readonly key: string;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly onUndo: () => void;
  readonly dismissToast?: () => void;
  readonly title?: string | null;
  readonly undo: () => boolean;
}

const pendingUndoArchives = new Map<string, PendingUndoArchiveEntry>();

export interface ScheduleUndoableArchiveInput {
  key: string;
  /** Named in the shared Undo toast while the archive is pending. */
  title?: string | null;
  delayMs?: number;
  shouldCommit?: () => boolean;
  onCommit: () => void;
  onUndo: () => void;
  dismissToast?: () => void;
}

export interface UndoableArchiveHandle {
  /** Cancels the scheduled archive and invokes `onUndo`. Returns true if cancelled before commit. */
  undo: () => boolean;
  /** Cancels the scheduled archive without running `onUndo`. */
  cancel: () => boolean;
  /** Runs the scheduled archive immediately if still pending. */
  flush: () => boolean;
}

/**
 * Schedules a delayed archive, so archiving a thread from the sidebar gives a real 5-second
 * Undo window without an unarchive call to the daemon: nothing is sent until the window ends.
 */
export function scheduleUndoableArchive(
  input: ScheduleUndoableArchiveInput,
): UndoableArchiveHandle {
  const existing = pendingUndoArchives.get(input.key);
  if (existing) {
    clearTimeout(existing.timer);
    existing.dismissToast?.();
    pendingUndoArchives.delete(input.key);
  }

  let settled = false;
  const delayMs = input.delayMs ?? UNDO_ARCHIVE_DELAY_MS;

  const commit = () => {
    if (settled || pendingUndoArchives.get(input.key) !== entry) return false;
    settled = true;
    clearTimeout(entry.timer);
    pendingUndoArchives.delete(input.key);
    input.dismissToast?.();
    if (input.shouldCommit && !input.shouldCommit()) {
      return false;
    }
    input.onCommit();
    return true;
  };

  const timer = setTimeout(() => {
    commit();
  }, delayMs);

  const undo = () => {
    if (settled || pendingUndoArchives.get(input.key) !== entry) return false;
    settled = true;
    clearTimeout(timer);
    pendingUndoArchives.delete(input.key);
    input.dismissToast?.();
    input.onUndo();
    return true;
  };
  const entry: PendingUndoArchiveEntry = {
    key: input.key,
    timer,
    onUndo: input.onUndo,
    dismissToast: input.dismissToast,
    title: input.title,
    undo,
  };
  pendingUndoArchives.set(input.key, entry);

  return {
    undo,
    cancel: () => {
      if (settled || pendingUndoArchives.get(input.key) !== entry) return false;
      settled = true;
      clearTimeout(timer);
      pendingUndoArchives.delete(input.key);
      input.dismissToast?.();
      return true;
    },
    flush: () => commit(),
  };
}

/**
 * Every archive still inside its Undo window. One toast shows at a time, so the newest toast
 * offers Undo for all of them, and none loses its Undo to a later archive.
 */
export function pendingUndoArchiveTitles(): (string | null)[] {
  return Array.from(pendingUndoArchives.values(), (entry) => entry.title ?? null);
}

/** Undoes every archive still inside its Undo window. */
export function undoAllPendingArchives(): number {
  let undone = 0;
  for (const entry of Array.from(pendingUndoArchives.values())) if (entry.undo()) undone += 1;
  return undone;
}

export function isUndoableArchivePending(key: string): boolean {
  return pendingUndoArchives.has(key);
}

export function cancelUndoableArchive(key: string): boolean {
  const entry = pendingUndoArchives.get(key);
  if (!entry) return false;
  clearTimeout(entry.timer);
  pendingUndoArchives.delete(key);
  entry.dismissToast?.();
  return true;
}

export function clearAllPendingUndoArchives(): void {
  for (const entry of pendingUndoArchives.values()) {
    clearTimeout(entry.timer);
    entry.dismissToast?.();
  }
  pendingUndoArchives.clear();
}

export function UndoArchiveToastContent({
  title,
  count = 1,
  onUndo,
}: {
  title: string | null;
  /** Archives pending in this toast; above one, the toast names the count and undoes all. */
  count?: number;
  onUndo: () => void;
}) {
  const { t } = useTranslation();
  const touch = useVortonTouch();
  const handlePress = useCallback(
    (event: GestureResponderEvent) => {
      event.stopPropagation();
      onUndo();
    },
    [onUndo],
  );
  let label = title
    ? t("sidebar.threads.archivedTitled", { title })
    : t("sidebar.threads.archived");
  if (count > 1) label = t("sidebar.threads.archivedCount", { count });

  return (
    <View style={styles.row}>
      <Text style={styles.message} numberOfLines={1}>
        {label}
      </Text>
      <PressHighlight
        accessibilityRole="button"
        accessibilityLabel={t("sidebar.threads.undoArchive")}
        onPress={handlePress}
        style={[styles.undoButton, touch && styles.undoButtonTouch, styles.undoButtonHover]}
        highlightStyle={styles.undoButtonPressed}
        testID="sidebar-archive-undo-button"
      >
        <Text style={styles.undoLabel}>{t("sidebar.threads.undo")}</Text>
      </PressHighlight>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    minWidth: 0,
  },
  message: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
    flexShrink: 1,
    minWidth: 0,
  },
  undoButton: {
    minHeight: 28,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.accent,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    ...(isWeb ? { userSelect: "none" as const } : {}),
  },
  undoButtonTouch: {
    minHeight: 44,
    minWidth: 44,
  },
  undoButtonHover: hoverStyle(
    { backgroundColor: theme.colors.accentHover },
    { _active: { opacity: 0.85 } },
  ),
  undoButtonPressed: {
    opacity: 0.85,
  },
  undoLabel: {
    color: theme.colors.accentForeground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
}));
