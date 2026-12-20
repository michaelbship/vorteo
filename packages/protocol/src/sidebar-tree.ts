import { getThreadFolderLabel } from "./agent-labels.js";
import {
  SIDEBAR_ROOT_CONTAINER,
  SidebarFolderPatchError,
  sidebarFolderEntry,
} from "./sidebar-folders.js";
import type {
  SidebarState,
  SidebarStatePatch,
  SidebarTreeFolder,
  SidebarTreeFolderEdit,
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
const SPACE_FOLDER_PREFIX = "s:";
const PROJECT_FOLDER_PREFIX = "p:";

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
  return `${hex(high)}${hex(low)}`;
}

function hex(value: number): string {
  return (value >>> 0).toString(16).padStart(8, "0");
}

/**
 * Labels and tool arguments are trimmed, so an id with outer whitespace could never be named by
 * one. Such a key, like one that is too long, gets the hashed form.
 */
function derivedFolderId(prefix: string, key: string): string {
  const id = `${prefix}${key}`;
  return id.length <= FOLDER_ID_MAX_LENGTH && id === id.trim() ? id : `${prefix}~${hashKey(key)}`;
}

/** Records come from JSON, so a key such as `constructor` must not read as present. */
function has(record: object | undefined, key: string): boolean {
  return record !== undefined && Object.hasOwn(record, key);
}

/** The id of the tree folder the set-up makes for a workspace. Every device derives the same id. */
export function treeFolderIdForSpace(serverId: string, spaceId: string): string {
  return derivedFolderId(SPACE_FOLDER_PREFIX, `${serverId}:${spaceId}`);
}

/** The id of the tree folder the set-up makes for a project. */
export function treeFolderIdForProject(projectKey: string): string {
  return derivedFolderId(PROJECT_FOLDER_PREFIX, projectKey);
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
    if (has(folders, current)) return { kind: "folder", id: current };
    seen.add(current);
    if (!folderForward || !has(folderForward, current)) return { kind: "unknown" };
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
  const label = getThreadFolderLabel(input.labels);
  if (label === "") return null;
  if (label !== undefined) candidates.push(label);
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
  for (const [id, edit] of Object.entries(patch.treeFolderEdits ?? {}))
    if (edit.parentId === id) throw new SidebarFolderPatchError(id, "own_parent");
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
  const forward: Record<string, string | null> = { ...state.folderForward };
  function landing(parentId: string | null): string | null {
    if (parentId === null || has(treeFolders, parentId)) return parentId;
    const followed = followForward(treeFolders, forward, parentId);
    return followed.kind === "folder" ? followed.id : null;
  }
  // A folder that exists keeps its record, and one that was folded away stays folded away.
  const created = Object.values(setup.treeFolders).filter(
    (folder) => !has(treeFolders, folder.id) && !has(forward, folder.id),
  );
  for (const folder of created) treeFolders[folder.id] = folder;
  for (const folder of created)
    treeFolders[folder.id] = { ...folder, parentId: landing(folder.parentId) };
  const createdIds = new Set(created.map((folder) => folder.id));
  const createdEntries = new Set(created.map((folder) => sidebarFolderEntry(folder.id)));

  const treeOrder = { ...state.treeOrder };
  for (const [planned, entries] of Object.entries(setup.treeOrder ?? {})) {
    // An order planned for a parent that is gone goes where that parent's folders went.
    const container = planned.startsWith("folder:")
      ? containerKey(landing(planned.slice("folder:".length)))
      : planned;
    const saved = has(treeOrder, container) ? treeOrder[container] : undefined;
    if (!saved && container === planned) treeOrder[container] = entries;
    else {
      const present = new Set(saved);
      const added = entries.filter((entry) => createdEntries.has(entry) && !present.has(entry));
      if (added.length > 0) treeOrder[container] = [...(saved ?? []), ...added];
    }
  }
  const treePinned = { ...state.treePinned };
  for (const [id, pinned] of Object.entries(setup.treePinned ?? {}))
    if (createdIds.has(id)) treePinned[id] = pinned;
  const folderPlaces = { ...state.folderPlaces };
  for (const [id, place] of Object.entries(setup.folderPlaces ?? {}))
    if (createdIds.has(id) && !has(folderPlaces, id)) folderPlaces[id] = place;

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
    if (has(next.treeSetup, serverId)) continue;
    next = applyOneSetup(next, serverId, setups[serverId]!);
  }
  return next;
}

