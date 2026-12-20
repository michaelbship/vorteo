import type {
  CreateAgentRequestOptions,
  CreateWorkspaceRequestOptions,
} from "@getpaseo/client/internal/daemon-client";
import { resolveForwardedFolder } from "@getpaseo/protocol/sidebar-folders";
import type { SidebarFolderPlace } from "@getpaseo/protocol/sidebar-state";
import type { StartFromFolder } from "@/folders-view/dialogs/start-from-folder";
import type { SidebarStructure } from "@/folders-view/model/structure";
import type { TreeState } from "@/folders-view/model/tree-wire";

/**
 * The tree folder a start sheet was opened for, followed through removed folders' forwards, when
 * folder mode holds: the folder sidebar is drawn, the folder exists, and the sidebar's Host files
 * threads. Null otherwise, and the sheet behaves as before.
 */
export function folderStartFolder(input: {
  structure: SidebarStructure;
  folderId: string | undefined;
  tree: Pick<TreeState, "treeFolders" | "folderForward">;
  threadFoldersSupported: boolean;
}): string | null {
  const { structure, folderId, tree, threadFoldersSupported } = input;
  if (structure !== "folders" || !threadFoldersSupported || !folderId) return null;
  return resolveForwardedFolder(tree.treeFolders, tree.folderForward, folderId);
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
  | { route: "existing-workspace"; labels: Record<string, string> };

/**
 * How the start sheet creates what it sends. In folder mode a thread is filed by its label, so the
 * sheet never places a workspace in a folder itself. A terminal makes no thread and is sent as
 * before. A daemon without workspace multiplicity creates a worktree, which has its own record.
 */
export function planFolderStart(input: {
  start: StartFromFolder | null;
  launch: FolderStartLaunch;
  createsWorktree: boolean;
  /** The directory the sheet has selected; used when the folder resolves no place. */
  sheetDirectory: string;
  draftId: string;
}): FolderStartRequest {
  const { start, launch } = input;
  if (start === null || launch === "terminal") return { route: "today" };
  if (launch === "related") return { route: "existing-workspace", labels: start.labels };
  if (input.createsWorktree) return { route: "create-workspace", labels: start.labels };
  return {
    route: "create-agent",
    cwd: start.place.place?.path ?? input.sheetDirectory,
    labels: start.labels,
    reuseDirectoryRecord: start.reuseDirectoryRecord,
    idempotencyKey: `${input.draftId}:thread`,
    withPrompt: launch === "chat",
  };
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

/**
 * The owner's pick in the sheet, as the resolver's `picked`: only on the daemon it was made on. A
 * pick never carries to another daemon the sheet is switched to.
 */
export function sheetPickedPlace(input: {
  pickedOn: string | null;
  serverId: string;
  selectedSourceDirectory: string | null;
}): SidebarFolderPlace | null {
  const { pickedOn, serverId, selectedSourceDirectory } = input;
  if (pickedOn !== serverId || !selectedSourceDirectory) return null;
  return { serverId, path: selectedSourceDirectory };
}
