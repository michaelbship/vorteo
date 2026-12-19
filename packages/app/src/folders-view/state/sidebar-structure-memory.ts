import { create } from "zustand";
import { persist, type StateStorage } from "zustand/middleware";
import { z } from "zod";
import {
  rememberSidebarStructure,
  type SidebarAuthorityAnswer,
} from "@/folders-view/model/structure";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";

const StructureMemorySchema = z.object({
  memory: z.record(z.string(), z.boolean()),
  authorityId: z.string().optional(),
});
type StructureMemory = z.infer<typeof StructureMemorySchema>;

export function createSidebarStructureMemory(storage: StateStorage) {
  const store = create<StructureMemory>()(
    persist((): StructureMemory => ({ memory: {} }), {
      name: "sidebar-structure-memory",
      storage: createValidatedPersistStorage(storage, StructureMemorySchema),
      version: 1,
      skipHydration: true,
      merge(saved, current) {
        const parsed = StructureMemorySchema.safeParse(saved);
        if (!parsed.success) return current;
        return {
          memory: { ...parsed.data.memory, ...current.memory },
          authorityId: current.authorityId ?? parsed.data.authorityId,
        };
      },
    }),
  );
  let hydrationPending = true;
  let answeredDuringHydration = false;
  async function hydrate(): Promise<void> {
    await store.persist.rehydrate();
    hydrationPending = false;
    if (answeredDuringHydration) await store.setState(store.getState());
  }
  const hydrated = hydrate();

  async function recordAnswer(serverId: string, authority: SidebarAuthorityAnswer): Promise<void> {
    if (authority.kind !== "answered") return;
    const { memory, authorityId } = store.getState();
    const next = rememberSidebarStructure(memory, serverId, authority);
    if (next === memory && authorityId === serverId) return;
    if (hydrationPending) answeredDuringHydration = true;
    await store.setState({ memory: next, authorityId: serverId });
  }

  return { store, recordAnswer, hydrated };
}