/** The tree and its saved orders as a patch's own records, edits and order lists leave them. */
interface TreeProjection {
  folders: TreeFolders;
  order: Record<string, string[]>;
}

function projectTree(
  state: SidebarState,
  patch: SidebarStatePatch,
  records: TreeFolders,
): TreeProjection {
  const written: SidebarState = { ...state, treeFolders: { ...state.treeFolders, ...records } };
  const order: Record<string, string[]> = { ...state.treeOrder };
  // The patch's own list for a container is an edit; a clear of it is clean-up, not contents.
  for (const [container, entries] of Object.entries(patch.treeOrder ?? {}))
    if (entries !== null) order[container] = entries;
  return {
    folders: { ...applySidebarTreeEdits(written, patch.treeFolderEdits ?? {}).treeFolders },
    order,
  };
}

/** What a tree folder holds in the projection: its child folders and its thread entries. */
function heldContents(projection: TreeProjection, folderId: string): string[] {
  const container = sidebarFolderEntry(folderId);
  const children = Object.values(projection.folders)
    .filter((folder) => folder.parentId === folderId)
    .map((folder) => sidebarFolderEntry(folder.id));
  const saved = has(projection.order, container) ? projection.order[container]! : [];
  return [...children, ...saved.filter((entry) => entry.startsWith("thread:"))];
}

/** Takes a folder out of the projection the way repair will: its contents go to its parent. */
function liftContents(projection: TreeProjection, folderId: string): void {
  const parentId = projection.folders[folderId]?.parentId ?? null;
  const container = sidebarFolderEntry(folderId);
  const threads = (has(projection.order, container) ? projection.order[container]! : []).filter(
    (entry) => entry.startsWith("thread:"),
  );
  const parentContainer = containerKey(parentId);
  const siblings = has(projection.order, parentContainer) ? projection.order[parentContainer]! : [];
  projection.order[parentContainer] = [...siblings, ...threads];
  delete projection.order[container];
  delete projection.folders[folderId];
  for (const folder of Object.values(projection.folders))
    if (folder.parentId === folderId) projection.folders[folder.id] = { ...folder, parentId };
}

/** A record named in `restoreFolders` restores: it applies only while the folder is gone. */
function isAdmittedRecord(state: SidebarState, id: string, restored: ReadonlySet<string>): boolean {
  if (restored.has(id)) return !has(state.treeFolders, id);
  return !has(state.folderForward, id);
}

/**
 * Decides which of a patch's whole-record tree writes the Host takes, against the state they
 * arrive at. The rest of the patch is untouched, except the edits that belong to a write the
 * Host does not take.
 *
 * | Write                                                          | Taken? |
 * | -------------------------------------------------------------- | ------ |
 * | A record for an id that has a forward (the folder was removed) | Only when `restoreFolders` names the id |
 * | A record `restoreFolders` names, for a folder that exists      | No, and the order, pin, fold, archive and place the patch carried for it are dropped too: a restore sent again must not undo newer edits |
 * | A removal with `removeExpecting`, when the folder holds a child folder or a thread entry it does not name | No: the folder, its order, pin, fold, place and archive stay, and so does its place in its parent's order |
 * | A removal with `removeExpecting` that names all the folder holds, or more | Yes |
 * | Any other record or removal                                    | Yes, as before |
 *
 * Removals are judged last and deepest first: against the tree as the patch's own records and
 * edits leave it, and after any folder inside has been removed and has handed its contents up.
 * So a child moved out by the same patch is not held, one moved in is, and a child and its
 * parent removed together give the same answer however often the patch is sent.
 */
