import { z } from "zod";
import { normalizeSidebarFolders, validateSidebarFolderPatch } from "./sidebar-folders.js";
import {
  admitSidebarTreeWrites,
  applySidebarTreeEdits,
  applySidebarTreeSetups,
  normalizeSidebarTree,
  validateSidebarTreePatch,
} from "./sidebar-tree.js";

/** The most entries any saved order list may hold. */
export const SIDEBAR_ORDER_LIMIT = 10000;
const KeysSchema = z.array(z.string().min(1).max(8192)).max(SIDEBAR_ORDER_LIMIT);
const FlagsSchema = z.record(z.string(), z.boolean());
const FolderIdSchema = z.string().min(1).max(200);
const ItemKeySchema = z.string().min(1).max(8192);

export const SidebarFolderScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("root") }),
  z.object({ kind: z.literal("project"), projectKey: ItemKeySchema }),
]);
export type SidebarFolderScope = z.infer<typeof SidebarFolderScopeSchema>;

/** Folders only organize the sidebar. They never correspond to anything on disk. */
export const SidebarFolderSchema = z.object({
  id: FolderIdSchema,
  name: z.string().min(1).max(200),
  parentId: FolderIdSchema.nullable(),
  scope: SidebarFolderScopeSchema,
  createdAt: z.string(),
});
export type SidebarFolder = z.infer<typeof SidebarFolderSchema>;

const PlaceServerIdSchema = z.string().min(1).max(200);
const PlacePathSchema = z.string().min(1).max(8192);
/** Where a folder's new threads start: a directory on one daemon. */
export const SidebarFolderPlaceSchema = z.object({
  serverId: PlaceServerIdSchema,
  path: PlacePathSchema,
});
export type SidebarFolderPlace = z.infer<typeof SidebarFolderPlaceSchema>;
/** Where a daemon's new threads start when no folder says otherwise. */
export const SidebarStartingPlaceSchema = z.object({ path: PlacePathSchema });
export type SidebarStartingPlace = z.infer<typeof SidebarStartingPlaceSchema>;

/** A folder of the folder sidebar. It has no scope and holds folders and threads. */
export const SidebarTreeFolderSchema = z.object({
  id: FolderIdSchema,
  name: z.string().min(1).max(200),
  parentId: FolderIdSchema.nullable(),
  createdAt: z.string(),
});
export type SidebarTreeFolder = z.infer<typeof SidebarTreeFolderSchema>;
/** An archived tree folder, with the thread entries that archive put away. */
export const SidebarTreeArchiveSchema = z.object({ at: z.string(), threads: KeysSchema });
export type SidebarTreeArchive = z.infer<typeof SidebarTreeArchiveSchema>;
const TreeSetupRecordSchema = z.object({ at: z.string() });

