import { useCallback } from "react";
import { create } from "zustand";
import { isSameSidebarFolderScope, sidebarThreadEntry } from "@getpaseo/protocol/sidebar-folders";
import {
  SidebarStartingPlaceSchema,
  type SidebarFolderScope,
} from "@getpaseo/protocol/sidebar-state";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { commitSidebarPatch } from "@/sidebar-state/local";
import { useSidebarSyncStatus } from "@/sidebar-state/use-sidebar-sync";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";
import { useSidebarOrderStore } from "@/stores/sidebar-order-store";
import { useSidebarFolderStore } from "./store";
import { forgetThreadPatch } from "@/folders-view/model/actions";
import { isUsableStartPath } from "./start-place";
import { fileThreadPlan, type FiledThread, type ThreadFilingPlan } from "./thread-filing";
import {
  createSidebarFolderPatch,
  moveSidebarEntryPatch,
  reorderSidebarRowsPatch,
  type SidebarTreeRow,
} from "./tree";

export function useSidebarFoldersSupported(): boolean {
  return useSidebarSyncStatus((state) => state.foldersSupported);
}

/** The scope's full flat order, which every folder move rewrites for older clients. */
function scopeKeys(scope: SidebarFolderScope): string[] {
  const order = useSidebarOrderStore.getState();
  if (scope.kind === "root") return order.projectOrder;
  return order.workspaceOrderByProject[scope.projectKey] ?? [];
}

function createFolderId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function createSidebarFolder(input: {
  scope: SidebarFolderScope;
  parentId: string | null;
  name: string;
}): void {
  commitSidebarPatch(
    createSidebarFolderPatch({
      state: useSidebarFolderStore.getState(),
      scope: input.scope,
      parentId: input.parentId,
      folder: {
        id: createFolderId(),
        name: input.name.trim(),
        createdAt: new Date().toISOString(),
      },
      keys: scopeKeys(input.scope),
    }),
  );
}

export function renameSidebarFolder(folderId: string, name: string): void {
  const folder = useSidebarFolderStore.getState().sidebarFolders[folderId];
  if (!folder) return;
  commitSidebarPatch({ sidebarFolders: { [folderId]: { ...folder, name: name.trim() } } });
}

/** Contents move up to the parent folder; nothing is archived or touched on disk. */
export function removeSidebarFolder(folderId: string): void {
  commitSidebarPatch({ sidebarFolders: { [folderId]: null } });
}

export function toggleSidebarFolderCollapsed(folderId: string): void {
  const collapsed = useSidebarFolderStore.getState().collapsedFolders[folderId] === true;
  commitSidebarPatch({ collapsedFolders: { [folderId]: !collapsed } });
}

export function moveSidebarEntry(input: {
  scope: SidebarFolderScope;
  entry: string;
  targetFolderId: string | null;
}): void {
  const patch = moveSidebarEntryPatch({
    state: useSidebarFolderStore.getState(),
    scope: input.scope,
    entry: input.entry,
    targetFolderId: input.targetFolderId,
    before: null,
    keys: scopeKeys(input.scope),
  });
  if (patch) commitSidebarPatch(patch);
}

/** The folder may be deleted or the selected project changed while creation is open. */
export function placeCreatedWorkspaceInFolder(input: {
  folderId: string;
  projectKey: string;
  workspaceKey: string;
}): void {
  const folder = useSidebarFolderStore.getState().sidebarFolders[input.folderId];
  if (folder?.scope.kind !== "project" || folder.scope.projectKey !== input.projectKey) return;
  moveSidebarEntry({ scope: folder.scope, entry: input.workspaceKey, targetFolderId: folder.id });
}

