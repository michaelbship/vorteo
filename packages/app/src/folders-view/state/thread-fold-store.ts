import AsyncStorage from "@/storage/app-storage";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { z } from "zod";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";

const PersistedThreadFoldSchema = z.object({ folded: z.record(z.string(), z.literal(true)) });

interface FolderThreadFoldState {
  /** Threads whose own threads are folded away, by tree entry. */
  folded: Readonly<Record<string, true>>;
  setFolded: (threadKey: string, folded: boolean) => void;
  unfold: (threadKeys: readonly string[]) => void;
  clear: () => void;
}

/**
 * Which threads in the folder sidebar are folded over the threads under them. Local to the
 * device, like sidebar focus: a thread is not a folder, so the shared sidebar state has no place
 * for its fold.
 */
export const useFolderThreadFoldStore = create<FolderThreadFoldState>()(
  persist(
    (set) => ({
      folded: {},
      setFolded: (threadKey, folded) =>
        set((state) => {
          if ((state.folded[threadKey] === true) === folded) return state;
          const next = { ...state.folded };
          if (folded) next[threadKey] = true;
          else delete next[threadKey];
          return { folded: next };
        }),
      unfold: (threadKeys) =>
        set((state) => {
          if (!threadKeys.some((key) => state.folded[key] === true)) return state;
          const next = { ...state.folded };
          for (const key of threadKeys) delete next[key];
          return { folded: next };
        }),
      clear: () =>
        set((state) => (Object.keys(state.folded).length === 0 ? state : { folded: {} })),
    }),
    {
      name: "folder-thread-folds",
      version: 1,
      storage: createValidatedPersistStorage(AsyncStorage, PersistedThreadFoldSchema),
      partialize: (state) => ({ folded: state.folded }),
    },
  ),
);