export function admitSidebarTreeWrites(
  state: SidebarState,
  patch: SidebarStatePatch,
): SidebarStatePatch {
  if (!patch.treeFolders) return patch;
  const restored = new Set(patch.restoreFolders);
  const records: TreeFolders = {};
  const removals: string[] = [];
  const staleRestores: string[] = [];
  for (const [id, folder] of Object.entries(patch.treeFolders)) {
    if (folder === null) removals.push(id);
    else if (isAdmittedRecord(state, id, restored)) records[id] = folder;
    else if (restored.has(id)) staleRestores.push(id);
  }
  const projection = projectTree(state, patch, records);
  const depths = new Map(removals.map((id) => [id, depthOf(projection.folders, id)]));
  const deepestFirst = [...removals].sort(
    (left, right) => depths.get(right)! - depths.get(left)! || left.localeCompare(right),
  );
  const refused: string[] = [];
  for (const id of deepestFirst) {
    if (!has(projection.folders, id)) continue;
    const expected = has(patch.removeExpecting, id)
      ? new Set(patch.removeExpecting?.[id]?.entries)
      : null;
    if (expected && heldContents(projection, id).some((entry) => !expected.has(entry)))
      refused.push(id);
    else liftContents(projection, id);
  }
  const treeFolders: NonNullable<SidebarStatePatch["treeFolders"]> = { ...records };
  const accepted = removals.filter((id) => !refused.includes(id));
  for (const id of accepted) treeFolders[id] = null;
  const admitted = withoutEditsFor({ ...patch, treeFolders }, staleRestores, "any");
  return withoutOrderClears(withoutCleanUpFor(state, admitted, refused), accepted);
}

/** Drops the patch's entries for these folders: every one, or only the clears. */
function withoutEntriesAt<T>(
  record: Record<string, T | null> | undefined,
  keys: readonly string[],
  which: "any" | "clears",
): Record<string, T | null> | undefined {
  if (!record) return record;
  return Object.fromEntries(
    Object.entries(record).filter(
      ([key, value]) => !keys.includes(key) || (which === "clears" && value !== null),
    ),
  );
}

/** The patch without what it carried for these folders: order, pin, fold, archive and place. */
function withoutEditsFor(
  patch: SidebarStatePatch,
  folderIds: readonly string[],
  which: "any" | "clears",
): SidebarStatePatch {
  if (folderIds.length === 0) return patch;
  const cleaned: SidebarStatePatch = { ...patch };
  const containers = folderIds.map((id) => sidebarFolderEntry(id));
  const order = withoutEntriesAt(patch.treeOrder, containers, which);
  if (order) cleaned.treeOrder = order;
  const pinned = withoutEntriesAt(patch.treePinned, folderIds, which);
  if (pinned) cleaned.treePinned = pinned;
  const collapsed = withoutEntriesAt(patch.treeCollapsed, folderIds, which);
  if (collapsed) cleaned.treeCollapsed = collapsed;
  const archived = withoutEntriesAt(patch.treeArchived, folderIds, which);
  if (archived) cleaned.treeArchived = archived;
  const places = withoutEntriesAt(patch.folderPlaces, folderIds, which);
  if (places) cleaned.folderPlaces = places;
  return cleaned;
}

/**
 * A removal usually comes with edits that assume it: the folder's order, pin, fold, place and
 * archive cleared, and order lists rewritten without it. When the removal is refused those
 * edits go with it, so sending the same patch again is refused again.
 */
function withoutCleanUpFor(
  state: SidebarState,
  patch: SidebarStatePatch,
  keptFolderIds: readonly string[],
): SidebarStatePatch {
  if (keptFolderIds.length === 0) return patch;
  const cleaned = withoutEditsFor(patch, keptFolderIds, "clears");
  const keptEntries = keptFolderIds.map((id) => sidebarFolderEntry(id));
  function leavesOutKept(container: string, entries: string[] | null): boolean {
    const stored = has(state.treeOrder, container) ? state.treeOrder![container]! : [];
    return keptEntries.some((entry) => stored.includes(entry) && !entries?.includes(entry));
  }
  if (!cleaned.treeOrder) return cleaned;
  return {
    ...cleaned,
    treeOrder: Object.fromEntries(
      Object.entries(cleaned.treeOrder).filter(
        ([container, entries]) => !leavesOutKept(container, entries),
      ),
    ),
  };
}

/**
 * The Host cleans up after a removal it accepts, and hands the folder's saved entries to its
 * parent. A clear of that order in the patch would throw the entries away first, so it is
 * dropped and repair does the work.
 */
