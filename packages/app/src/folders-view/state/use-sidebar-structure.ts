import { useEffect } from "react";
import { isDemoSession } from "@/demo/mode";
import { isIsolatedDemoPreview } from "@/demo/preview";
import {
  sidebarStructure,
  type SidebarAuthorityAnswer,
  type SidebarStructure,
} from "@/folders-view/model/structure";
import { readExecutionInstallation } from "@/execution-installation/policy";
import { useHostRegistryLoaded, useHostRuntimeSnapshot, useHosts } from "@/runtime/host-runtime";
import { useSidebarSyncStatus } from "@/sidebar-state/use-sidebar-sync";
import { useSessionStore } from "@/stores/session-store";
import { resolveSidebarAuthorityId } from "./sidebar-authority";
import { recordSidebarAuthorityAnswer, useSidebarStructureMemory } from "./structure-memory-store";

export function useSidebarStructure(): SidebarStructure {
  const demo = isDemoSession() || isIsolatedDemoPreview;
  const discovered = useSidebarSyncStatus((state) => state.serverId);
  const installationHost = readExecutionInstallation()?.environments.find(
    (host) => host.kind === "host",
  )?.serverId;
  const publishedHost = installationHost ?? discovered;
  const hosts = useHosts();
  const registryLoaded = useHostRegistryLoaded();
  const rememberedHost = useSidebarStructureMemory((state) => state.authorityId);
  const serverId = resolveSidebarAuthorityId({
    discovered: publishedHost,
    remembered: rememberedHost,
    registered: hosts.map((host) => host.serverId),
  });
  const serverInfo = useSessionStore((state) =>
    publishedHost ? state.sessions[publishedHost]?.serverInfo : undefined,
  );
  const connection = useHostRuntimeSnapshot(serverId ?? "");
  const onlineEpoch =
    connection?.connectionStatus === "online"
      ? `${connection.clientGeneration}:${connection.connectionEpoch}`
      : null;
  const memory = useSidebarStructureMemory((state) => state.memory);
  let authority: SidebarAuthorityAnswer;
  if (!serverId && registryLoaded && hosts.length === 0) authority = { kind: "none" };
  else if (!serverInfo) authority = { kind: "waiting" };
  else authority = { kind: "answered", features: serverInfo.features };

  const threadFolders = serverInfo?.features?.threadFolders;
  const authorityKind = authority.kind;
  useEffect(() => {
    if (onlineEpoch && serverId && authorityKind === "answered") {
      void recordSidebarAuthorityAnswer(serverId, {
        kind: "answered",
        features: { threadFolders },
      }).catch((error: unknown) => {
        console.error("[FolderSidebar] capability memory could not be saved", error);
      });
    }
  }, [serverId, authorityKind, threadFolders, onlineEpoch]);

  return sidebarStructure({ demo, authority, remembered: serverId ? memory[serverId] : undefined });
}
