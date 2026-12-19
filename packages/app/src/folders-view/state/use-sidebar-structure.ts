import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { isDemoSession } from "@/demo/mode";
import { isIsolatedDemoPreview } from "@/demo/preview";
import {
  readRememberedStructure,
  sidebarStructure,
  type SidebarStructure,
} from "@/folders-view/model/structure";
import { readExecutionInstallation } from "@/execution-installation/policy";
import { getHostRuntimeStore, useHostRegistryLoaded, useHosts } from "@/runtime/host-runtime";
import { useSidebarSyncStatus } from "@/sidebar-state/use-sidebar-sync";
import { useSessionStore } from "@/stores/session-store";
import { resolveSidebarAuthorityAnswer, resolveSidebarAuthorityId } from "./sidebar-authority";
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
  const runtime = getHostRuntimeStore();
  const readConnection = useCallback(
    () => (serverId ? runtime.getSnapshot(serverId) : null),
    [runtime, serverId],
  );
  const connection = useSyncExternalStore(
    (notify) => (serverId ? runtime.subscribe(serverId, notify) : () => undefined),
    readConnection,
    readConnection,
  );
  const onlineEpoch =
    connection?.connectionStatus === "online"
      ? `${connection.clientGeneration}:${connection.connectionEpoch}`
      : null;
  const memory = useSidebarStructureMemory((state) => state.memory);
  const [failedHost, setFailedHost] = useState<string | null>(null);
  const currentFailure =
    connection?.connectionStatus === "offline" || connection?.connectionStatus === "error";
  useEffect(() => {
    if (serverId && currentFailure) setFailedHost(serverId);
  }, [serverId, currentFailure]);
  const authority = resolveSidebarAuthorityAnswer({
    noHost: !serverId && registryLoaded && hosts.length === 0,
    serverInfo,
    connectionFailed: currentFailure || failedHost === serverId,
  });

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

  const remembered = serverId ? readRememberedStructure(memory, serverId) : undefined;
  return sidebarStructure({ demo, authority, remembered });
}