export const SidebarStateSchema = z.object({
  projectOrder: KeysSchema,
  pinnedWorkspaceOrder: KeysSchema,
  workspaceOrderByProject: z.record(z.string(), KeysSchema),
  collapsedProjects: FlagsSchema,
  collapsedWorkspaceGroups: FlagsSchema,
  collapsedPinned: z.boolean(),
  groupMode: z.enum(["project", "status"]),
  hostFilters: KeysSchema,
  projectFilters: KeysSchema,
  labelFilters: z.array(z.string()),
  // Folder fields are absent until a client that sees `features.sidebarFolders` writes them.
  sidebarFolders: z.record(FolderIdSchema, SidebarFolderSchema).optional(),
  /** Project view keys map to root folders; `serverId:workspaceId` keys to project folders. */
  itemFolder: z.record(ItemKeySchema, FolderIdSchema).optional(),
  /** Keys are `root`, `folder:<id>` or `project:<viewKey>`; entries are item keys or `folder:<id>`. */
  childOrder: z.record(z.string(), KeysSchema).optional(),
  collapsedFolders: z.record(FolderIdSchema, z.boolean()).optional(),
  // COMPAT(threadFolders): added 2026-12-19. Absent until a client that sees
  // `features.threadFolders` writes them. They are keyed by folder id beside the folder record,
  // never on it: an older client renames a folder by writing its whole record back.
  folderPlaces: z.record(FolderIdSchema, SidebarFolderPlaceSchema).optional(),
  /** Keyed by daemon server id. */
  startingPlaces: z.record(PlaceServerIdSchema, SidebarStartingPlaceSchema).optional(),
  /** A removed folder's id maps to where its threads show now; `null` is the top level. */
  // KNOWN-LIMITATION(folder-forward-growth): a forward is never pruned, so the record grows by one entry for each folder removed; accepted because only the Host writes forwards and it cannot know when no thread, on a daemon that may be off, still names the folder; to close: have each daemon report the folder ids its threads name and drop forwards none of them use.
  folderForward: z.record(FolderIdSchema, FolderIdSchema.nullable()).optional(),
  // COMPAT(threadFolders): added 2026-12-19. The folder sidebar's own tree, beside the scoped
  // folders above, which it never rewrites. Absent until a set-up or a folder-sidebar client
  // writes them.
  treeFolders: z.record(FolderIdSchema, SidebarTreeFolderSchema).optional(),
  /** Keys are `root` or `folder:<id>`; entries are `folder:<id>` or `thread:<serverId>:<id>`. */
  treeOrder: z.record(z.string(), KeysSchema).optional(),
  treeCollapsed: z.record(FolderIdSchema, z.boolean()).optional(),
  treePinned: z.record(FolderIdSchema, z.boolean()).optional(),
  treeArchived: z.record(FolderIdSchema, SidebarTreeArchiveSchema).optional(),
  /** Keyed by daemon server id: the set-up has run for that daemon. */
  treeSetup: z.record(PlaceServerIdSchema, TreeSetupRecordSchema).optional(),
  /** A plain word, not `groupMode`: an older client cannot read a `groupMode` it does not know. */
  sidebarViewMode: z.string().min(1).max(100).optional(),
});
export type SidebarState = z.infer<typeof SidebarStateSchema>;
/**
 * Keys to put at the top of a saved order when that order does not already contain them. Clients
 * send this when a project, workspace or folder appears, so the Host records the first-row
 * placement against its own current order instead of a device's possibly stale copy.
 */
export const SidebarPlaceFirstSchema = z.object({
  projectOrder: KeysSchema.optional(),
  workspaceOrderByProject: z.record(z.string(), KeysSchema).optional(),
  childOrder: z.record(z.string(), KeysSchema).optional(),
});
export type SidebarPlaceFirst = z.infer<typeof SidebarPlaceFirstSchema>;
/**
 * One daemon's set-up of the folder sidebar: the folders to make for its projects, workspaces
 * and earlier folders, with their order, pins and places. Nothing in it replaces what exists.
 */
