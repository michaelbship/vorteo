import { create } from "zustand";

export interface ImportConversationsRequest {
  serverId: string;
  /** Decided when the sheet opens, so a dropped connection cannot swap the sheet mid-run. */
  batch: boolean;
}

interface ImportConversationsStoreState {
  request: ImportConversationsRequest | null;
  visible: boolean;
  open: (request: ImportConversationsRequest) => void;
  /** Hides the sheet; a run keeps going and reopening shows it. */
  hide: () => void;
}

export const useImportConversationsStore = create<ImportConversationsStoreState>((set) => ({
  request: null,
  visible: false,
  open: (request) => set({ request, visible: true }),
  hide: () => set({ visible: false }),
}));