/** Places an entry where a sidebar drop resolved it, keeping siblings a filter hides in order. */
export function placeSidebarEntry(input: {
  scope: SidebarFolderScope;
  entry: string;
  targetFolderId: string | null;
  before: string | null;
  after: string | null;
  keys: readonly string[];
  useDisplayOrder?: boolean;
}): void {
  const patch = moveSidebarEntryPatch({
    state: useSidebarFolderStore.getState(),
    scope: input.scope,
    displayOrder: input.useDisplayOrder ? input.keys : undefined,
    entry: input.entry,
    targetFolderId: input.targetFolderId,
    before: input.before,
    after: input.after,
    keys: [...new Set([...scopeKeys(input.scope), ...input.keys])],
  });
  if (!patch) return;
  commitSidebarPatch(patch);
  useSidebarViewStore.getState().setWorkspaceSort("manual");
}

export function reorderSidebarRows<T>(input: {
  scope: SidebarFolderScope;
  rows: readonly SidebarTreeRow<T>[];
  movedKey: string;
  keys: readonly string[];
  useDisplayOrder?: boolean;
}): void {
  const patch = reorderSidebarRowsPatch({
    state: useSidebarFolderStore.getState(),
    scope: input.scope,
    displayOrder: input.useDisplayOrder ? input.keys : undefined,
    rows: input.rows,
    movedKey: input.movedKey,
    keys: [...new Set([...scopeKeys(input.scope), ...input.keys])],
  });
  if (!patch) return;
  commitSidebarPatch(patch);
  useSidebarViewStore.getState().setWorkspaceSort("manual");
}

export type SidebarFolderDialogRequest =
  | { kind: "create"; scope: SidebarFolderScope; parentId: string | null }
  | { kind: "rename"; folderId: string }
  | { kind: "move"; scope: SidebarFolderScope; entry: string; title: string };

export const useSidebarFolderDialog = create<{
  request: SidebarFolderDialogRequest | null;
  open: (request: SidebarFolderDialogRequest) => void;
  close: () => void;
}>((set) => ({
  request: null,
  open: (request) => set({ request }),
  close: () => set({ request: null }),
}));

/** Opens New folder for a scope, or returns null when the sidebar host cannot store folders. */
export function useCreateSidebarFolderAction(
  scope: SidebarFolderScope,
  parentId: string | null,
): (() => void) | null {
  const supported = useSidebarFoldersSupported();
  const open = useCallback(
    () => useSidebarFolderDialog.getState().open({ kind: "create", scope, parentId }),
    [scope, parentId],
  );
  return supported ? open : null;
}

/** Opens Move to folder, or returns null when the scope has no folder to move into. */
export function useMoveToSidebarFolderAction(input: {
  scope: SidebarFolderScope;
  entry: string;
  title: string;
}): (() => void) | null {
  const { scope, entry, title } = input;
  const supported = useSidebarFoldersSupported();
  const hasFolders = useSidebarFolderStore((state) =>
    Object.values(state.sidebarFolders).some((folder) =>
      isSameSidebarFolderScope(folder.scope, scope),
    ),
  );
  const open = useCallback(
    () => useSidebarFolderDialog.getState().open({ kind: "move", scope, entry, title }),
    [scope, entry, title],
  );
  return supported && hasFolders ? open : null;
}

/**
 * Whether threads can be filed now: the sidebar authority advertises it, and its own state has
 * arrived. Until then the cache may hold another session's folders, and no edit would be queued.
 * Off, the actions below do nothing.
 */
export function useThreadFoldersSupported(): boolean {
  return useSidebarSyncStatus((state) => state.threadFoldersSupported && state.hostSnapshotApplied);
}

function threadFoldersSupported(): boolean {
  const status = useSidebarSyncStatus.getState();
  return status.threadFoldersSupported && status.hostSnapshotApplied;
}

/** Whether the sidebar authority stores the spot of a thread the owner drags. */
export function threadSpotsSupported(): boolean {
  return (
    threadFoldersSupported() && useSidebarSyncStatus.getState().threadSpotSupport === "supported"
  );
}

/**
 * The folders a thread may be moved into: the folder sidebar's tree
 * once it exists, because that sidebar draws no other folder, and until then today's folders,
 * whose ids the tree's set-up keeps.
 */
