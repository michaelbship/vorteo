import { useEffect } from "react";
import { isDemoSession } from "@/demo/mode";
import { isIsolatedDemoPreview } from "@/demo/preview";
import {
  sidebarStructure,
  type SidebarAuthorityAnswer,
  type SidebarStructure,
} from "@/folders-view/model/structure";
import { useSidebarSyncStatus } from "@/sidebar-state/use-sidebar-sync";
import { useSessionStore } from "@/stores/session-store";
import { recordSidebarAuthorityAnswer, useSidebarStructureMemory } from "./structure-memory-store";

export function useSidebarStructure(): SidebarStructure {
  const demo = isDemoSession() || isIsolatedDemoPreview;
  const serverId = useSidebarSyncStatus((state) => state.serverId);
  const serverInfo = useSessionStore((state) =>
    serverId ? state.sessions[serverId]?.serverInfo : undefined,
  );
  const memory = useSidebarStructureMemory((state) => state.memory);
  let authority: SidebarAuthorityAnswer;
  if (!serverId) authority = { kind: "none" };
  else if (!serverInfo) authority = { kind: "waiting" };
  else authority = { kind: "answered", features: serverInfo.features };

  const threadFolders = serverInfo?.features?.threadFolders;
  const authorityKind = authority.kind;
  useEffect(() => {
    if (serverId && authorityKind === "answered") {
      recordSidebarAuthorityAnswer(serverId, { kind: "answered", features: { threadFolders } });
    }
  }, [serverId, authorityKind, threadFolders]);

  return sidebarStructure({ demo, authority, remembered: serverId ? memory[serverId] : undefined });
}
