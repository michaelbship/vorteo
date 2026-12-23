import AsyncStorage from "@/storage/app-storage";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";
import { z } from "zod";
import { create } from "zustand";
import { persist } from "zustand/middleware";

const PersistedThreadFoldsSchema = z.object({
  openWorkspaceKeys: z.array(z.string()).catch([]),
});
type PersistedThreadFolds = z.infer<typeof PersistedThreadFoldsSchema>;

interface SidebarThreadFoldState {
  /** Workspaces whose threads are folded out under their sidebar row. */
  openWorkspaceKeys: ReadonlySet<string>;
  toggleWorkspaceThreads: (workspaceKey: string) => void;
  clearAllWorkspaceThreads: () => void;
}

/**
 * Which workspaces show their threads folded out in the sidebar. Folded by default. This is view
 * state for this device, like the supporting cards' folds, so it is kept on the device and never
 * sent to the daemon.
 */
export const useSidebarThreadFoldStore = create<SidebarThreadFoldState>()(
  persist<SidebarThreadFoldState, [], [], PersistedThreadFolds>(
    (set) => ({
      openWorkspaceKeys: new Set(),
      toggleWorkspaceThreads: (workspaceKey) =>
        set((state) => {
          const next = new Set(state.openWorkspaceKeys);
          if (next.has(workspaceKey)) next.delete(workspaceKey);
          else next.add(workspaceKey);
          return { openWorkspaceKeys: next };
        }),
      clearAllWorkspaceThreads: () =>
        set((state) =>
          state.openWorkspaceKeys.size === 0 ? state : { openWorkspaceKeys: new Set() },
        ),
    }),
    {
      name: "sidebar-thread-folds",
      storage: createValidatedPersistStorage(AsyncStorage, PersistedThreadFoldsSchema),
      partialize: (state) => ({ openWorkspaceKeys: [...state.openWorkspaceKeys] }),
      merge: (persisted, current) => ({
        ...current,
        openWorkspaceKeys: new Set(
          PersistedThreadFoldsSchema.safeParse(persisted).data?.openWorkspaceKeys ?? [],
        ),
      }),
    },
  ),
);
