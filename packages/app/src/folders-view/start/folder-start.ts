import type {
  CreateAgentRequestOptions,
  CreateWorkspaceRequestOptions,
} from "@getpaseo/client/internal/daemon-client";
import { resolveForwardedFolder } from "@getpaseo/protocol/sidebar-folders";
import type { SidebarFolderPlace } from "@getpaseo/protocol/sidebar-state";
import type { StartFromFolder } from "@/folders-view/dialogs/start-from-folder";
import type { SidebarStructure } from "@/folders-view/model/structure";
import type { TreeState } from "@/folders-view/model/tree-wire";

/** The tree folder a folder-mode sheet files its thread in; null files it at the top level. */
export interface FolderStartTarget {
  folderId: string | null;
  /** The folder the sheet was opened for was removed; its forward decides where the thread goes. */
  removed: boolean;
}

/**
 * The tree folder a start sheet was opened for, followed through removed folders' forwards, when
 * folder mode holds: the folder sidebar is drawn, the sidebar's Host files threads, and the folder
 * exists or was removed (a forward that ends at the top files at the top). Null otherwise: an id the
 * tree never knew is not folder mode, and the sheet behaves as before.
 */
export function folderStartFolder(input: {
  structure: SidebarStructure;
  folderId: string | undefined;
  tree: Pick<TreeState, "treeFolders" | "folderForward">;
  threadFoldersSupported: boolean;
}): FolderStartTarget | null {
  const { structure, folderId, tree, threadFoldersSupported } = input;
  if (structure !== "folders" || !threadFoldersSupported || !folderId) return null;
  const resolved = resolveForwardedFolder(tree.treeFolders, tree.folderForward, folderId);
  if (resolved !== null) return { folderId: resolved, removed: resolved !== folderId };
  return Object.hasOwn(tree.folderForward, folderId) ? { folderId: null, removed: true } : null;
}

/** What the sheet is sending: a thread with a prompt or without, a terminal, or into a Space. */
export type FolderStartLaunch = "chat" | "empty" | "terminal" | "related";

export type FolderStartRequest =
  /** As before folders: nothing is labelled. */
  | { route: "today" }
  /** A thread in the place's live workspace, or a new one there when none is live. */
  | {
      route: "create-agent";
      cwd: string;
      labels: Record<string, string>;
      reuseDirectoryRecord: boolean;
      idempotencyKey: string;
      withPrompt: boolean;
    }
  /** A new worktree has its own workspace; its first thread carries the label. */
  | { route: "create-workspace"; labels: Record<string, string> }
  /** A thread sent into an existing Space carries the label. */
  | { route: "existing-workspace"; labels: Record<string, string> }
  /** Folder mode resolved no place and the sheet has no directory: nothing is sent. */
  | { route: "needs-directory" }
  /** The sheet opened in folder mode and folder mode is gone: nothing is sent unfiled. */
  | { route: "folder-mode-lost" }
  /**
   * The sidebar still has edits to send, perhaps the folder itself: a label must not name a
   * folder the Host has not stored yet, so nothing is sent until they are.
   */
  | { route: "folders-saving" };

/**
 * How the start sheet creates what it sends. In folder mode a thread is filed by its label, so the
 * sheet never places a workspace in a folder itself. A terminal makes no thread and is sent as
 * before. A daemon without workspace multiplicity creates a worktree, which has its own record.
 * Each failed thread attempt gets its own key, so a create the Host can no longer revise does not
 * hold the next attempt.
 */
