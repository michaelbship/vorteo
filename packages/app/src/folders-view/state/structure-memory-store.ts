import { create } from "zustand";
import { persist } from "zustand/middleware";
import { z } from "zod";
import {
  rememberSidebarStructure,
  type SidebarAuthorityAnswer,
} from "@/folders-view/model/structure";
import AsyncStorage from "@/storage/app-storage";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";

const StructureMemorySchema = z.object({ memory: z.record(z.string(), z.boolean()) });

export const useSidebarStructureMemory = create<z.infer<typeof StructureMemorySchema>>()(
  persist(() => ({ memory: {} }), {
    name: "sidebar-structure-memory",
    storage: createValidatedPersistStorage(AsyncStorage, StructureMemorySchema),
    version: 1,
  }),
);

export function recordSidebarAuthorityAnswer(
  serverId: string,
  authority: SidebarAuthorityAnswer,
): void {
  const { memory } = useSidebarStructureMemory.getState();
  const next = rememberSidebarStructure(memory, serverId, authority);
  if (next !== memory) useSidebarStructureMemory.setState({ memory: next });
}
