import { THREAD_FOLDER_ID_LABEL } from "./agent-labels.js";
import {
  SIDEBAR_ROOT_CONTAINER,
  SidebarFolderPatchError,
  sidebarFolderEntry,
} from "./sidebar-folders.js";
import type {
  SidebarState,
  SidebarStatePatch,
  SidebarTreeFolder,
  SidebarTreeSetup,
} from "./sidebar-state.js";

/*
 * The folder sidebar keeps its own tree beside the scoped folders of the earlier sidebar. Tree
 * folders have no scope and hold threads. Both sidebars read the same threads, and the earlier
 * sidebar's records are never rewritten, so a Host that stops filing threads shows them as before.
 * A folder of each kind may share an id; places and forwards are keyed by that id for both.
 */

type TreeFolders = Record<string, SidebarTreeFolder>;

const FOLDER_ID_MAX_LENGTH = 200;

/** A short, stable stand-in for a key too long to be part of a folder id. */
function hashKey(key: string): string {
  let high = 0xdeadbeef;
  let low = 0x41c6ce57;
  for (let index = 0; index < key.length; index += 1) {
    const code = key.charCodeAt(index);
    high = Math.imul(high ^ code, 2654435761);
    low = Math.imul(low ^ code, 1597334677);
  }
  high = Math.imul(high ^ (high >>> 16), 2246822507) ^ Math.imul(low ^ (low >>> 13), 3266489909);
  low = Math.imul(low ^ (low >>> 16), 2246822507) ^ Math.imul(high ^ (high >>> 13), 3266489909);
  const hex = (value: number) => (value >>> 0).toString(16).padStart(8, "0");
  return `${hex(high)}${hex(low)}`;
}

function derivedFolderId(prefix: string, key: string): string {
  const id = `${prefix}${key}`;
  return id.length <= FOLDER_ID_MAX_LENGTH ? id : `${prefix}~${hashKey(key)}`;
}

/** The id of the tree folder the set-up makes for a workspace. Every device derives the same id. */
export function treeFolderIdForSpace(serverId: string, spaceId: string): string {
  return derivedFolderId("s:", `${serverId}:${spaceId}`);
}

/** The id of the tree folder the set-up makes for a project. */
export function treeFolderIdForProject(projectKey: string): string {
  return derivedFolderId("p:", projectKey);
}

type Followed = { kind: "folder"; id: string } | { kind: "top" } | { kind: "unknown" };

function followForward(
  folders: Readonly<Record<string, unknown>> | undefined,
  folderForward: Readonly<Record<string, string | null>> | undefined,
  folderId: string,
): Followed {
  const seen = new Set<string>();
  let current = folderId;
  while (!seen.has(current)) {
    if (folders && Object.hasOwn(folders, current)) return { kind: "folder", id: current };
    seen.add(current);
    if (!folderForward || !Object.hasOwn(folderForward, current)) return { kind: "unknown" };
    const next = folderForward[current];
    if (next === null || next === undefined) return { kind: "top" };
    current = next;
  }
  return { kind: "unknown" };
}

/**
 * Where a thread shows in the folder sidebar: the folder its label names, else the folder made
 * for its workspace, else the one made for its project, else the top level (`null`). Each is
 * followed through the forwards removed folders leave. A label that is present but empty, and a
 * folder forwarded to the top, are answers; an id nobody knows is not, and the next rule decides.
 */
export function resolveThreadTreeFolder(input: {
  labels: Record<string, unknown> | null | undefined;
  serverId: string;
  spaceId?: string | null;
  projectKey?: string | null;
  treeFolders: Readonly<Record<string, unknown>> | undefined;
  folderForward: Readonly<Record<string, string | null>> | undefined;
}): string | null {
  const candidates: string[] = [];
  const label = input.labels?.[THREAD_FOLDER_ID_LABEL];
  if (typeof label === "string") {
    if (label.trim() === "") return null;
    candidates.push(label.trim());
  }
  if (input.spaceId) candidates.push(treeFolderIdForSpace(input.serverId, input.spaceId));
  if (input.projectKey) candidates.push(treeFolderIdForProject(input.projectKey));
  for (const candidate of candidates) {
    const followed = followForward(input.treeFolders, input.folderForward, candidate);
    if (followed.kind === "folder") return followed.id;
    if (followed.kind === "top") return null;
  }
  return null;
}