export function planFolderStart(input: {
  start: StartFromFolder | null;
  launch: FolderStartLaunch;
  createsWorktree: boolean;
  /** The directory the sheet has selected; used when the folder resolves no place. */
  sheetDirectory: string;
  /** The owner chose no project: with no place either, the thread starts in the node's home. */
  noProject?: boolean;
  draftId: string;
  /** How many thread attempts from this sheet have failed. */
  attempt?: number;
  /** The sheet opened in folder mode and folder mode no longer holds. */
  folderModeLost?: boolean;
  /** The thread's folder was made on this device and has not reached the Host yet. */
  sidebarSaving?: boolean;
}): FolderStartRequest {
  const { start, launch } = input;
  if (launch === "terminal") return { route: "today" };
  if (input.folderModeLost) return { route: "folder-mode-lost" };
  if (start === null) return { route: "today" };
  if (input.sidebarSaving) return { route: "folders-saving" };
  if (launch === "related") return { route: "existing-workspace", labels: start.labels };
  if (input.createsWorktree) return { route: "create-workspace", labels: start.labels };
  const cwd = start.place.place?.path ?? input.sheetDirectory;
  // A thread with neither a project nor a place gets its own record in the node's home folder.
  if (cwd.length === 0 && input.noProject) {
    return { route: "create-workspace", labels: start.labels };
  }
  if (cwd.length === 0) return { route: "needs-directory" };
  const attempt = input.attempt ?? 0;
  return {
    route: "create-agent",
    cwd,
    labels: start.labels,
    reuseDirectoryRecord: start.reuseDirectoryRecord,
    idempotencyKey:
      attempt === 0 ? `${input.draftId}:thread` : `${input.draftId}:thread:${attempt}`,
    withPrompt: launch === "chat",
  };
}

/** In folder mode the label files what is made; the sheet places a workspace only outside it. */
export function fileByLabel(request: FolderStartRequest): boolean {
  return request.route !== "today";
}

type WorkspaceAgent = NonNullable<CreateWorkspaceRequestOptions["agent"]>;
type ThreadRequest = Extract<FolderStartRequest, { route: "create-agent" }>;

/**
 * The create-agent request for a folder-mode thread, from the agent the sheet builds today: its
 * config, goal, attachments and message id stay; the directory, label and reuse choice are the
 * folder's. An empty send keeps no prompt.
 */
export function folderThreadOptions(
  agent: WorkspaceAgent,
  request: ThreadRequest,
): CreateAgentRequestOptions {
  const { initialPrompt, initialGoal, ...rest } = agent;
  return {
    ...rest,
    ...(request.withPrompt && initialPrompt !== undefined ? { initialPrompt } : {}),
    ...(request.withPrompt && initialGoal !== undefined ? { initialGoal } : {}),
    ...(agent.config ? { config: { ...agent.config, cwd: request.cwd } } : {}),
    cwd: request.cwd,
    labels: { ...agent.labels, ...request.labels },
    reuseDirectoryRecord: request.reuseDirectoryRecord,
    idempotencyKey: request.idempotencyKey,
  };
}

/** A worktree's first thread, labelled for its folder. */
export function labelledWorkspaceAgent(
  agent: WorkspaceAgent,
  labels: Record<string, string>,
): WorkspaceAgent {
  return { ...agent, labels: { ...agent.labels, ...labels } };
}

/** A project the owner picked in the sheet, on the daemon it was picked on. */
export interface SheetPick {
  serverId: string;
  viewKey: string;
}

/**
 * The owner's pick in the sheet, as the resolver's `picked`: only on the daemon it was made on, and
 * only while that project is the one selected, so a pick the picker refused never counts.
 */
export function sheetPickedPlace(input: {
  pick: SheetPick | null;
  serverId: string;
  selectedViewKey: string | null;
  selectedSourceDirectory: string | null;
}): SidebarFolderPlace | null {
  const { pick, serverId, selectedSourceDirectory } = input;
  if (pick === null || pick.serverId !== serverId || pick.viewKey !== input.selectedViewKey)
    return null;
  if (!selectedSourceDirectory) return null;
  return { serverId, path: selectedSourceDirectory };
}

/**
 * The labels a draft tab sends for its thread: the pending submission's while it lasts, else the
 * ones kept when it was consumed, so a retried create is still filed in its folder.
 */
export function retainedThreadLabels(
  pending: Record<string, string> | undefined,
  retained: Record<string, string> | undefined,
): Record<string, string> | undefined {
  return pending ?? retained;
}

/**
 * Where the sheet's composer browses files: the folder's place while the thread starts there, else
 * the project the sheet shows (also for a new worktree, which is made from that project).
 */
export function sheetComposerDirectory(input: {
  folderPlace: string | null;
  isolation: "local" | "worktree";
  multiplicity: boolean;
  selectedSourceDirectory: string | null;
}): string {
  const createsWorktree = !input.multiplicity || input.isolation === "worktree";
  if (!createsWorktree && input.folderPlace !== null) return input.folderPlace;
  return input.selectedSourceDirectory ?? "";
}
