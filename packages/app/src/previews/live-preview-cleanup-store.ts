import { z } from "zod";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import AsyncStorage from "@/storage/app-storage";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";
import type { LivePreviewSortOption } from "./live-preview-model";

const MAX_USAGE_ENTRIES = 500;
const MAX_DISMISSED_ENTRIES = 500;

const LivePreviewSortSchema = z.enum(["newest", "recent", "alphabetical", "status"]);

const LivePreviewCleanupPersistedSchema = z.strictObject({
  /** Millisecond epoch timestamp when a preview was last opened or started from the app. */
  lastUsedAt: z.record(z.string(), z.number().finite().nonnegative()),
  /**
   * Stopped managed previews the owner explicitly deleted from Live previews, keyed by
   * `${serverId}:${workspaceId}:${scriptName}` -> `stoppedAt` signature. Any restart or newer stop
   * automatically makes the preview visible again.
   */
  dismissedStopped: z.record(z.string(), z.string()),
  /** Preferred sort order in the global Live previews sidebar; defaults to newest created. */
  sort: LivePreviewSortSchema.optional().default("newest"),
});

type LivePreviewCleanupPersisted = z.infer<typeof LivePreviewCleanupPersistedSchema>;

export interface DismissedStoppedPreviewEntry {
  key: string;
  stoppedSignature: string;
}

interface LivePreviewCleanupState extends LivePreviewCleanupPersisted {
  setSort: (sort: LivePreviewSortOption) => void;
  touchPreviewUsage: (keys: readonly (string | null | undefined)[], at?: number) => void;
  dismissStoppedPreviews: (entries: readonly DismissedStoppedPreviewEntry[]) => void;
  clearDismissedPreview: (key: string | null | undefined) => void;
}

function capUsageEntries(record: Record<string, number>): Record<string, number> {
  const entries = Object.entries(record);
  if (entries.length <= MAX_USAGE_ENTRIES) return record;
  entries.sort((left, right) => right[1] - left[1]);
  return Object.fromEntries(entries.slice(0, MAX_USAGE_ENTRIES));
}

function capDismissedEntries(record: Record<string, string>): Record<string, string> {
  const entries = Object.entries(record);
  if (entries.length <= MAX_DISMISSED_ENTRIES) return record;
  return Object.fromEntries(entries.slice(entries.length - MAX_DISMISSED_ENTRIES));
}

const storage = createValidatedPersistStorage<LivePreviewCleanupPersisted>(
  AsyncStorage,
  LivePreviewCleanupPersistedSchema,
);

export const useLivePreviewCleanupStore = create<LivePreviewCleanupState>()(
  persist(
    (set) => ({
      lastUsedAt: {},
      dismissedStopped: {},
      sort: "newest",
      setSort: (sort) => set({ sort }),
      touchPreviewUsage: (keys, at = Date.now()) => {
        const validKeys = keys.filter((key): key is string => Boolean(key));
        if (validKeys.length === 0 || !Number.isFinite(at)) return;
        set((state) => {
          let changed = false;
          const next = { ...state.lastUsedAt };
          for (const key of validKeys) {
            const current = next[key];
            if (current === undefined || at > current) {
              next[key] = at;
              changed = true;
            }
          }
          if (!changed) return state;
          return { lastUsedAt: capUsageEntries(next) };
        });
      },
      dismissStoppedPreviews: (entries) => {
        if (entries.length === 0) return;
        set((state) => {
          let changed = false;
          const next = { ...state.dismissedStopped };
          for (const entry of entries) {
            if (!entry.key) continue;
            if (next[entry.key] !== entry.stoppedSignature) {
              next[entry.key] = entry.stoppedSignature;
              changed = true;
            }
          }
          if (!changed) return state;
          return { dismissedStopped: capDismissedEntries(next) };
        });
      },
      clearDismissedPreview: (key) => {
        if (!key) return;
        set((state) => {
          if (!Object.prototype.hasOwnProperty.call(state.dismissedStopped, key)) return state;
          const next = { ...state.dismissedStopped };
          delete next[key];
          return { dismissedStopped: next };
        });
      },
    }),
    {
      name: "@getpaseo/live-preview-cleanup",
      version: 1,
      storage,
      partialize: (state): LivePreviewCleanupPersisted => ({
        lastUsedAt: state.lastUsedAt,
        dismissedStopped: state.dismissedStopped,
        sort: state.sort,
      }),
    },
  ),
);
