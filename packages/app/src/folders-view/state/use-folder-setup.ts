import { SidebarFolderPatchError } from "@getpaseo/protocol/sidebar-folders";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/contexts/toast-context";
import { useShallow } from "zustand/shallow";
import { isDemoSession } from "@/demo/mode";
import { isIsolatedDemoPreview } from "@/demo/preview";
import { planFolderSetup } from "@/folders-view/model/setup";
import type { TreePatch } from "@/folders-view/model/tree-wire";
import type { SidebarStructure } from "@/folders-view/model/structure";
import { advertisedProjectsRoot } from "@/projects/projects-root";
import { getHostRuntimeStore, useHosts } from "@/runtime/host-runtime";
import { useSidebarFolderStore } from "@/sidebar-folders/store";
import { commitSidebarPatch } from "@/sidebar-state/local";
import { useSidebarSyncStatus } from "@/sidebar-state/use-sidebar-sync";
import { useSessionStore } from "@/stores/session-store";
import { useSidebarOrderStore } from "@/stores/sidebar-order-store";
import { isDaemonFullyLoaded } from "./fully-loaded";
import {
  isSetupAuthorityCurrent,
  refreshSetupDirectories,
  runSetupForDaemons,
} from "./setup-directory";
import { setupInputForDaemon } from "./setup-input";

interface SetupReadiness {
  structure: SidebarStructure;
  demo: boolean;
  hostSnapshotApplied: boolean;
  treeSetup: Readonly<Record<string, { at: string }>>;
  loaded: Readonly<Record<string, boolean>>;
  connected: ReadonlySet<string>;
}

/** A set-up is a structural edit and carries its own id; a fresh one per attempt is fine. */
function newEditId(): string {
  return typeof globalThis.crypto?.randomUUID === "function"
    ? globalThis.crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function daemonsReadyForSetup(input: SetupReadiness): string[] {
  const { structure, demo, hostSnapshotApplied, treeSetup, loaded, connected } = input;
  if (structure !== "folders" || demo || !hostSnapshotApplied) return [];

  const connectedIds = [...connected];
  if (connectedIds.some((serverId) => loaded[serverId] !== true)) return [];
  return connectedIds.filter((serverId) => treeSetup[serverId] === undefined);
}

export function commitFolderSetup(patch: TreePatch, commit: (patch: TreePatch) => void): boolean {
  try {
    commit(patch);
    return true;
  } catch (error) {
    if (!(error instanceof SidebarFolderPatchError)) throw error;
    console.error("[FolderSidebar] set-up failed", error);
    return false;
  }
}

export function useFolderSetup({ structure }: { structure: SidebarStructure }): void {
  const { t } = useTranslation();
  const toast = useToast();
  const runtime = getHostRuntimeStore();
  const hosts = useHosts();
  const { authorityId, hostSnapshotApplied, retrying } = useSidebarSyncStatus(
    useShallow((state) => ({
      authorityId: state.serverId,
      hostSnapshotApplied: state.hostSnapshotApplied,
      retrying: state.retrying,
    })),
  );
  const loaded = useSessionStore(useShallow(readLoadedDaemons));
  const readConnections = useCallback(() => {
    const online = new Map<string, string>();
    for (const { serverId } of runtime.getHosts()) {
      const snapshot = runtime.getSnapshot(serverId);
      if (snapshot?.connectionStatus === "online" && snapshot.client) {
        online.set(serverId, `${snapshot.clientGeneration}:${snapshot.connectionEpoch}`);
      }
    }
    return online;
  }, [runtime]);
  const readConnectionKey = useCallback(
    () => JSON.stringify([...readConnections()]),
    [readConnections],
  );
  const connectionKey = useSyncExternalStore(
    (notify) => runtime.subscribeAll(notify),
    readConnectionKey,
    readConnectionKey,
  );
  const demo = isDemoSession() || isIsolatedDemoPreview;

  useEffect(() => {
    if (!authorityId || retrying) return;
    const expectedAuthority = authorityId;
    const connections = readConnections();
    const connected = new Set(connections.keys());
    if (!connected.has(expectedAuthority)) return;
    const ready = daemonsReadyForSetup({
      structure,
      demo,
      hostSnapshotApplied,
      loaded,
      connected,
      treeSetup: useSidebarFolderStore.getState().treeSetup ?? {},
    });
    if (ready.length === 0) return;

    let cancelled = false;
    async function run(): Promise<void> {
      const releases = [...connections.keys()].map((serverId) =>
        runtime.acquireDirectoryDemand(serverId),
      );
      const fresh = await refreshSetupDirectories(
        connections,
        (serverId) => runtime.refreshDirectories(serverId),
        readConnections,
      ).finally(() => {
        for (const release of releases) release();
      });
      if (
        cancelled ||
        !fresh ||
        !isSetupAuthorityCurrent(expectedAuthority, useSidebarSyncStatus.getState())
      )
        return;

      const state = useSessionStore.getState();
      if ([...connected].some((id) => !isDaemonFullyLoaded(state.sessions[id]))) return;
      const { sessions } = state;
      const offlineServerIds = new Set(
        hosts.map((host) => host.serverId).filter((id) => !connected.has(id)),
      );
      const daemons = [...connected].flatMap((serverId) => {
        const session = sessions[serverId];
        if (!session) return [];
        return [
          {
            serverId,
            projectsRoot: advertisedProjectsRoot(session.serverInfo),
            projects: [...session.projects.values()],
            workspaces: [...session.workspaces.values()],
          },
        ];
      });

      runSetupForDaemons({
        serverIds: ready,
        setup(serverId) {
          const {
            sidebarFolders,
            itemFolder,
            childOrder,
            treeSetup = {},
          } = useSidebarFolderStore.getState();
          if (treeSetup[serverId] !== undefined) return;
          const input = setupInputForDaemon({ serverId, daemons, offlineServerIds });
          if (!input) return;
          const { projectOrder, workspaceOrderByProject } = useSidebarOrderStore.getState();
          const patch = planFolderSetup({
            serverId,
            at: new Date().toISOString(),
            editId: newEditId(),
            tree: { treeSetup },
            existing: {
              sidebarFolders,
              itemFolder,
              childOrder,
              projectOrder,
              workspaceOrderByProject,
            },
            ...input,
          });
          if (patch && !commitFolderSetup(patch, commitSidebarPatch)) {
            toast.error(t("common.errors.unableToSave"));
          }
        },
        onError(serverId, error) {
          console.error("[FolderSidebar] set-up failed", { serverId, error });
          toast.error(t("common.errors.unableToSave"));
        },
      });
    }
    void run().catch((error: unknown) => {
      if (cancelled) return;
      console.error("[FolderSidebar] set-up failed", error);
      toast.error(t("common.errors.unableToSave"));
    });
    return () => {
      cancelled = true;
    };
  }, [
    authorityId,
    connectionKey,
    demo,
    hosts,
    hostSnapshotApplied,
    loaded,
    readConnections,
    retrying,
    runtime,
    structure,
    t,
    toast,
  ]);
}

function readLoadedDaemons(state: ReturnType<typeof useSessionStore.getState>) {
  return Object.fromEntries(
    Object.entries(state.sessions).map(([serverId, session]) => [
      serverId,
      isDaemonFullyLoaded(session),
    ]),
  );
}
