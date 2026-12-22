import AsyncStorage from "@/storage/app-storage";
import { createSidebarStructureMemory } from "./sidebar-structure-memory";

const sidebarStructureMemory = createSidebarStructureMemory(AsyncStorage);
export const useSidebarStructureMemory = sidebarStructureMemory.store;
export const recordSidebarAuthorityAnswer = sidebarStructureMemory.recordAnswer;

void sidebarStructureMemory.hydrated.catch((error: unknown) => {
  console.error("[FolderSidebar] capability memory could not be saved", error);
});
