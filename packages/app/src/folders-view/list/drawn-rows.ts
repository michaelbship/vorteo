import { shallow } from "zustand/shallow";
import { NO_OPEN_THREAD, type OpenThread } from "@/components/sidebar/thread-outline-model";
import type { DirectoryMarks } from "@/folders-view/model/directory-mark";
import type { FolderRollup } from "@/folders-view/model/rollup";
import type {
  FolderTreeThreadNode,
  FolderViewRow,
  FolderViewThreadRow,
} from "@/folders-view/model/rows";
import type { TreeFolder } from "@/folders-view/model/tree-wire";
import type {
  SidebarProjectEntry,
  SidebarWorkspaceEntry,
} from "@/hooks/sidebar-workspaces-view-model";
import type { ActiveWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import type { SidebarStatusKeyState } from "@/utils/sidebar-agent-state";
import type { FolderSidebarThread } from "../state/folder-view-threads";
import { createUnchangedKeeper } from "../state/keep-unchanged";

/** What a folder's menu depends on besides the folder itself. */
export interface FolderMenuFacts {
  hasPlace: boolean;
  /** Set for a Project's own folder. */
  project: SidebarProjectEntry | undefined;
  /** Set for a Space's own folder. */
  space: SidebarWorkspaceEntry | undefined;
}

export interface FolderMenuRow extends FolderMenuFacts {
  folder: TreeFolder;
  pinned: boolean;
  collapsed: boolean;
  /** Something is drawn under the folder, so it can fold. */
  hasChildren: boolean;
}

interface DrawnRow {
  key: string;
  /** Depth in the list, which a drop is judged by. */
  depth: number;
  /** Depth as drawn: one deeper under a focused folder's breadcrumb. */
  level: number;
  /** The place whose icon the row shows, or null for none. */
  placeKey: string | null;
  placeName: string;
}

export interface DrawnFolderRow extends DrawnRow, FolderMenuRow {
  kind: "folder";
  state: SidebarStatusKeyState | null;
  threadCount: number;
}

export interface DrawnThreadRow extends DrawnRow {
  kind: "thread";
  thread: FolderSidebarThread;
  workspace: SidebarWorkspaceEntry | undefined;
  projectKey: string | null;
  projectName: string;
  /** The thread on screen, where it changes how this row is drawn. */
  open: OpenThread;
  /** The owner's own spot holds the thread, so it can be sorted again. */
  placedByHand: boolean;
  /**
   * How a thread drawn with threads under it stands, or null for any other thread. The focused one
   * is the top of the list and stays open.
   */
  fold: "open" | "folded" | "focused" | null;
}

/** One row with everything it draws. Every field is compared, so a row is new only when it changed. */
export type DrawnFolderListRow = DrawnFolderRow | DrawnThreadRow;

export interface OpenThreadInList {
  selection: ActiveWorkspaceSelection | null;
  thread: OpenThread;
}

interface DrawFolderRowsInput {
  rows: readonly FolderViewRow<FolderSidebarThread>[];
  levelOffset: number;
  marks: DirectoryMarks;
  rollups: ReadonlyMap<string, FolderRollup<SidebarStatusKeyState>>;
  projectNames: ReadonlyMap<string, string>;
  workspaceBySpaceKey: ReadonlyMap<string, SidebarWorkspaceEntry>;
  open: OpenThreadInList;
  /** Helper outlines are offered, and each lights its own open helper. */
  outlines: boolean;
  folderMenuFacts: (folderId: string) => FolderMenuFacts;
  isPlacedByHand: (thread: FolderSidebarThread) => boolean;
  /** Threads folded over the threads under them, by row key. */
  foldedThreads: Readonly<Record<string, true>>;
  /** The thread the list is focused on, which is then its top. */
  focusedThread: FolderTreeThreadNode<FolderSidebarThread> | null;
}

function foldOf(
  { key, node }: FolderViewThreadRow<FolderSidebarThread>,
  { foldedThreads, focusedThread }: DrawFolderRowsInput,
): DrawnThreadRow["fold"] {
  if (node.helpers.length === 0) return null;
  if (key === focusedThread?.key) return "focused";
  return foldedThreads[key] === true ? "folded" : "open";
}

/** The open thread for the rows it changes: its own, those above it, and any that lists helpers. */
function openThreadOf(
  thread: FolderSidebarThread,
  { open: { selection, thread: open }, outlines }: DrawFolderRowsInput,
): OpenThread {
  const inOpenSpace =
    selection?.serverId === thread.serverId && selection.workspaceId === thread.workspaceId;
  if (!inOpenSpace) return NO_OPEN_THREAD;
  const drawsIt = outlines || open.agentId === thread.id || open.ancestorIds.has(thread.id);
  return drawsIt ? open : NO_OPEN_THREAD;
}

export function drawFolderRows(input: DrawFolderRowsInput): DrawnFolderListRow[] {
  const { marks, rollups, projectNames } = input;
  const nameOf = (key: string | null) => (key === null ? "" : (projectNames.get(key) ?? ""));
  return input.rows.map((row) => {
    const { key, depth } = row;
    const level = depth + input.levelOffset;
    if (row.kind === "folder") {
      const { folder, pinned, collapsed, children } = row.node;
      const placeKey = marks.folders.get(folder.id) ?? null;
      const rollup = rollups.get(folder.id);
      return {
        kind: "folder",
        key,
        depth,
        level,
        placeKey,
        placeName: nameOf(placeKey),
        folder,
        pinned,
        collapsed,
        hasChildren: children.length > 0,
        state: rollup?.state ?? null,
        threadCount: rollup?.threadCount ?? 0,
        ...input.folderMenuFacts(folder.id),
      };
    }
    const { thread } = row.node;
    const placeKey = marks.threads.has(key) ? thread.directoryKey : null;
    const workspace = input.workspaceBySpaceKey.get(`${thread.serverId}:${thread.spaceId}`);
    const projectKey = thread.projectKey ?? workspace?.projectViewKey ?? null;
    return {
      kind: "thread",
      key,
      depth,
      level,
      placeKey,
      placeName: nameOf(placeKey),
      thread,
      workspace,
      projectKey,
      projectName: nameOf(projectKey),
      open: openThreadOf(thread, input),
      placedByHand: input.isPlacedByHand(thread),
      fold: foldOf(row, input),
    };
  });
}

/** Every sidebar edit hands over all folders as new objects, so a folder is compared by its fields. */
function sameDrawnRow(previous: DrawnFolderListRow, next: DrawnFolderListRow): boolean {
  if (previous.kind !== "folder" || next.kind !== "folder") return shallow(previous, next);
  return (
    shallow(previous.folder, next.folder) && shallow(previous, { ...next, folder: previous.folder })
  );
}

export function createDrawnRowKeeper() {
  return createUnchangedKeeper<DrawnFolderListRow>({ keyOf: (row) => row.key, same: sameDrawnRow });
}
