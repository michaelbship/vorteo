import {
  THREAD_FOLDER_ID_LABEL,
  THREAD_FOLDER_ID_MAX_LENGTH,
  getThreadFolderId,
} from "@getpaseo/protocol/agent-labels";
import { resolveThreadTreeFolder } from "@getpaseo/protocol/sidebar-tree";

/** The parts of a thread that decide where it shows. */
export interface ShownThread {
  serverId: string;
  labels?: Readonly<Record<string, unknown>> | null;
  /** The thread's Space and Project, for the folders the folder sidebar's set-up made for them. */
  spaceId?: string | null;
  projectKey?: string | null;
}

/** The parts of a thread that filing reads. */
export interface FiledThread extends ShownThread {
  id: string;
}

type Folders = Readonly<Record<string, unknown>>;
type FolderForward = Readonly<Record<string, string | null>> | undefined;

/**
 * The folder a thread shows in, by the protocol's one filing rule: the folder its label names,
 * else the one made for its Space, else the one made for its Project, each followed through the
 * forwards removed folders leave. Null is the top. An empty label is the owner's choice of the
 * top and ends the search; a label nobody knows does not.
 *
 * Pass the folder sidebar's `treeFolders` only, never today's scoped folders or a merge of the
 * two: a thread placed in a folder that sidebar does not draw would vanish from its list.
 */
export function threadFolderOf(
  thread: ShownThread,
  treeFolders: Folders,
  folderForward: FolderForward,
): string | null {
  return resolveThreadTreeFolder({
    labels: thread.labels ? { ...thread.labels } : thread.labels,
    serverId: thread.serverId,
    spaceId: thread.spaceId,
    projectKey: thread.projectKey,
    treeFolders,
    folderForward,
  });
}

/**
 * Threads by the folder they show in, in the order given. The `null` entry is the top. As with
 * `threadFolderOf`, `treeFolders` is the folder sidebar's tree only.
 */
export function groupThreadsByFolder<T extends ShownThread>(
  threads: readonly T[],
  treeFolders: Folders,
  folderForward: FolderForward,
): Map<string | null, T[]> {
  const groups = new Map<string | null, T[]>();
  for (const thread of threads) {
    const folderId = threadFolderOf(thread, treeFolders, folderForward);
    const group = groups.get(folderId);
    if (group) group.push(thread);
    else groups.set(folderId, [thread]);
  }
  return groups;
}

/** Whether the label already puts the thread where it is being moved. No label is not "the top". */
function labelAlreadySays(labels: ShownThread["labels"], folderId: string | null): boolean {
  if (folderId !== null) return getThreadFolderId(labels) === folderId;
  const label = labels?.[THREAD_FOLDER_ID_LABEL];
  return typeof label === "string" && label.trim() === "";
}

/** The one write that files a thread. It goes to the daemon that runs the thread. */
export interface ThreadFilingPlan {
  serverId: string;
  agentId: string;
  labels: Record<string, string>;
}

/**
 * What to write to move a thread to a folder, or to the top with `folderId: null`. Null when
 * nothing may or need be written: the feature is off, the folder is not one the app knows, or
 * the thread's label already says so. Labels merge by key and keep an empty value, so the top
 * is written as an empty label. A thread with no label is not yet at the top by choice: the
 * folder sidebar shows it in its Space's folder, so moving it to the top writes the empty label.
 */
export function fileThreadPlan(input: {
  /** The sidebar's daemon advertises `threadFolders`. */
  supported: boolean;
  thread: FiledThread;
  folderId: string | null;
  /** The folders a thread may be moved into. */
  folders: Folders;
}): ThreadFilingPlan | null {
  const { thread, folderId } = input;
  if (!input.supported || thread.serverId.length === 0 || thread.id.length === 0) return null;
  if (folderId !== null) {
    if (folderId.length > THREAD_FOLDER_ID_MAX_LENGTH || folderId.trim() !== folderId) return null;
    if (!Object.hasOwn(input.folders, folderId)) return null;
  }
  if (labelAlreadySays(thread.labels, folderId)) return null;
  return {
    serverId: thread.serverId,
    agentId: thread.id,
    labels: { [THREAD_FOLDER_ID_LABEL]: folderId ?? "" },
  };
}
