import { router } from "expo-router";
import { createElement, useCallback, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useShallow } from "zustand/shallow";
import { useToast } from "@/contexts/toast-context";
import type { ToastApi } from "@/components/toast-host";
import { FolderMenu } from "@/folders-view/dialogs/folder-menu";
import { NewButton } from "@/folders-view/dialogs/new-button";
import type { PlaceDirectory } from "@/folders-view/dialogs/set-place-dialog";
import { TidyNotice } from "@/folders-view/dialogs/tidy-notice";
import { FOLDER_SAVE_FAILED, MOVE_UNDO_FAILED } from "@/folders-view/dialogs/words";
import type { FolderSidebarActions } from "@/folders-view/model/actions";
import type { FolderTree, FolderTreeFolderNode } from "@/folders-view/model/rows";
import { findTidyCandidates, type TidyPlan } from "@/folders-view/model/tidy";
import { readTreeState, type ThreadRef, type TreeState } from "@/folders-view/model/tree-wire";
import type { SidebarWorkspaceEntry } from "@/hooks/sidebar-workspaces-view-model";
import { canCreateWorktreeForProjectKind } from "@/projects/host-projects";
import { useHostFeature } from "@/runtime/host-features";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useThreadFoldersSupported } from "@/sidebar-folders/actions";
import { useSidebarFolderStore } from "@/sidebar-folders/store";
import { commitSidebarPatch } from "@/sidebar-state/local";
import { useActiveWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import { useSessionStore } from "@/stores/session-store";
import { useWorkspace } from "@/stores/session-store-hooks";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";
import { buildNewWorkspaceRoute } from "@/utils/host-routes";
import type { FolderSidebarThread } from "../state/folder-view-threads";
import { isDaemonFullyLoaded } from "../state/fully-loaded";
import { waitForSidebarSynced } from "../state/sidebar-acknowledgement";
import { keepTidyUndo } from "../state/tidy-undo-store";
import { isFolderSetupInFlight } from "../state/use-folder-setup";
import {
  FolderDialogHost,
  PausedEditsLine,
  showMoveUndo,
  TidyDoneToast,
  tidyReportLines,
  useTidyKept,
} from "./folder-dialog-host";
import {
  folderRequestHandlers,
  useFolderSidebarRequest,
  useTidyNoticeDismissal,
} from "./folder-requests";
import { MoveThreadButton } from "./move-thread-button";
import {
  commitTidyPatches,
  finishTidy,
  TIDY_UNDO_MS,
  undoTidy,
  type TidyEffects,
} from "./tidy-run";
import { FOLDER_KEPT, TIDY_NAMES_FAILED } from "./words";

interface TidyReadiness {
  filtersActive: boolean;
  setupInFlight: boolean;
  /** Every daemon the sidebar has set up folders for. */
  setUp: readonly string[];
  online: ReadonlySet<string>;
  loaded: Readonly<Record<string, boolean>>;
}

/** Tidy decides from whole lists only: no filter, no set-up waiting, every set-up daemon loaded. */
export function isTidyReady(input: TidyReadiness): boolean {
  if (input.filtersActive || input.setupInFlight) return false;
  return input.setUp.every((id) => input.online.has(id) && input.loaded[id] === true);
}

function readLoaded(state: ReturnType<typeof useSessionStore.getState>) {
  return Object.fromEntries(
    Object.entries(state.sessions).map(([serverId, session]) => [
      serverId,
      isDaemonFullyLoaded(session),
    ]),
  );
}

function readOnlineKey(): string {
  const runtime = getHostRuntimeStore();
  const online: string[] = [];
  for (const { serverId } of runtime.getHosts()) {
    if (runtime.getSnapshot(serverId)?.connectionStatus === "online") online.push(serverId);
  }
  return online.sort().join("\n");
}

function subscribeRuntime(notify: () => void): () => void {
  return getHostRuntimeStore().subscribeAll(notify);
}

function useTidyReady(setupInFlight: boolean): boolean {
  const filtersActive = useSidebarViewStore(
    (state) =>
      state.hostFilters.length > 0 ||
      state.projectFilters.length > 0 ||
      state.labelFilter.labels.length > 0,
  );
  const setUp = useSidebarFolderStore(useShallow((state) => Object.keys(state.treeSetup ?? {})));
  const loaded = useSessionStore(useShallow(readLoaded));
  const onlineKey = useSyncExternalStore(subscribeRuntime, readOnlineKey, readOnlineKey);
  return useMemo(
    () =>
      isTidyReady({
        filtersActive,
        setupInFlight,
        setUp,
        online: new Set(onlineKey === "" ? [] : onlineKey.split("\n")),
        loaded,
      }),
    [filtersActive, loaded, onlineKey, setUp, setupInFlight],
  );
}

/** The sidebar's New > Thread: the start sheet as the existing New control opens it, in a folder. */
function useStartThreadInFolder(onBeforeNavigate?: () => void) {
  const selection = useActiveWorkspaceSelection();
  const serverId = selection?.serverId ?? null;
  const workspace = useWorkspace(serverId, selection?.workspaceId ?? null);
  const multiplicity = useHostFeature(serverId, "workspaceMultiplicity");
  const useWorkspaceContext = Boolean(
    workspace && (multiplicity || canCreateWorktreeForProjectKind(workspace.projectKind)),
  );
  return useCallback(
    (parentId: string | null) => {
      onBeforeNavigate?.();
      const folder = parentId === null ? {} : { folderId: parentId };
      if (!serverId) {
        router.push(buildNewWorkspaceRoute(folder));
        return;
      }
      router.push(
        buildNewWorkspaceRoute(
          workspace && useWorkspaceContext
            ? {
                serverId,
                sourceDirectory: workspace.projectRootPath,
                projectId: workspace.projectId,
                ...folder,
              }
            : { serverId, ...folder },
        ),
      );
    },
    [onBeforeNavigate, serverId, useWorkspaceContext, workspace],
  );
}

/** One entry for each daemon and directory among the Spaces, by label. */
export function placeDirectories(
  entries: ReadonlyMap<string, SidebarWorkspaceEntry>,
): PlaceDirectory[] {
  const byKey = new Map<string, PlaceDirectory>();
  for (const entry of entries.values()) {
    const key = JSON.stringify([entry.serverId, entry.workspaceDirectory]);
    if (byKey.has(key)) continue;
    byKey.set(key, {
      serverId: entry.serverId,
      path: entry.workspaceDirectory,
      label: entry.workspaceDirectoryLabel,
    });
  }
  return [...byKey.values()].sort((left, right) => left.label.localeCompare(right.label));
}

/** A thread's daemon is not connected, so its title cannot be written now. */
export class ThreadDaemonOfflineError extends Error {
  readonly serverId: string;

  constructor(serverId: string) {
    super(`The daemon ${serverId} is not online.`);
    this.name = "ThreadDaemonOfflineError";
    this.serverId = serverId;
  }
}

const liveTidyEffects: TidyEffects = {
  commit: (patch) => commitSidebarPatch(patch),
  async setTitle(thread, title) {
    const snapshot = getHostRuntimeStore().getSnapshot(thread.serverId);
    if (snapshot?.connectionStatus !== "online" || !snapshot.client) {
      throw new ThreadDaemonOfflineError(thread.serverId);
    }
    await snapshot.client.updateAgent(thread.threadId, { name: title });
  },
};

function newEditId(): string {
  return typeof globalThis.crypto?.randomUUID === "function"
    ? globalThis.crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function currentTitle(thread: ThreadRef): string | null {
  const agent = useSessionStore.getState().sessions[thread.serverId]?.agents.get(thread.threadId);
  return agent?.title ?? null;
}

function isStoredFolder(folderId: string): boolean {
  return useSidebarFolderStore.getState().treeFolders?.[folderId] !== undefined;
}

/**
 * Applies a tidy and offers Undo for 30 seconds. Titles wait for the Host's answer and are written
 * only for the folds it took: a fold it refused keeps its folder and renames nothing, and is
 * reported as kept, not as an error. The record kept on the device holds the taken folds.
 */
async function runTidy(plan: TidyPlan, toast: ToastApi): Promise<void> {
  const shownAt = Date.now();
  const latest = { undo: plan.undo, undone: false };
  const answer = plan.patches.length > 0 ? waitForSidebarSynced() : null;
  try {
    commitTidyPatches(plan.patches, liveTidyEffects.commit);
  } catch (error) {
    answer?.stop();
    console.error("[FolderSidebar] tidy failed", error);
    toast.error(FOLDER_SAVE_FAILED);
    return;
  }
  if (plan.undo.folders.length === 0 && plan.titles.length === 0) {
    answer?.stop();
    return;
  }
  keepTidyUndo(plan.undo);
  useTidyKept.setState({ at: plan.undo.at, kept: 0, namesFailed: false });

  let dismiss = () => {};
  async function onUndo(): Promise<void> {
    latest.undone = true;
    dismiss();
    try {
      const undone = await undoTidy({
        state: readTreeState(useSidebarFolderStore.getState()),
        undo: latest.undo,
        currentTitle,
        editId: newEditId(),
        effects: liveTidyEffects,
      });
      keepTidyUndo(null);
      if (undone.titleFailures.length > 0) toast.error(TIDY_NAMES_FAILED);
    } catch (error) {
      console.error("[FolderSidebar] tidy undo failed", error);
      toast.error(MOVE_UNDO_FAILED);
    }
  }
  function pressUndo(): void {
    void onUndo();
  }
  dismiss = toast.show(createElement(TidyDoneToast, { at: plan.undo.at, onUndo: pressUndo }), {
    durationMs: TIDY_UNDO_MS,
  });

  const outcome = await finishTidy(
    plan,
    {
      answered: answer?.acknowledged ?? Promise.resolve(),
      isStored: isStoredFolder,
      stillWanted: () => !latest.undone,
    },
    liveTidyEffects.setTitle,
  );
  if (latest.undone) return;
  latest.undo = outcome.undo;
  keepTidyUndo(outcome.undo);
  const namesFailed = outcome.titleFailures.length > 0;
  if (outcome.kept === 0 && !namesFailed) return;
  if (Date.now() - shownAt < TIDY_UNDO_MS) {
    useTidyKept.setState({ at: plan.undo.at, kept: outcome.kept, namesFailed });
    return;
  }
  const report = tidyReportLines(outcome.kept, namesFailed);
  if (report === null) return;
  if (namesFailed) toast.error(report);
  else toast.show(report);
}

/** A removal is only sent: the Host keeps a folder that changed. Say so once it has answered. */
function removeAndReport(
  actions: FolderSidebarActions,
  folderId: string,
  toast: ToastApi,
): boolean {
  const answer = waitForSidebarSynced();
  const sent = actions.removeFolder(folderId);
  if (!sent) {
    answer.stop();
    return false;
  }
  void answer.acknowledged.then(() => {
    if (isStoredFolder(folderId)) toast.show(FOLDER_KEPT);
    return undefined;
  });
  return true;
}

interface FolderSidebarControlsInput {
  treeState: TreeState;
  tree: FolderTree<FolderSidebarThread>;
  actions: FolderSidebarActions;
  workspaceEntries: ReadonlyMap<string, SidebarWorkspaceEntry>;
  setupInFlight: boolean;
  onBeforeNavigate?: () => void;
}

export interface FolderSidebarControls {
  renderFolderMenu: (node: FolderTreeFolderNode<FolderSidebarThread>) => ReactNode;
  renderNewButton: (parentId: string | null) => ReactNode;
  renderThreadMenu: (thread: FolderSidebarThread, title: string) => ReactNode;
  /** The tidy notice and the paused-edits line, drawn under the top New button. */
  notices: ReactNode;
  dialogs: ReactNode;
}

/** Turns the dialog parts' callbacks into the sidebar's dialogs, toasts and writes. */
export function useFolderSidebarControls({
  treeState,
  tree,
  actions,
  workspaceEntries,
  setupInFlight,
  onBeforeNavigate,
}: FolderSidebarControlsInput): FolderSidebarControls {
  const toast = useToast();
  const request = useFolderSidebarRequest((state) => state.request);
  const open = useFolderSidebarRequest((state) => state.open);
  const close = useFolderSidebarRequest((state) => state.close);
  const startThread = useStartThreadInFolder(onBeforeNavigate);
  const handlers = useMemo(() => folderRequestHandlers({ open, startThread }), [open, startThread]);
  const threadFoldersSupported = useThreadFoldersSupported();
  const tidyReady = useTidyReady(setupInFlight);
  const dismissed = useTidyNoticeDismissal((state) => state.dismissed);
  const dismissTidy = useTidyNoticeDismissal((state) => state.dismiss);
  const tidyCount = useMemo(
    () =>
      tidyReady && !dismissed
        ? findTidyCandidates(tree, treeState, { complete: tidyReady }).length
        : 0,
    [dismissed, tidyReady, tree, treeState],
  );

  const onFailed = useCallback(() => {
    // While a set-up waits for the Host, edits wait too; the paused line says why.
    if (isFolderSetupInFlight()) return;
    toast.error(FOLDER_SAVE_FAILED);
  }, [toast]);
  const menuActions = useMemo<FolderSidebarActions>(
    () => ({
      ...actions,
      removeFolder: (folderId) => removeAndReport(actions, folderId, toast),
    }),
    [actions, toast],
  );
  const onMoved = useCallback(
    (result: { undo: () => Promise<boolean> }) => showMoveUndo(toast, result),
    [toast],
  );
  const onTidyApply = useCallback(
    (plan: TidyPlan) => {
      void runTidy(plan, toast);
    },
    [toast],
  );
  const directories = useMemo(() => placeDirectories(workspaceEntries), [workspaceEntries]);

  const renderFolderMenu = useCallback(
    (node: FolderTreeFolderNode<FolderSidebarThread>) => (
      <FolderMenu
        node={node}
        hasPlace={treeState.folderPlaces[node.folder.id] !== undefined}
        actions={menuActions}
        onRequest={handlers.onMenuRequest}
        onFailed={onFailed}
      />
    ),
    [handlers, menuActions, onFailed, treeState.folderPlaces],
  );
  const renderNewButton = useCallback(
    (parentId: string | null) => <NewButton parentId={parentId} onNew={handlers.onNew} />,
    [handlers],
  );
  const renderThreadMenu = useCallback(
    (thread: FolderSidebarThread, title: string) =>
      threadFoldersSupported && !thread.archived ? (
        <MoveThreadButton
          serverId={thread.serverId}
          threadId={thread.id}
          title={title}
          onMove={handlers.onMoveThread}
        />
      ) : null,
    [handlers, threadFoldersSupported],
  );
  const notices = useMemo(
    () => (
      <>
        {tidyCount > 0 ? (
          <View style={styles.notice}>
            <TidyNotice count={tidyCount} onTidy={handlers.onTidy} onDismiss={dismissTidy} />
          </View>
        ) : null}
        {setupInFlight ? <PausedEditsLine /> : null}
      </>
    ),
    [dismissTidy, handlers, setupInFlight, tidyCount],
  );
  const dialogs = (
    <FolderDialogHost
      request={request}
      treeState={treeState}
      tree={tree}
      actions={actions}
      directories={directories}
      threadMovesOffered={threadFoldersSupported}
      tidyReady={tidyReady}
      onClose={close}
      onFailed={onFailed}
      onMoved={onMoved}
      onTidyApply={onTidyApply}
    />
  );
  return { renderFolderMenu, renderNewButton, renderThreadMenu, notices, dialogs };
}

const styles = StyleSheet.create((theme) => ({
  // The same inset as the paused-edits line, so the header's lines start together.
  notice: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[1],
  },
}));