function assertWellFormed(folders: Record<string, SidebarTreeFolder | null> | undefined): void {
  for (const [key, folder] of Object.entries(folders ?? {})) {
    if (folder === null) continue;
    if (folder.id !== key) throw new SidebarFolderPatchError(key, "id_mismatch");
    if (folder.parentId === key) throw new SidebarFolderPatchError(key, "own_parent");
  }
}

/** Rejects tree folder records that are malformed whatever the stored state. */
export function validateSidebarTreePatch(patch: SidebarStatePatch): void {
  assertWellFormed(patch.treeFolders);
  for (const setup of Object.values(patch.createIfAbsent ?? {}))
    assertWellFormed(setup.treeFolders);
}

function containerKey(folderId: string | null): string {
  return folderId === null ? SIDEBAR_ROOT_CONTAINER : sidebarFolderEntry(folderId);
}

function applyOneSetup(
  state: SidebarState,
  serverId: string,
  setup: SidebarTreeSetup,
): SidebarState {
  const treeFolders: TreeFolders = { ...state.treeFolders };
  const forward = state.folderForward;
  // A folder that exists keeps its record, and one that was folded away stays folded away.
  const created = Object.values(setup.treeFolders).filter(
    (folder) => !treeFolders[folder.id] && !(forward && Object.hasOwn(forward, folder.id)),
  );
  for (const folder of created) treeFolders[folder.id] = folder;
  for (const folder of created) {
    if (folder.parentId === null || treeFolders[folder.parentId]) continue;
    const parent = followForward(treeFolders, forward, folder.parentId);
    treeFolders[folder.id] = { ...folder, parentId: parent.kind === "folder" ? parent.id : null };
  }
  const createdIds = new Set(created.map((folder) => folder.id));
  const createdEntries = new Set(created.map((folder) => sidebarFolderEntry(folder.id)));

  const treeOrder = { ...state.treeOrder };
  for (const [container, entries] of Object.entries(setup.treeOrder ?? {})) {
    const saved = treeOrder[container];
    if (!saved) treeOrder[container] = entries;
    else {
      const present = new Set(saved);
      const added = entries.filter((entry) => createdEntries.has(entry) && !present.has(entry));
      if (added.length > 0) treeOrder[container] = [...saved, ...added];
    }
  }
  const treePinned = { ...state.treePinned };
  for (const [id, pinned] of Object.entries(setup.treePinned ?? {}))
    if (createdIds.has(id)) treePinned[id] = pinned;
  const folderPlaces = { ...state.folderPlaces };
  for (const [id, place] of Object.entries(setup.folderPlaces ?? {}))
    if (createdIds.has(id) && !folderPlaces[id]) folderPlaces[id] = place;

  return {
    ...state,
    treeFolders,
    treeOrder,
    treePinned,
    folderPlaces,
    treeSetup: { ...state.treeSetup, [serverId]: { at: setup.at } },
  };
}

/**
 * Applies each daemon's set-up once. A daemon already recorded in `treeSetup` is skipped whole,
 * so a second device, or the same device again, changes nothing.
 */
export function applySidebarTreeSetups(
  state: SidebarState,
  setups: Record<string, SidebarTreeSetup>,
): SidebarState {
  let next = state;
  for (const serverId of Object.keys(setups).sort()) {
    if (next.treeSetup && Object.hasOwn(next.treeSetup, serverId)) continue;
    next = applyOneSetup(next, serverId, setups[serverId]!);
  }
  return next;
}

/** True when applying the patch's set-ups to this state would write one. */
export function sidebarPatchRunsTreeSetup(
  state: SidebarState | null,
  patch: SidebarStatePatch,
): boolean {
  return Object.keys(patch.createIfAbsent ?? {}).some(
    (serverId) => !(state?.treeSetup && Object.hasOwn(state.treeSetup, serverId)),
  );
}