function targetFolders(): Record<string, unknown> {
  const { sidebarFolders, treeFolders } = useSidebarFolderStore.getState();
  return treeFolders ?? sidebarFolders;
}

/** The daemon that runs a thread cannot be reached, so its folder label was not written. */
export class ThreadHostDisconnectedError extends Error {
  constructor(readonly serverId: string) {
    super("The thread's host is disconnected");
    this.name = "ThreadHostDisconnectedError";
  }
}

export interface ThreadFilingPorts {
  writeLabels(plan: ThreadFilingPlan): Promise<void>;
}

const threadFilingPorts: ThreadFilingPorts = {
  writeLabels: async (plan) => {
    const snapshot = getHostRuntimeStore().getSnapshot(plan.serverId);
    if (!snapshot?.client || snapshot.connectionStatus !== "online")
      throw new ThreadHostDisconnectedError(plan.serverId);
    await snapshot.client.updateAgent(plan.agentId, { labels: plan.labels });
  },
};

// KNOWN-LIMITATION(folder-label-unreserved-on-older-daemon): a daemon without `threadFolders`
// keeps the label but does not reserve it, so an agent or a command-line client on that daemon
// can also write it; accepted because a folder grants nothing and only says where a thread is
// listed, and refusing the owner's move would leave every thread on a not-yet-updated daemon
// unmovable; to close: update that daemon, which then reserves the label.
/**
 * Moves a thread to a folder, or to the top with `folderId: null`, by writing its folder label
 * on the daemon that runs it. Returns null when nothing is written: the feature is off on the
 * sidebar authority, the folder is not one a thread can be moved into, or the thread is there
 * already. The thread's own daemon may be older: every daemon keeps labels.
 */
export function fileThreadInFolder(
  input: { thread: FiledThread; folderId: string | null },
  ports: ThreadFilingPorts = threadFilingPorts,
): Promise<void> | null {
  const plan = fileThreadPlan({
    supported: threadFoldersSupported(),
    thread: input.thread,
    folderId: input.folderId,
    folders: targetFolders(),
  });
  return plan ? ports.writeLabels(plan) : null;
}

/**
 * Sets where a daemon's new threads start when no folder says otherwise, or clears it with
 * `path: null`. Returns null when nothing is written: the feature is off or the value is not valid.
 */
export function setStartingPlace(serverId: string, path: string | null): true | null {
  if (!threadFoldersSupported()) return null;
  if (serverId.trim().length === 0 || serverId.length > 200) return null;
  if (path !== null && !isUsableStartPath(path)) return null;
  const parsed = SidebarStartingPlaceSchema.nullable().safeParse(path === null ? null : { path });
  if (!parsed.success) return null;
  commitSidebarPatch({ startingPlaces: { [serverId]: parsed.data } });
  return true;
}

// KNOWN-LIMITATION(archived-thread-entry-kept): only the owner's archive through
// `useArchiveAgent` drops the entry, and only the archived thread's own. A thread archived by an
// agent, by the Host's own rules, from another app, with its parent, or through the subagent
// paths (`use-archive-finished`, `archive-subagent`, the session context's `_archiveAgent`) keeps
// its saved entry; accepted because a stale entry only makes the Host keep a folder that tidy
// would fold, the safe direction, and a subagent under its starter rarely has an entry of its
// own; to close: drop the entry where the Host archives.
/**
 * Deletes an archived thread's saved position from every folder sidebar order, so it no longer
 * counts as something its folder holds. Returns null when nothing is written: the feature is off,
 * or `forgetThreadPatch` has nothing to drop. Call it only after the archive succeeded.
 */
export function forgetArchivedThread(thread: { serverId: string; threadId: string }): true | null {
  if (!threadFoldersSupported()) return null;
  const entry = sidebarThreadEntry(thread.serverId, thread.threadId);
  const { treeOrder = {}, treeSpots = {} } = useSidebarFolderStore.getState();
  const patch = forgetThreadPatch({ treeOrder, treeSpots }, entry);
  if (patch === null) return null;
  commitSidebarPatch(patch);
  return true;
}