function withoutOrderClears(
  patch: SidebarStatePatch,
  removedFolderIds: readonly string[],
): SidebarStatePatch {
  const containers = removedFolderIds.map((id) => sidebarFolderEntry(id));
  const order = withoutEntriesAt(patch.treeOrder, containers, "clears");
  return order ? { ...patch, treeOrder: order } : patch;
}

/** A folder id the set-up derives from a workspace or a project. */
export function isDerivedTreeFolderId(folderId: string): boolean {
  return folderId.startsWith(SPACE_FOLDER_PREFIX) || folderId.startsWith(PROJECT_FOLDER_PREFIX);
}

/** Sets only the fields each edit gives, on folders that exist. Other entries are ignored. */
export function applySidebarTreeEdits(
  state: SidebarState,
  edits: Record<string, SidebarTreeFolderEdit>,
): SidebarState {
  const treeFolders: TreeFolders = { ...state.treeFolders };
  let edited = false;
  for (const [id, edit] of Object.entries(edits)) {
    const folder = has(treeFolders, id) ? treeFolders[id] : undefined;
    if (!folder) continue;
    treeFolders[id] = {
      ...folder,
      ...(edit.name !== undefined ? { name: edit.name } : {}),
      ...(edit.parentId !== undefined ? { parentId: edit.parentId } : {}),
    };
    edited = true;
  }
  return edited ? { ...state, treeFolders } : state;
}

/**
 * True when applying the patch's set-ups to this state would write one. A set-up is applied
 * before the rest of its patch, so only the stored markers decide, never the patch's own
 * `treeSetup` edits.
 */
export function sidebarPatchRunsTreeSetup(
  state: SidebarState | null,
  patch: SidebarStatePatch,
): boolean {
  return Object.keys(patch.createIfAbsent ?? {}).some(
    (serverId) => !has(state?.treeSetup, serverId),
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
      // A sender may already have placed the contents in the parent; nothing is listed twice.
      const placed = new Set(siblings);
      const moved = entries.filter((moving) => !placed.has(moving));
      const index = siblings.indexOf(entry);
      repair.order[parentKey] =
        index < 0
          ? [...siblings, ...moved]
          : [...siblings.slice(0, index), ...moved, ...siblings.slice(index + 1)];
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
    entry.startsWith("folder:") && !has(repair.folders, entry.slice("folder:".length));
  for (const [container, entries] of Object.entries(repair.order)) {
    if (isMissingFolder(container)) delete repair.order[container];
    else if (entries.some(isMissingFolder))
      repair.order[container] = entries.filter((entry) => !isMissingFolder(entry));
  }
  for (const record of [repair.collapsed, repair.pinned, repair.archived])
    for (const id of Object.keys(record)) if (!has(repair.folders, id)) delete record[id];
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
  const places = Object.entries(folderPlaces ?? {}).filter(
    ([id]) => has(scoped, id) || has(tree, id),
  );
  const forwards = Object.entries(folderForward ?? {}).filter(([id]) => !has(shown, id));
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
  // A folder the same patch moved and then removed hands its contents to where it was moved.
  const movedBeforeRemoval: TreeFolders = {
    ...applySidebarTreeEdits(previous, patch.treeFolderEdits ?? {}).treeFolders,
  };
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
    .filter(
      ([id, folder]) => folder === null && has(previousFolders, id) && !has(repair.folders, id),
    )
    .map(([id]) => id);
  if (removedIds.length > 0) removeTreeFolders(repair, movedBeforeRemoval, removedIds);
  for (const folder of Object.values(repair.folders)) {
    if (folder.parentId !== null && !has(repair.folders, folder.parentId))
      repair.folders[folder.id] = { ...folder, parentId: null };
  }
  // The move this patch made yields in a cycle, whether it came as a record or as an edit.
  const changed = new Set([
    ...patched.filter(([, folder]) => folder !== null).map(([id]) => id),
    ...Object.entries(patch.treeFolderEdits ?? {})
      .filter(([, edit]) => edit.parentId !== undefined)
      .map(([id]) => id),
  ]);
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