export const SidebarTreeSetupSchema = z.object({
  at: z.string(),
  treeFolders: z.record(FolderIdSchema, SidebarTreeFolderSchema),
  treeOrder: z.record(z.string(), KeysSchema).optional(),
  treePinned: z.record(FolderIdSchema, z.boolean()).optional(),
  folderPlaces: z.record(FolderIdSchema, SidebarFolderPlaceSchema).optional(),
});
export type SidebarTreeSetup = z.infer<typeof SidebarTreeSetupSchema>;
/** The fields of a tree folder one edit may set. A field left out keeps its stored value. */
export const SidebarTreeFolderEditSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  parentId: FolderIdSchema.nullable().optional(),
});
export type SidebarTreeFolderEdit = z.infer<typeof SidebarTreeFolderEditSchema>;
/** In folder records a `null` value removes that key; other records merge by key. */
export const SidebarStatePatchSchema = SidebarStateSchema.partial().extend({
  sidebarFolders: z.record(FolderIdSchema, SidebarFolderSchema.nullable()).optional(),
  itemFolder: z.record(ItemKeySchema, FolderIdSchema.nullable()).optional(),
  childOrder: z.record(z.string(), KeysSchema.nullable()).optional(),
  collapsedFolders: z.record(FolderIdSchema, z.boolean().nullable()).optional(),
  // COMPAT(threadFolders): added 2026-12-19. Older Hosts strip these, so send them only when
  // `features.threadFolders` is advertised. In `folderForward` a `null` is a value (the top
  // level), not a removal; the Host writes it when a folder is removed.
  folderPlaces: z.record(FolderIdSchema, SidebarFolderPlaceSchema.nullable()).optional(),
  startingPlaces: z.record(PlaceServerIdSchema, SidebarStartingPlaceSchema.nullable()).optional(),
  treeFolders: z.record(FolderIdSchema, SidebarTreeFolderSchema.nullable()).optional(),
  treeOrder: z.record(z.string(), KeysSchema.nullable()).optional(),
  treeCollapsed: z.record(FolderIdSchema, z.boolean().nullable()).optional(),
  treePinned: z.record(FolderIdSchema, z.boolean().nullable()).optional(),
  treeArchived: z.record(FolderIdSchema, SidebarTreeArchiveSchema.nullable()).optional(),
  treeSetup: z.record(PlaceServerIdSchema, TreeSetupRecordSchema.nullable()).optional(),
  // COMPAT(threadFolders): added 2026-12-19. Keyed by daemon server id. The Host applies a
  // daemon's set-up only while `treeSetup` does not name that daemon, and then only adds what is
  // absent. Older Hosts strip it, so send it only when `features.threadFolders` is advertised.
  createIfAbsent: z.record(PlaceServerIdSchema, SidebarTreeSetupSchema).optional(),
  // COMPAT(threadFolders): added 2026-12-19. The next three travel on a patch only and are never
  // stored. Older Hosts strip them, so send them only when `features.threadFolders` is advertised.
  // A whole-record `treeFolders` write for a folder that was removed is dropped unless the same
  // patch names the id here, so a late write cannot bring a removed folder back by accident.
  restoreFolders: z.array(FolderIdSchema).max(SIDEBAR_ORDER_LIMIT).optional(),
  // Sets only the fields given, on folders that exist, so a late rename cannot undo a newer move.
  treeFolderEdits: z.record(FolderIdSchema, SidebarTreeFolderEditSchema).optional(),
  // Beside `treeFolders[id]: null`: what the sender believes the folder holds. The removal is
  // dropped when the Host knows of a child folder or a thread entry the sender did not name.
  removeExpecting: z.record(FolderIdSchema, z.object({ entries: KeysSchema })).optional(),
  // COMPAT(sidebarPlacement): added 2026-11-03. Older Hosts strip this field, so send it only
  // when `features.sidebarPlacement` is advertised.
  placeFirst: SidebarPlaceFirstSchema.optional(),
});
export type SidebarStatePatch = z.infer<typeof SidebarStatePatchSchema>;
export const SidebarStateChangeSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("initialize"), state: SidebarStatePatchSchema }),
  z.object({ type: z.literal("patch"), patch: SidebarStatePatchSchema }),
]);
export type SidebarStateChange = z.infer<typeof SidebarStateChangeSchema>;
export const SidebarStateSnapshotSchema = z.object({
  revision: z.number().int().nonnegative(),
  state: SidebarStateSchema.nullable(),
});
export type SidebarStateSnapshot = z.infer<typeof SidebarStateSnapshotSchema>;

export function emptySidebarState(): SidebarState {
  return {
    projectOrder: [],
    pinnedWorkspaceOrder: [],
    workspaceOrderByProject: {},
    collapsedProjects: {},
    collapsedWorkspaceGroups: {},
    collapsedPinned: false,
    groupMode: "project",
    hostFilters: [],
    projectFilters: [],
    labelFilters: [],
  };
}

/** Patches address individual projects so unrelated device edits survive. */
export function mergeSidebarStatePatch(
  left: SidebarStatePatch,
  right: SidebarStatePatch,
): SidebarStatePatch {
  const result = { ...left, ...right };
  if (right.workspaceOrderByProject)
    result.workspaceOrderByProject = {
      ...left.workspaceOrderByProject,
      ...right.workspaceOrderByProject,
    };
  if (right.collapsedProjects)
    result.collapsedProjects = { ...left.collapsedProjects, ...right.collapsedProjects };
  if (right.collapsedWorkspaceGroups)
    result.collapsedWorkspaceGroups = {
      ...left.collapsedWorkspaceGroups,
      ...right.collapsedWorkspaceGroups,
    };
  if (right.sidebarFolders)
    result.sidebarFolders = { ...left.sidebarFolders, ...right.sidebarFolders };
  if (right.itemFolder) result.itemFolder = { ...left.itemFolder, ...right.itemFolder };
  if (right.childOrder) result.childOrder = { ...left.childOrder, ...right.childOrder };
  if (right.collapsedFolders)
    result.collapsedFolders = { ...left.collapsedFolders, ...right.collapsedFolders };
  if (right.folderPlaces) result.folderPlaces = { ...left.folderPlaces, ...right.folderPlaces };
  if (right.startingPlaces)
    result.startingPlaces = { ...left.startingPlaces, ...right.startingPlaces };
  if (right.folderForward) result.folderForward = { ...left.folderForward, ...right.folderForward };
  mergeTreeRecords(result, left, right);
  const earlierPlacement = left.placeFirst && withoutReplacedLists(left.placeFirst, right);
  if (right.placeFirst) result.placeFirst = mergePlaceFirst(earlierPlacement, right.placeFirst);
  else if (earlierPlacement) result.placeFirst = earlierPlacement;
  else delete result.placeFirst;
  return result;
}