interface TreeRepair {
  folders: TreeFolders;
  order: Record<string, string[]>;
  collapsed: Record<string, boolean>;
  pinned: Record<string, boolean>;
  archived: NonNullable<SidebarState["treeArchived"]>;
  forward: Record<string, string | null>;
}

function depthOf(folders: TreeFolders, id: string): number {
  let depth = 0;
  const seen = new Set<string>();
  let parentId = folders[id]?.parentId ?? null;
  while (parentId !== null && !seen.has(parentId)) {
    seen.add(parentId);
    depth += 1;
    parentId = folders[parentId]?.parentId ?? null;
  }
  return depth;
}

function survivingAncestor(previous: TreeFolders, current: TreeFolders, id: string): string | null {
  const seen = new Set<string>();
  let parentId = previous[id]?.parentId ?? null;
  while (parentId !== null && !current[parentId] && !seen.has(parentId)) {
    seen.add(parentId);
    parentId = previous[parentId]?.parentId ?? null;
  }
  return parentId;
}

function removeTreeFolders(repair: TreeRepair, previous: TreeFolders, removedIds: string[]): void {
  const removed = new Set(removedIds);
  const replacement = new Map(
    removedIds.map((id) => [id, survivingAncestor(previous, repair.folders, id)]),
  );
  // Deepest first, so a removed child's contents travel up through a removed parent.
  const ordered = [...removedIds].sort(
    (left, right) =>
      depthOf(previous, right) - depthOf(previous, left) || left.localeCompare(right),
  );
  for (const id of ordered) {
    const entry = sidebarFolderEntry(id);
    const entries = repair.order[entry] ?? [];
    delete repair.order[entry];
    const parentId = previous[id]!.parentId;
    const parentKey = containerKey(
      parentId !== null && removed.has(parentId) ? parentId : (replacement.get(id) ?? null),
    );
    const siblings = repair.order[parentKey];
    if (siblings) {
      const index = siblings.indexOf(entry);
      repair.order[parentKey] =
        index < 0
          ? [...siblings, ...entries]
          : [...siblings.slice(0, index), ...entries, ...siblings.slice(index + 1)];
    } else if (entries.length > 0) repair.order[parentKey] = entries;
    // Threads carry their folder on their own daemon, which may be off. The forward moves them.
    repair.forward[id] = replacement.get(id) ?? null;
  }
  for (const folder of Object.values(repair.folders)) {
    if (folder.parentId !== null && removed.has(folder.parentId))
      repair.folders[folder.id] = { ...folder, parentId: replacement.get(folder.parentId) ?? null };
  }
}

function cycleThrough(folders: TreeFolders, id: string): string[] | null {
  const path: string[] = [];
  const seen = new Set<string>();
  let current: string | null = id;
  while (current !== null && !seen.has(current)) {
    seen.add(current);
    path.push(current);
    current = folders[current]?.parentId ?? null;
  }
  return current === id ? path : null;
}

function wouldCreateCycle(folders: TreeFolders, id: string, parentId: string): boolean {
  const seen = new Set<string>();
  let current: string | null = parentId;
  while (current !== null && !seen.has(current)) {
    if (current === id) return true;
    seen.add(current);
    current = folders[current]?.parentId ?? null;
  }
  return false;
}

/** Concurrent moves can form a cycle. The move this patch made yields, back to its old parent. */
function breakTreeCycles(
  folders: TreeFolders,
  previous: TreeFolders,
  changed: ReadonlySet<string>,
): void {
  for (const id of Object.keys(folders).sort()) {
    let cycle = cycleThrough(folders, id);
    while (cycle) {
      const members = [...cycle].sort();
      const cut = members.find((member) => changed.has(member)) ?? members[0]!;
      const previousParent = previous[cut]?.parentId ?? null;
      const restored =
        previousParent !== null &&
        folders[previousParent] !== undefined &&
        !wouldCreateCycle(folders, cut, previousParent);
      folders[cut] = { ...folders[cut]!, parentId: restored ? previousParent : null };
      cycle = cycleThrough(folders, id);
    }
  }
}

