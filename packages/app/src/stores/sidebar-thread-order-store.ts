import AsyncStorage from "@/storage/app-storage";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";
import { z } from "zod";
import { create } from "zustand";
import { persist, type StateStorage } from "zustand/middleware";

export type SidebarThreadOrderMode = "created" | "recent";

export const SIDEBAR_THREAD_ORDER_STORAGE_KEY = "sidebar-thread-order";
const SIDEBAR_THREAD_ORDER_STORE_VERSION = 1;

const PersistedSidebarThreadOrderSchema = z.strictObject({
  mode: z.enum(["created", "recent"]).optional(),
});

export interface SidebarThreadOrderPersistedState {
  mode: SidebarThreadOrderMode;
}

export interface SidebarThreadOrderState extends SidebarThreadOrderPersistedState {
  setMode: (mode: SidebarThreadOrderMode) => void;
  toggleMode: () => void;
}

export function migrateSidebarThreadOrderState(
  persistedState: unknown,
): SidebarThreadOrderPersistedState {
  const result = PersistedSidebarThreadOrderSchema.safeParse(persistedState);
  if (!result.success) {
    return { mode: "created" };
  }
  return { mode: result.data.mode ?? "created" };
}

export function createSidebarThreadOrderStore(backingStorage: StateStorage = AsyncStorage) {
  return create<SidebarThreadOrderState>()(
    persist(
      (set) => ({
        mode: "created",
        setMode: (mode) => set({ mode }),
        toggleMode: () =>
          set((state) => ({
            mode: state.mode === "created" ? "recent" : "created",
          })),
      }),
      {
        name: SIDEBAR_THREAD_ORDER_STORAGE_KEY,
        version: SIDEBAR_THREAD_ORDER_STORE_VERSION,
        storage: createValidatedPersistStorage(backingStorage, PersistedSidebarThreadOrderSchema),
        partialize: (state) => ({ mode: state.mode }),
        migrate: migrateSidebarThreadOrderState,
      },
    ),
  );
}

/**
 * Persisted Projects-view thread ordering preference inside workspaces:
 * - `"created"` (default): immutable newest-first creation order so rows never jump during turns.
 * - `"recent"`: most recently updated threads rise to the top of each workspace.
 */
export const useSidebarThreadOrderStore = createSidebarThreadOrderStore();