/** The folder sidebar's records merge by key, like the scoped folders' records. */
function mergeTreeRecords(
  result: SidebarStatePatch,
  left: SidebarStatePatch,
  right: SidebarStatePatch,
): void {
  if (right.treeFolders) result.treeFolders = { ...left.treeFolders, ...right.treeFolders };
  if (right.treeOrder) result.treeOrder = { ...left.treeOrder, ...right.treeOrder };
  if (right.treeCollapsed) result.treeCollapsed = { ...left.treeCollapsed, ...right.treeCollapsed };
  if (right.treePinned) result.treePinned = { ...left.treePinned, ...right.treePinned };
  if (right.treeArchived) result.treeArchived = { ...left.treeArchived, ...right.treeArchived };
  if (right.treeSetup) result.treeSetup = { ...left.treeSetup, ...right.treeSetup };
  if (right.createIfAbsent)
    result.createIfAbsent = { ...left.createIfAbsent, ...right.createIfAbsent };
  mergeGuardedWrites(result, left, right);
}

/**
 * The patch-only fields are merged so that, wherever one patch can say it, the merged patch
 * gives what its two parts give when sent in order. `canMergeSidebarStatePatches` names the
 * pairs for which no merged patch can.
 *
 * | Earlier patch                  | Later patch                         | Merged |
 * | ------------------------------ | ----------------------------------- | ------ |
 * | A guard on removing a folder   | Writes or removes it with no guard  | No guard: the later write decides |
 * | A removal with no guard        | A guard on removing the same folder | No guard: the removal was already made |
 * | A removal                      | A record for it that is no restore  | The removal: the record would arrive at a folder that is gone |
 * | An edit of a folder            | A whole record for it, no restore   | The record; the edit is dropped |
 * | An edit of a folder            | Its removal, or a restore record    | Both: the edit stands if the later write is not taken |
 * | A whole record for a folder    | Its removal                         | The removal, with the record kept as an edit, so the folder's last parent is known |
 * | A restore that named no record | Anything                            | The restore is dropped; it did nothing |
 * | The folder's own order         | Its guarded removal clearing it     | The order: it is what the guard is judged on |
 */
function mergeGuardedWrites(
  result: SidebarStatePatch,
  left: SidebarStatePatch,
  right: SidebarStatePatch,
): void {
  const restoredLater = new Set(restoresWithRecord(right));
  const folders = { ...result.treeFolders };
  const guards = { ...left.removeExpecting, ...right.removeExpecting };
  for (const [id, later] of Object.entries(right.treeFolders ?? {})) {
    const earlier = ownValue(left.treeFolders, id);
    const removedEarlier = earlier === null;
    if (removedEarlier && later !== null && !restoredLater.has(id)) folders[id] = null;
    const guardedLater = ownValue(right.removeExpecting, id) !== undefined;
    const unguardedEarlier = removedEarlier && ownValue(left.removeExpecting, id) === undefined;
    if (!guardedLater || unguardedEarlier) delete guards[id];
  }
  if (result.treeFolders) result.treeFolders = folders;
  if (left.removeExpecting || right.removeExpecting) result.removeExpecting = guards;

  const restores = [...restoresWithRecord(left), ...restoresWithRecord(right)];
  if (left.restoreFolders || right.restoreFolders) result.restoreFolders = [...new Set(restores)];

  const edits = mergeTreeFolderEdits(left, right, restoredLater);
  if (edits) result.treeFolderEdits = edits;

  const order = { ...result.treeOrder };
  for (const id of Object.keys(right.removeExpecting ?? {})) {
    const container = `folder:${id}`;
    const earlier = ownValue(left.treeOrder, container);
    if (earlier && ownValue(right.treeOrder, container) === null) order[container] = earlier;
  }
  if (result.treeOrder) result.treeOrder = order;
}

/** The record's own entry for a key. A key the object only inherits is absent. */
function ownValue<T>(record: Record<string, T> | undefined, key: string): T | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

