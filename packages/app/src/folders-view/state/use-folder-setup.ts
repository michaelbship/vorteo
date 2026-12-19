import { SidebarFolderPatchError } from "@getpaseo/protocol/sidebar-folders";
import { useEffect, useMemo, useRef } from "react";
import { useShallow } from "zustand/shallow";
import { isDemoSession } from "@/demo/mode";
import { isIsolatedDemoPreview } from "@/demo/preview";
import { planFolderSetup } from "@/folders-view/model/setup";
import type { TreePatch } from "@/folders-view/model/tree-wire";
import type { SidebarStructure } from "@/folders-view/model/structure";
import { advertisedProjectsRoot } from "@/projects/projects-root";
import { useHostRuntimeConnectionStatuses } from "@/runtime/host-runtime";
import { useSidebarFolderStore } from "@/sidebar-folders/store";
import { commitSidebarPatch } from "@/sidebar-state/local";
import { useSidebarSyncStatus } from "@/sidebar-state/use-sidebar-sync";
import { useSessionStore } from "@/stores/session-store";
import { useSidebarOrderStore } from "@/stores/sidebar-order-store";
import { isDaemonFullyLoaded } from "./fully-loaded";
import { setupInputForDaemon } from "./setup-input";

interface SetupReadiness {
  structure: SidebarStructure;
  demo: boolean;
  hostSnapshotApplied: boolean;
  treeSetup: Readonly<Record<string, { at: string }>>;
  attempted: ReadonlySet<string>;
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
  const { structure, demo, hostSnapshotApplied, treeSetup, attempted, loaded, connected } = input;
  if (structure !== "folders" || demo || !hostSnapshotApplied) return [];

  const connectedIds = [...connected];
  if (connectedIds.some((serverId) => loaded[serverId] !== true)) return [];
  return connectedIds.filter(
    (serverId) => treeSetup[serverId] === undefined && !attempted.has(serverId),
  );
}

export function commitFolderSetup(patch: TreePatch, commit: (patch: TreePatch) => void): void {
  try {
    commit(patch);
  } catch (error) {
    if (!(error instanceof SidebarFolderPatchError)) throw error;
    console.error("[FolderSidebar] set-up failed", error);
  }
}

export function useFolderSetup({ structure }: { structure: SidebarStructure }): void {
  const hostSnapshotApplied = useSidebarSyncStatus((state) => state.hostSnapshotApplied);
  const loaded = useSessionStore(
    useShallow((state) =>
      Object.fromEntries(
        Object.entries(state.sessions).map(([serverId, session]) => [
          serverId,
          isDaemonFullyLoaded(session),
        ]),
      ),
    ),
  );
  const serverIds = useMemo(() => Object.keys(loaded), [loaded]);
  const connectionStatuses = useHostRuntimeConnectionStatuses(serverIds);
  const connected = useMemo(() => {
    const online = new Set<string>();
    for (const [id, status] of connectionStatuses) {
      if (status === "online") online.add(id);
    }
    return online;
  }, [connectionStatuses]);
  const attempted = useRef(new Set<string>());
  const demo = isDemoSession() || isIsolatedDemoPreview;

  useEffect(() => {
    const treeSetup = useSidebarFolderStore.getState().treeSetup ?? {};
    const ready = daemonsReadyForSetup({
      structure,
      demo,
      hostSnapshotApplied,
      treeSetup,
      attempted: attempted.current,
      loaded,
      connected,
    });
    if (ready.length === 0) return;

    const sessions = Object.entries(useSessionStore.getState().sessions);
    const daemons = sessions.flatMap(([serverId, session]) => {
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
    for (const serverId of ready) {
      attempted.current.add(serverId);
      const { projects, spaces } = setupInputForDaemon({ serverId, daemons });
      const { sidebarFolders, itemFolder, childOrder } = useSidebarFolderStore.getState();
      const { projectOrder, workspaceOrderByProject } = useSidebarOrderStore.getState();
      const existing = {
        sidebarFolders,
        itemFolder,
        childOrder,
        projectOrder,
        workspaceOrderByProject,
      };
      const patch = planFolderSetup({
        serverId,
        at: new Date().toISOString(),
        editId: newEditId(),
        tree: { treeSetup },
        existing,
        projects,
        spaces,
      });
      if (!patch) continue;
      commitFolderSetup(patch, commitSidebarPatch);
    }
  }, [connected, demo, hostSnapshotApplied, loaded, structure]);
}