function pruneMissingTreeFolders(repair: TreeRepair): void {
  const isMissingFolder = (entry: string) =>
    entry.startsWith("folder:") && !repair.folders[entry.slice("folder:".length)];
  for (const [container, entries] of Object.entries(repair.order)) {
    if (isMissingFolder(container)) delete repair.order[container];
    else if (entries.some(isMissingFolder))
      repair.order[container] = entries.filter((entry) => !isMissingFolder(entry));
  }
  for (const record of [repair.collapsed, repair.pinned, repair.archived])
    for (const id of Object.keys(record)) if (!repair.folders[id]) delete record[id];
}

/**
 * Places and forwards are keyed by folder id for both sidebars. A place lasts while a folder of
 * either kind has its id. A forward ends when its folder exists again where threads show: in the
 * tree once there is one, in the earlier sidebar's folders until then.
 */
function settleSharedFolderRecords(state: SidebarState): SidebarState {
  const { folderPlaces, folderForward, ...rest } = state;
  const scoped = state.sidebarFolders ?? {};
  const tree = state.treeFolders;
  const shown = tree ?? scoped;
  const places = Object.entries(folderPlaces ?? {}).filter(([id]) => scoped[id] || tree?.[id]);
  const forwards = Object.entries(folderForward ?? {}).filter(([id]) => !shown[id]);
  return {
    ...rest,
    // Absent until used, so a state that never had them is stored exactly as before.
    ...(folderPlaces !== undefined ? { folderPlaces: Object.fromEntries(places) } : {}),
    ...(folderForward !== undefined ? { folderForward: Object.fromEntries(forwards) } : {}),
  };
}

/**
 * Repairs the tree after a patch, in the same pass as the earlier sidebar's folders: a removed
 * folder hands its contents to its parent and leaves a forward, a missing parent becomes the top
 * level, cycles are cut, and records of folders that are gone are dropped.
 */
export function normalizeSidebarTree(input: {
  previous: SidebarState;
  patch: SidebarStatePatch;
  next: SidebarState;
}): SidebarState {
  const { previous, patch, next } = input;
  const hasTree =
    next.treeFolders !== undefined ||
    next.treeOrder !== undefined ||
    next.treeCollapsed !== undefined ||
    next.treePinned !== undefined ||
    next.treeArchived !== undefined;
  if (!hasTree) return settleSharedFolderRecords(next);

  const previousFolders = previous.treeFolders ?? {};
  const repair: TreeRepair = {
    folders: { ...next.treeFolders },
    order: { ...next.treeOrder },
    collapsed: { ...next.treeCollapsed },
    pinned: { ...next.treePinned },
    archived: { ...next.treeArchived },
    forward: { ...next.folderForward },
  };
  const patched = Object.entries(patch.treeFolders ?? {});
  const removedIds = patched
    .filter(([id, folder]) => folder === null && previousFolders[id] && !repair.folders[id])
    .map(([id]) => id);
  if (removedIds.length > 0) removeTreeFolders(repair, previousFolders, removedIds);
  for (const folder of Object.values(repair.folders)) {
    if (folder.parentId !== null && !repair.folders[folder.parentId])
      repair.folders[folder.id] = { ...folder, parentId: null };
  }
  const changed = new Set(patched.filter(([, folder]) => folder !== null).map(([id]) => id));
  breakTreeCycles(repair.folders, previousFolders, changed);
  pruneMissingTreeFolders(repair);

  const hasForward = next.folderForward !== undefined || Object.keys(repair.forward).length > 0;
  return settleSharedFolderRecords({
    ...next,
    treeFolders: repair.folders,
    treeOrder: repair.order,
    treeCollapsed: repair.collapsed,
    treePinned: repair.pinned,
    ...(next.treeArchived !== undefined ? { treeArchived: repair.archived } : {}),
    ...(hasForward ? { folderForward: repair.forward } : {}),
  });
}