/** A restore counts only beside the record it restores; alone it does nothing. */
function restoresWithRecord(patch: SidebarStatePatch): string[] {
  return (patch.restoreFolders ?? []).filter((id) => {
    const record = ownValue(patch.treeFolders, id);
    return record !== undefined && record !== null;
  });
}

/**
 * Per folder, field by field, the later field wins. A later whole record decides every field,
 * so an earlier edit must not run after it. A later removal or restore may not be taken, so an
 * earlier edit, or an earlier whole record before a removal, is kept as an edit beside it.
 */
function mergeTreeFolderEdits(
  left: SidebarStatePatch,
  right: SidebarStatePatch,
  restoredLater: ReadonlySet<string>,
): SidebarStatePatch["treeFolderEdits"] {
  const merged: NonNullable<SidebarStatePatch["treeFolderEdits"]> = {};
  for (const [id, record] of Object.entries(left.treeFolders ?? {}))
    if (record && ownValue(right.treeFolders, id) === null)
      merged[id] = { name: record.name, parentId: record.parentId };
  for (const [id, edit] of Object.entries(left.treeFolderEdits ?? {})) {
    const later = ownValue(right.treeFolders, id);
    const decidedLater = later !== undefined && later !== null && !restoredLater.has(id);
    if (!decidedLater) merged[id] = { ...merged[id], ...edit };
  }
  for (const [id, edit] of Object.entries(right.treeFolderEdits ?? {}))
    merged[id] = { ...merged[id], ...edit };
  const untouched =
    !left.treeFolderEdits && !right.treeFolderEdits && Object.keys(merged).length === 0;
  return untouched ? undefined : merged;
}

/**
 * Whether two patches, made in this order, may be merged into one. A merged patch no longer
 * says which of its parts came first, so the answer is no wherever that decides the result:
 *
 * - either carries a set-up, which is applied before everything else in its patch;
 * - the earlier carries a guarded removal: whatever comes later must not change what the guard
 *   is judged on, nor be judged before it;
 * - either carries a restore, which applies or not by the state it arrives at;
 * - the merged list of restores would pass the limit.
 *
 * A queue sends such patches one after the other, each after the answer to the one before.
 */
export function canMergeSidebarStatePatches(
  earlier: SidebarStatePatch,
  later: SidebarStatePatch,
): boolean {
  if (earlier.createIfAbsent || later.createIfAbsent) return false;
  if (Object.keys(earlier.removeExpecting ?? {}).length > 0) return false;
  const restores = (earlier.restoreFolders?.length ?? 0) + (later.restoreFolders?.length ?? 0);
  return restores === 0;
}

/**
 * A later whole-list replacement already decided where every key goes, so earlier placements
 * for that list must not run after it and restore keys it removed.
 */
function withoutReplacedLists(
  placement: SidebarPlaceFirst,
  later: SidebarStatePatch,
): SidebarPlaceFirst | undefined {
  const result: SidebarPlaceFirst = { ...placement };
  if (later.projectOrder) delete result.projectOrder;
  result.workspaceOrderByProject = withoutKeys(
    placement.workspaceOrderByProject,
    later.workspaceOrderByProject,
  );
  result.childOrder = withoutKeys(placement.childOrder, later.childOrder);
  for (const key of ["workspaceOrderByProject", "childOrder"] as const)
    if (!result[key]) delete result[key];
  return Object.keys(result).length > 0 ? result : undefined;
}

function withoutKeys(
  record: Record<string, string[]> | undefined,
  replaced: Record<string, unknown> | undefined,
): Record<string, string[]> | undefined {
  if (!record) return undefined;
  const kept = Object.fromEntries(Object.entries(record).filter(([key]) => !replaced?.[key]));
  return Object.keys(kept).length > 0 ? kept : undefined;
}

/** Later keys go first, matching what applying the two patches in sequence would produce. */
function prependKeys(later: readonly string[], earlier: readonly string[] = []): string[] {
  return [...new Set([...later, ...earlier])];
}

function mergeKeyRecords(
  left: Record<string, string[]> | undefined,
  right: Record<string, string[]> | undefined,
): Record<string, string[]> | undefined {
  if (!right) return left;
  const result = { ...left };
  for (const [key, keys] of Object.entries(right)) result[key] = prependKeys(keys, left?.[key]);
  return result;
}

