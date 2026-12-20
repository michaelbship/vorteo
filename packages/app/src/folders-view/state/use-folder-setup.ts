import { SidebarFolderPatchError } from "@getpaseo/protocol/sidebar-folders";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/contexts/toast-context";
import { create } from "zustand";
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
  /** Daemons whose set-up the Host refused on this connection; they wait for a reconnect. */
  refused?: ReadonlySet<string>;
}

interface RefusedSetups {
  authorityId: string;
  connectionKey: string;
  serverIds: readonly string[];
}

interface SetupSubmission {
  authorityId: string | null;
  /** The daemons whose set-up waits for the Host's answer. */
  serverIds: readonly string[];
  refused: RefusedSetups | null;
}

// The compact and desktop lists use the same sidebar and can remount while it is saving.
const useSetupSubmission = create<SetupSubmission>(() => ({
  authorityId: null,
  serverIds: [],
  refused: null,
}));

/**
 * After the Host has answered a set-up: the daemons it set up carry its marker. One without the
 * marker was refused, even though the queue reports "synced".
 */
export function refusedSetups(
  submitted: readonly string[],
  treeSetup: Readonly<Record<string, { at: string }>>,
): string[] {
  return submitted.filter((serverId) => treeSetup[serverId] === undefined);
}

/** A set-up is a structural edit and carries its own id; a fresh one per attempt is fine. */
function newEditId(): string {
  return typeof globalThis.crypto?.randomUUID === "function"
    ? globalThis.crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function isFolderSetupInFlight(): boolean {
  const { serverId } = useSidebarSyncStatus.getState();
  return serverId !== undefined && useSetupSubmission.getState().authorityId === serverId;
}

export function daemonsReadyForSetup(input: SetupReadiness): string[] {
  const { structure, demo, hostSnapshotApplied, treeSetup, loaded, connected } = input;
  if (structure !== "folders" || demo || !hostSnapshotApplied) return [];

  const connectedIds = [...connected];
  if (connectedIds.some((serverId) => loaded[serverId] !== true)) return [];
  return connectedIds.filter(
    (serverId) => treeSetup[serverId] === undefined && input.refused?.has(serverId) !== true,
  );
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

export function useFolderSetup({ structure }: { structure: SidebarStructure }): boolean {
  const { t } = useTranslation();
  const toast = useToast();
  const runtime = getHostRuntimeStore();
  const hosts = useHosts();
  const { authorityId, hostSnapshotApplied, retrying, status } = useSidebarSyncStatus(
    useShallow((state) => ({
      authorityId: state.serverId,
      hostSnapshotApplied: state.hostSnapshotApplied,
      retrying: state.retrying,
      status: state.status,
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
  const submittedAuthority = useSetupSubmission((state) => state.authorityId);
  const setupInFlight = submittedAuthority !== null && submittedAuthority === authorityId;

  const refusedHere = useSetupSubmission((state) => state.refused);
  const refused = useMemo(
    () =>
      new Set(
        refusedHere &&
          refusedHere.authorityId === authorityId &&
          refusedHere.connectionKey === connectionKey
          ? refusedHere.serverIds
          : [],
      ),
    [authorityId, connectionKey, refusedHere],
  );

  useEffect(() => {
    if (submittedAuthority === null) return;
    const submission = useSetupSubmission.getState();
    if (submission.authorityId !== submittedAuthority) return;
    const sync = useSidebarSyncStatus.getState();
    const acknowledged = sync.hostSnapshotApplied && sync.status === "synced";
    if (submittedAuthority === sync.serverId && !acknowledged) return;
    // Taken here once, so the compact and desktop lists cannot both report it.
    useSetupSubmission.setState({ authorityId: null, serverIds: [] });
    if (submittedAuthority !== sync.serverId) return;
    const notSetUp = refusedSetups(
      submission.serverIds,
      useSidebarFolderStore.getState().treeSetup ?? {},
    );
    if (notSetUp.length === 0) return;
    console.warn("[FolderSidebar] the sidebar host refused a set-up", { serverIds: notSetUp });
    useSetupSubmission.setState({
      refused: { authorityId: submittedAuthority, connectionKey, serverIds: notSetUp },
    });
    toast.error(t("common.errors.unableToSave"));
  }, [authorityId, connectionKey, hostSnapshotApplied, status, submittedAuthority, t, toast]);

  useEffect(() => {
    if (!authorityId || retrying || setupInFlight) return;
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
      refused,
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
        isFolderSetupInFlight() ||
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
          if (isFolderSetupInFlight()) return true;
          const {
            sidebarFolders,
            itemFolder,
            childOrder,
            treeSetup = {},
          } = useSidebarFolderStore.getState();
          if (treeSetup[serverId] !== undefined) return true;
          const input = setupInputForDaemon({ serverId, daemons, offlineServerIds });
          if (!input) return true;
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
          if (!patch) return true;
          let committed = false;
          useSetupSubmission.setState({ authorityId: expectedAuthority, serverIds: [serverId] });
          try {
            committed = commitFolderSetup(patch, commitSidebarPatch);
          } finally {
            if (!committed) useSetupSubmission.setState({ authorityId: null, serverIds: [] });
          }
          return committed;
        },
        onError(serverId, error) {
          if (error !== undefined)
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
    refused,
    retrying,
    runtime,
    setupInFlight,
    structure,
    t,
    toast,
  ]);
  return setupInFlight;
}

function readLoadedDaemons(state: ReturnType<typeof useSessionStore.getState>) {
  return Object.fromEntries(
    Object.entries(state.sessions).map(([serverId, session]) => [
      serverId,
      isDaemonFullyLoaded(session),
    ]),
  );
}