function mergePlaceFirst(
  left: SidebarPlaceFirst | undefined,
  right: SidebarPlaceFirst,
): SidebarPlaceFirst {
  const result: SidebarPlaceFirst = { ...left };
  if (right.projectOrder) result.projectOrder = prependKeys(right.projectOrder, left?.projectOrder);
  const workspaceOrderByProject = mergeKeyRecords(
    left?.workspaceOrderByProject,
    right.workspaceOrderByProject,
  );
  if (workspaceOrderByProject) result.workspaceOrderByProject = workspaceOrderByProject;
  const childOrder = mergeKeyRecords(left?.childOrder, right.childOrder);
  if (childOrder) result.childOrder = childOrder;
  return result;
}

/** Puts each missing key first, in the given order. Keys already in the list keep their place. */
export function placeKeysFirst(order: readonly string[], keys: readonly string[]): string[] {
  const present = new Set(order);
  const missing = [...new Set(keys)].filter((key) => !present.has(key));
  return missing.length === 0 ? [...order] : [...missing, ...order];
}

/** Runs on the merged patch, where a `null` folder entry still marks a removed container. */
function applyPlaceFirst(
  state: SidebarStatePatch,
  placeFirst: SidebarPlaceFirst,
): SidebarStatePatch {
  const next: SidebarStatePatch = { ...state };
  if (placeFirst.projectOrder)
    next.projectOrder = placeKeysFirst(state.projectOrder ?? [], placeFirst.projectOrder);
  if (placeFirst.workspaceOrderByProject) {
    next.workspaceOrderByProject = { ...state.workspaceOrderByProject };
    for (const [projectKey, keys] of Object.entries(placeFirst.workspaceOrderByProject))
      next.workspaceOrderByProject[projectKey] = placeKeysFirst(
        state.workspaceOrderByProject?.[projectKey] ?? [],
        keys,
      );
  }
  if (placeFirst.childOrder) {
    // Only containers that already have a saved order need the key: an unsaved container
    // follows the flat order, which already lists the item first.
    const childOrder = { ...state.childOrder };
    for (const [container, keys] of Object.entries(placeFirst.childOrder)) {
      const saved = childOrder[container];
      if (saved) childOrder[container] = placeKeysFirst(saved, keys);
    }
    next.childOrder = childOrder;
  }
  return next;
}

function withoutRemovedKeys<T>(
  record: Record<string, T | null> | undefined,
): Record<string, T> | undefined {
  if (!record) return undefined;
  const kept: Record<string, T> = {};
  for (const [key, value] of Object.entries(record)) if (value !== null) kept[key] = value;
  return kept;
}

function compactTrueFlags(record: Record<string, boolean> | undefined): Record<string, boolean> {
  if (!record) return {};
  const kept: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(record)) {
    if (value) kept[key] = true;
  }
  return kept;
}

function compactOptionalTrueFlags(
  record: Record<string, boolean | null> | undefined,
): Record<string, boolean> | undefined {
  if (!record) return undefined;
  const kept: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(record)) {
    if (value === true) kept[key] = true;
  }
  return kept;
}

/**
 * Applies a patch and then repairs the folder tree, so every device and the Host reach the same
 * structure even when concurrent edits conflict. Removing a folder moves its contents to its parent.
 *
 * A patch that carries a set-up is exactly the set-up applied alone, then the rest of the patch
 * applied to the result. A folder the set-up makes and the same patch removes is therefore
 * removed as an existing folder is: it leaves a forward and loses its place.
 */
export function applySidebarStatePatch(
  state: SidebarState,
  patch: SidebarStatePatch,
): SidebarState {
  validateSidebarFolderPatch(patch);
  validateSidebarTreePatch(patch);
  const { createIfAbsent, ...rest } = patch;
  if (!createIfAbsent) return applyPatchStep(state, admitSidebarTreeWrites(state, rest));
  const prepared = applyPatchStep(state, { createIfAbsent });
  if (Object.keys(rest).length === 0) return prepared;
  return applyPatchStep(prepared, admitSidebarTreeWrites(prepared, rest));
}

function applyPatchStep(state: SidebarState, patch: SidebarStatePatch): SidebarState {
  const {
    placeFirst,
    createIfAbsent,
    treeFolderEdits,
    restoreFolders: _restoreFolders,
    removeExpecting: _removeExpecting,
    ...replacements
  } = patch;
  const replaced = mergeSidebarStatePatch(state, replacements);
  // Placement runs after replacements, so a drag in the same patch keeps the keys it positioned.
  const merged = placeFirst ? applyPlaceFirst(replaced, placeFirst) : replaced;
  const next = SidebarStateSchema.parse(
    boundSidebarOrders({
      ...merged,
      collapsedProjects: compactTrueFlags(merged.collapsedProjects),
      collapsedWorkspaceGroups: compactTrueFlags(merged.collapsedWorkspaceGroups),
      sidebarFolders: withoutRemovedKeys(merged.sidebarFolders),
      itemFolder: withoutRemovedKeys(merged.itemFolder),
      childOrder: withoutRemovedKeys(merged.childOrder),
      collapsedFolders: compactOptionalTrueFlags(merged.collapsedFolders),
      folderPlaces: withoutRemovedKeys(merged.folderPlaces),
      startingPlaces: withoutRemovedKeys(merged.startingPlaces),
      treeFolders: withoutRemovedKeys(merged.treeFolders),
      treeOrder: withoutRemovedKeys(merged.treeOrder),
      treeCollapsed: withoutRemovedKeys(merged.treeCollapsed),
      treePinned: withoutRemovedKeys(merged.treePinned),
      treeArchived: withoutRemovedKeys(merged.treeArchived),
      treeSetup: withoutRemovedKeys(merged.treeSetup),
    }),
  );
  // Whole-record writes come first, then field edits, then repair, which sees all of them.
  const prepared = createIfAbsent ? applySidebarTreeSetups(next, createIfAbsent) : next;
  const edited = treeFolderEdits ? applySidebarTreeEdits(prepared, treeFolderEdits) : prepared;
  const repaired = normalizeSidebarFolders({ previous: state, patch, next: edited });
  const settled = normalizeSidebarTree({ previous: state, patch, next: repaired });
  // The result is checked as a reader will check it, so nothing derived here can be saved and
  // then refused on the next load. Parsing also puts the keys in one order, so an edit that
  // changes nothing compares equal to what is stored.
  return SidebarStateSchema.parse(boundSidebarOrders(settled));
}

/*
 * Order lists and the limit. A client's own list is checked when it arrives. Repair, set-up and
 * placement build lists on the Host, after that check, so they are bounded again before saving.
 *
 * | #  | Case                                                               | Result |
 * | -- | ------------------------------------------------------------------ | ------ |
 * | O1 | A client sends a list longer than the limit                        | Refused, as before |
 * | O2 | Removing a folder moves its entries into a parent list that is full | The first 10,000 are kept; the rest lose their saved position |
 * | O3 | A set-up adds folders to a list that is full                       | The same |
 * | O4 | Placement puts new keys first in a list that is full               | The same |
 * | O5 | A stored file already holds a longer list                          | Read with the first 10,000; the file is not refused |
 * | O6 | The repaired state is invalid in any other way                     | The change is refused and nothing is written |
 *
 * An entry that loses its saved position is not lost: the item shows in its default order.
 */
const ORDER_LISTS = ["projectOrder", "pinnedWorkspaceOrder", "hostFilters", "projectFilters"];
const ORDER_RECORDS = ["workspaceOrderByProject", "childOrder", "treeOrder"];

function boundList(value: unknown): unknown {
  return Array.isArray(value) && value.length > SIDEBAR_ORDER_LIMIT
    ? value.slice(0, SIDEBAR_ORDER_LIMIT)
    : value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function boundSidebarOrders(state: Record<string, unknown>): Record<string, unknown> {
  const bounded = { ...state };
  for (const key of ORDER_LISTS) if (key in bounded) bounded[key] = boundList(bounded[key]);
  for (const key of ORDER_RECORDS) {
    const record = bounded[key];
    if (!isRecord(record)) continue;
    bounded[key] = Object.fromEntries(
      Object.entries(record).map(([container, entries]) => [container, boundList(entries)]),
    );
  }
  return bounded;
}

/**
 * Reads a stored snapshot. A file whose only fault is an order list over the limit (row O5) is
 * read with that list bounded, so one long list cannot make the whole sidebar unreadable.
 */
export function parseStoredSidebarSnapshot(raw: unknown): SidebarStateSnapshot {
  const strict = SidebarStateSnapshotSchema.safeParse(raw);
  if (strict.success) return strict.data;
  if (!isRecord(raw) || !isRecord(raw.state)) throw strict.error;
  return SidebarStateSnapshotSchema.parse({ ...raw, state: boundSidebarOrders(raw.state) });
}
