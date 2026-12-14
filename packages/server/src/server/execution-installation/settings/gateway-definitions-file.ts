import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  InstallationProviderSchema,
  type InstallationProvider,
} from "@getpaseo/protocol/installation-provider";
import type {
  InstallationSettings,
  InstallationSettingsSnapshot,
} from "@getpaseo/protocol/installation-settings";

/**
 * COMPAT(gatewayDefinitionsFile): added 2026-12-10. A coordinator from before gateway accounts
 * parses `state.json` strictly and refuses an `accountSetup` whose provider is `gateway`. At
 * start it also refuses any setting that names a provider id missing from the provider list:
 * the primary connection, an environment's provider exclusions, a project's provider list, and
 * an environment's metadata exclusions, which must name a metadata provider. So `state.json`
 * holds no gateway and no reference to one. Gateway definitions, saved or removed, and every
 * setting that named a gateway live in `gateway-definitions.json` beside it, which older
 * coordinators never read. The journal splits them out on every write and puts them back on
 * read, so the settings service never sees the difference.
 *
 * While a reference is held back, `state.json` has the setting without it: the primary
 * connection is null (an older coordinator with Automatic support, such as live/main, then runs
 * system threads on Automatic), and the lists leave the gateway out. On read, see
 * `restoreReference`: the primary connection comes back only if the older release left it
 * unchosen, and the lists get their gateway entries back even after an older release's edit.
 */
export const GATEWAY_DEFINITIONS_FILE = "gateway-definitions.json";

const isGateway = (definition: InstallationProvider) =>
  definition.accountSetup?.provider === "gateway";

/** Every string a setting can use to name these gateways: definition ids and local bindings. */
function gatewayNames(definitions: readonly InstallationProvider[] | undefined): Set<string> {
  const names = new Set<string>();
  for (const definition of definitions ?? []) {
    if (!isGateway(definition)) continue;
    names.add(definition.id);
    for (const local of Object.values(definition.bindings)) names.add(local);
  }
  return names;
}

const PathSchema = z.array(z.string()).min(1);
type SettingPath = z.infer<typeof PathSchema>;

/** One setting that named a gateway: its value before the split and what `state.json` got. */
const HeldReferenceSchema = z.strictObject({
  path: PathSchema,
  original: z.unknown(),
  written: z.unknown(),
});
type HeldReference = z.infer<typeof HeldReferenceSchema>;

/** One settings object's gateways, the order of its provider list, and its held references. */
const SplitSettingsSchema = z.strictObject({
  order: z.array(z.string().min(1)),
  gateways: z.array(InstallationProviderSchema),
  references: z.array(HeldReferenceSchema),
});
type SplitSettings = z.infer<typeof SplitSettingsSchema>;

const RevisionEntrySchema = z.strictObject({
  revision: z.number().int().nonnegative(),
  /** SHA-256 of the exact `state.json` text this entry was split from. */
  stateSha256: z.string().regex(/^[0-9a-f]{64}$/),
  /** Set once that `state.json` is known to be on disk. */
  committed: z.boolean(),
  settings: SplitSettingsSchema.optional(),
  candidates: z.record(z.string().min(1), SplitSettingsSchema).optional(),
});
export type GatewayRevisionEntry = z.infer<typeof RevisionEntrySchema>;
type PendingEntry = Omit<GatewayRevisionEntry, "stateSha256" | "committed">;

/** At most the last committed entry and one being written. */
const GatewayDefinitionsFileSchema = z.strictObject({
  version: z.literal(1),
  entries: z.array(RevisionEntrySchema).max(2),
});

export const stateDigest = (text: string) => createHash("sha256").update(text).digest("hex");

function readPath(root: unknown, path: SettingPath): unknown {
  let value = root;
  for (const key of path) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

function writePath(root: Record<string, unknown>, path: SettingPath, value: unknown): void {
  let parent = root;
  for (const key of path.slice(0, -1)) parent = parent[key] as Record<string, unknown>;
  parent[path[path.length - 1]] = value;
}

/** A list item's provider reference: a plain id, or a metadata provider entry. */
const itemName = (item: unknown): unknown =>
  item && typeof item === "object" ? (item as { provider?: unknown }).provider : item;

const withoutNames = (list: unknown, names: ReadonlySet<string>): unknown =>
  Array.isArray(list)
    ? list.filter((item) => {
        const name = itemName(item);
        return typeof name !== "string" || !names.has(name);
      })
    : list;

/** Every setting path that can name a provider or account, for one settings object. */
function referencePaths(settings: InstallationSettings): SettingPath[] {
  const paths: SettingPath[] = [["primaryConnection"], ["metadataGeneration", "providers"]];
  for (const serverId of Object.keys(settings.resourceExclusions)) {
    paths.push(["resourceExclusions", serverId, "providerIds"]);
    paths.push(["resourceExclusions", serverId, "metadataProviderIds"]);
  }
  for (const root of Object.keys(settings.projectPolicies ?? {}))
    paths.push(["projectPolicies", root, "providerIds"]);
  return paths;
}

function heldValue(path: SettingPath, value: unknown, names: ReadonlySet<string>): unknown {
  if (path[0] === "primaryConnection") {
    const providerId = (value as { providerId?: unknown } | null | undefined)?.providerId;
    return typeof providerId === "string" && names.has(providerId) ? null : value;
  }
  return withoutNames(value, names);
}

function splitSettings(settings: InstallationSettings): {
  kept: InstallationSettings;
  split: SplitSettings | undefined;
} {
  const list = settings.providerDefinitions;
  if (!list?.some(isGateway)) return { kept: settings, split: undefined };
  const names = gatewayNames(list);
  const kept = structuredClone(settings) as InstallationSettings & Record<string, unknown>;
  kept.providerDefinitions = list.filter((definition) => !isGateway(definition));
  const references: HeldReference[] = [];
  for (const path of referencePaths(settings)) {
    const original = readPath(settings, path);
    if (original === undefined) continue;
    const written = heldValue(path, original, names);
    if (isDeepStrictEqual(original, written)) continue;
    writePath(kept, path, structuredClone(written));
    references.push({ path, original: structuredClone(original), written });
  }
  return {
    kept,
    split: {
      order: list.map((definition) => definition.id),
      gateways: list.filter(isGateway).map((definition) => structuredClone(definition)),
      references,
    },
  };
}

/**
 * Put each gateway back after the nearest earlier entry of its original list that is still
 * there. An older coordinator may have added, removed or reordered other entries meanwhile; an
 * entry with the same id as a gateway wins over the stored gateway.
 */
function mergeList(
  kept: readonly InstallationProvider[] | undefined,
  split: SplitSettings,
): InstallationProvider[] {
  const result = [...(kept ?? [])];
  const taken = new Set(result.map((definition) => definition.id));
  const gateways = new Map(split.gateways.map((definition) => [definition.id, definition]));
  split.order.forEach((id, index) => {
    const gateway = gateways.get(id);
    if (!gateway || taken.has(id)) return;
    let at = 0;
    for (let earlier = index - 1; earlier >= 0; earlier -= 1) {
      const found = result.findIndex((entry) => entry.id === split.order[earlier]);
      if (found >= 0) {
        at = found + 1;
        break;
      }
    }
    result.splice(at, 0, structuredClone(gateway));
    taken.add(id);
  });
  return result;
}

/**
 * Put held gateway items back into a list an older release edited. That release never saw
 * them, so its edit cannot have meant to remove them: each goes back after the nearest earlier
 * item of the original list that is still there, unless the list already names it.
 */
function withHeldItems(
  current: readonly unknown[],
  original: readonly unknown[],
  held: ReadonlySet<string>,
): unknown[] {
  const result = [...current];
  const present = (name: unknown) => result.some((item) => itemName(item) === name);
  original.forEach((item, index) => {
    const name = itemName(item);
    if (typeof name !== "string" || !held.has(name) || present(name)) return;
    let at = 0;
    for (let earlier = index - 1; earlier >= 0; earlier -= 1) {
      const found = result.findIndex((entry) => itemName(entry) === itemName(original[earlier]));
      if (found >= 0) {
        at = found + 1;
        break;
      }
    }
    result.splice(at, 0, structuredClone(item));
  });
  return result;
}

/**
 * Restore one held reference.
 * - The primary connection is one choice: it comes back only if `state.json` still holds the
 *   null that was written. If the older release chose another primary, that choice stays.
 * - The exclusion lists (an environment's provider and metadata exclusions, a project's
 *   provider list) get their gateway entries back even when the older release edited the
 *   list, which keeps the gateway excluded where the owner excluded it.
 * - The metadata generation list is an order of preference: the gateway goes back to its
 *   place among the entries that remain, unless the older release emptied the list, which
 *   turns metadata generation off.
 * - A list the older release deleted with its environment or project stays deleted.
 */
// KNOWN-LIMITATION(gateway-held-list-edits): after an older release edited a held list, a gateway entry goes back after its nearest earlier surviving neighbour, so its place in the metadata generation order is approximate, and it stays out of a metadata generation list the older release emptied; accepted because that release never saw the gateway and an emptied list means metadata generation was turned off; to close: show restored references in the owner's Settings after an update.
function restoreReference(
  merged: Record<string, unknown>,
  reference: HeldReference,
  restored: ReadonlySet<string>,
  missing: ReadonlySet<string>,
): void {
  const current = readPath(merged, reference.path);
  if (isDeepStrictEqual(current, reference.written)) {
    writePath(
      merged,
      reference.path,
      structuredClone(heldValue(reference.path, reference.original, missing)),
    );
    return;
  }
  if (reference.path[0] === "primaryConnection") return;
  if (!Array.isArray(current) || !Array.isArray(reference.original)) return;
  if (reference.path[0] === "metadataGeneration" && current.length === 0) return;
  writePath(merged, reference.path, withHeldItems(current, reference.original, restored));
}

function mergeSettings(stored: InstallationSettings, split: SplitSettings): InstallationSettings {
  const merged = structuredClone(stored) as InstallationSettings & Record<string, unknown>;
  merged.providerDefinitions = mergeList(stored.providerDefinitions, split);
  const restoredGateways = split.gateways.filter((gateway) =>
    merged.providerDefinitions?.some((entry) => isDeepStrictEqual(entry, gateway)),
  );
  // A reference to a gateway that did not come back stays out.
  const restored = gatewayNames(restoredGateways);
  const missing = new Set([...gatewayNames(split.gateways)].filter((name) => !restored.has(name)));
  // Metadata providers come first in the held order, so their exclusions can find them.
  for (const reference of split.references) restoreReference(merged, reference, restored, missing);
  // A metadata exclusion must name a metadata provider; keep only gateway names still listed.
  const metadata = new Set(merged.metadataGeneration.providers.map((entry) => entry.provider));
  for (const exclusions of Object.values(merged.resourceExclusions))
    exclusions.metadataProviderIds = exclusions.metadataProviderIds.filter(
      (id) => !restored.has(id) || metadata.has(id),
    );
  return merged;
}

/** Split a snapshot into what `state.json` holds and this revision's gateway entry. */
export function splitGatewayDefinitions(snapshot: InstallationSettingsSnapshot): {
  state: InstallationSettingsSnapshot;
  entry: PendingEntry;
} {
  const entry: PendingEntry = { revision: snapshot.revision };
  let state = snapshot;
  if (snapshot.settings) {
    const { kept, split } = splitSettings(snapshot.settings);
    if (split) {
      entry.settings = split;
      state = { ...snapshot, settings: kept };
    }
  } else if (snapshot.conflicts) {
    const candidates: Record<string, InstallationSettings> = {};
    for (const [serverId, candidate] of Object.entries(snapshot.conflicts.candidates)) {
      const { kept, split } = splitSettings(candidate);
      candidates[serverId] = kept;
      if (split) (entry.candidates ??= {})[serverId] = split;
    }
    if (entry.candidates)
      state = { ...snapshot, conflicts: { ...snapshot.conflicts, candidates } } as typeof snapshot;
  }
  return { state, entry };
}

/** Put an entry's gateways and references back into a snapshot read from `state.json`. */
export function mergeGatewayDefinitions(
  snapshot: InstallationSettingsSnapshot,
  entry: GatewayRevisionEntry | undefined,
): InstallationSettingsSnapshot {
  if (!entry) return snapshot;
  if (snapshot.settings) {
    if (!entry.settings) return snapshot;
    return { ...snapshot, settings: mergeSettings(snapshot.settings, entry.settings) };
  }
  if (snapshot.conflicts && entry.candidates) {
    const candidates = { ...snapshot.conflicts.candidates };
    for (const [serverId, split] of Object.entries(entry.candidates)) {
      const candidate = candidates[serverId];
      if (candidate) candidates[serverId] = mergeSettings(candidate, split);
    }
    return { ...snapshot, conflicts: { ...snapshot.conflicts, candidates } } as typeof snapshot;
  }
  return snapshot;
}

/** The file's text, or null when it does not exist. The journal owns the file IO. */
export interface GatewayDefinitionsFileIo {
  read(): string | null;
  write(text: string): void;
  /**
   * Move an unreadable file aside, once, so it is kept for recovery and never read again.
   * Returns where it went.
   */
  moveAside(): string;
  /** Whether a file moved aside is waiting for the owner to restore or retire it. */
  movedAside(): boolean;
}

export class GatewayDefinitionsUnavailableError extends Error {
  constructor() {
    super(
      "Saved model gateways are unavailable because their definitions file could not be read when the coordinator started. Stop the coordinator, fix the cause, rename gateway-definitions.json.unreadable back to gateway-definitions.json, then start the coordinator again before saving a gateway.",
    );
    this.name = "GatewayDefinitionsUnavailableError";
  }
}

export function createGatewayDefinitionsStore(
  io: GatewayDefinitionsFileIo,
  warn: (message: string) => void = () => {},
) {
  // KNOWN-LIMITATION(gateway-definitions-unreadable): a gateway definitions file that cannot be read when the coordinator starts is moved aside once, and that coordinator runs without gateways until it restarts: their references are unavailable, no gateway can be saved, gateway key checks and withdrawals pause so every key stays on the Host, and the file is never written; restoring it while the coordinator runs has no effect until a restart; accepted because refusing to start would take every other setting down with it, and the settings held at start cannot safely take the gateways back while running; to close: reload the gateway definitions into the running settings service once the file reads again.
  /**
   * When a read fails: at start, the coordinator pauses its saved gateways until a restart; while
   * running, it still holds them and writes them to a fresh file on this save. The warning says
   * which, because restoring the moved file is right in the first case and loses newer changes in
   * the second.
   */
  type ReadContext = "start" | "running-with-gateways" | "running-without-gateways";
  const unreadableWarning = (context: ReadContext, reason: string, where: string): string => {
    if (context === "start")
      return `Gateway definitions could not be read when the coordinator started (${reason}); ${where}. Saved gateways are paused and their keys stay on the Host. To restore them: stop the coordinator, fix the cause, rename the moved file back to gateway-definitions.json, then start the coordinator.`;
    if (context === "running-with-gateways")
      return `Gateway definitions could not be read while the coordinator was running (${reason}); ${where}. This coordinator still holds every saved gateway and writes them to a fresh gateway-definitions.json now. Do not restore the moved file, which is older: move it to an archive folder.`;
    return `Gateway definitions could not be read while the coordinator was running (${reason}); ${where}. This coordinator holds no saved gateway, so nothing is lost. Move the moved file to an archive folder; until then, a restart pauses gateway saving.`;
  };
  let lastReadFailed = false;
  const readEntries = (context: ReadContext): GatewayRevisionEntry[] => {
    lastReadFailed = false;
    let text: string | null;
    try {
      text = io.read();
      if (text === null) return [];
      return GatewayDefinitionsFileSchema.parse(JSON.parse(text)).entries;
    } catch (error) {
      lastReadFailed = true;
      let where = "it could not be moved aside and stays in place";
      try {
        where = `it was moved to ${io.moveAside()}`;
      } catch {
        // Left in place: every read fails the same way, and gateways stay unavailable.
      }
      warn(
        unreadableWarning(context, error instanceof Error ? error.message : String(error), where),
      );
      return [];
    }
  };

  /** Whether saved gateways exist on disk but cannot be read right now. */
  const unreadableNow = (): boolean => {
    let text: string | null;
    try {
      text = io.read();
    } catch {
      return true;
    }
    if (text === null) return io.movedAside();
    return !GatewayDefinitionsFileSchema.safeParse(
      (() => {
        try {
          return JSON.parse(text);
        } catch {
          return undefined;
        }
      })(),
    ).success;
  };
  /**
   * Set at load when saved gateways could not be read, and kept until the coordinator restarts.
   * The settings it holds then lack those gateways, so a file restored while it runs must not
   * end the pause: their keys would be withdrawn and the next save would rewrite the file
   * without them. A restart reads the restored file.
   */
  let latched = false;
  /** True while saved gateways are missing from what this coordinator loaded. */
  const unavailable = (): boolean => latched;
  const writeEntries = (entries: GatewayRevisionEntry[]) =>
    io.write(JSON.stringify(GatewayDefinitionsFileSchema.parse({ version: 1, entries }), null, 2));
  const latestCommitted = (entries: readonly GatewayRevisionEntry[]) =>
    entries.filter((entry) => entry.committed).sort((a, b) => b.revision - a.revision)[0];
  return {
    unavailable,
    /**
     * The entry for this `state.json` text. An entry split from exactly this text applies, and
     * is marked committed if it was not yet. Otherwise an older coordinator wrote `state.json`
     * since the last committed entry, and that entry applies if it is not newer than the state.
     * An entry whose `state.json` never reached the disk never applies.
     */
    // KNOWN-LIMITATION(gateway-definitions-revision-match): when an older coordinator wrote state.json, the last committed entry is matched by revision only, so after a re-enrollment on the older release that saved past that revision the stored gateways and references come back into the new catalog, and a save committed in the instant before a crash, followed by a rollback before the new coordinator starts again, is not put back, so a gateway removed by that save comes back as not removed and shows an error because its key was already withdrawn; accepted because re-enrollment is a deliberate reset and the crash window is between two synced writes; to close: carry a lineage id in state.json once every supported coordinator accepts one.
    entryFor(
      stateText: string,
      revision: number,
      visibleStateOnDisk?: () => void,
    ): GatewayRevisionEntry | undefined {
      if (latched) return undefined;
      if (unreadableNow()) {
        latched = true;
        readEntries("start"); // moves an unreadable file aside once, with its warning
        return undefined;
      }
      const entries = readEntries("start");
      // Unreadable between the check and the read: the same pause as above.
      if (lastReadFailed) {
        latched = true;
        return undefined;
      }
      const digest = stateDigest(stateText);
      const exact = entries.find((entry) => entry.stateSha256 === digest);
      if (exact) {
        // Best effort: the next save marks the entry on disk committed anyway.
        // Only promote once state.json is flushed on disk so the prior committed entry is never
        // discarded while state.json may still revert on power loss.
        if (!exact.committed)
          try {
            visibleStateOnDisk?.();
            writeEntries([{ ...exact, committed: true }]);
          } catch (error) {
            warn(
              `Gateway definitions could not be marked saved (${error instanceof Error ? error.message : String(error)}); the next settings save retries.`,
            );
          }
        return exact;
      }
      const committed = latestCommitted(entries);
      // Only an unfinished entry, no match for state.json, and a moved-aside copy: the file broke
      // while running and the save that started a fresh one never reached state.json. The saved
      // gateways are in the moved copy, so pause them, keys kept, instead of loading none.
      if (!committed && entries.length && io.movedAside()) {
        latched = true;
        warn(
          "Gateway definitions are paused: the file that holds them was moved aside, and the save that started a new one never reached state.json. Stop the coordinator and fix what made the file unreadable first. Then rename back to gateway-definitions.json the moved copy that the earlier warning named, the one from this incident; do not restore an older .unreadable copy from another incident, which would lose later gateway changes. Start the coordinator again.",
        );
        return undefined;
      }
      return committed && committed.revision <= revision ? committed : undefined;
    },
    /**
     * Before `state.json` is written: record the entry as not yet committed, beside the last
     * committed one. Returns a function to call once `state.json` is on disk, or null when no
     * gateway was ever saved and nothing needs writing. When the visible `state.json` belongs to
     * an entry not yet marked committed, `visibleStateOnDisk` must flush it first, or throw: an
     * entry is never based on a `state.json` that may not survive a crash.
     */
    prepare(
      entry: PendingEntry,
      stateText: string,
      currentStateText: string | null,
      visibleStateOnDisk: () => void = () => {},
    ): (() => void) | null {
      const hasGateways = entry.settings !== undefined || entry.candidates !== undefined;
      // Loaded without the saved gateways: never touch their file until a restart reads it.
      // Saving a gateway now would start a new file and leave the unreadable gateways behind.
      if (latched) {
        if (hasGateways) throw new GatewayDefinitionsUnavailableError();
        return null;
      }
      // A file that turns unreadable while running is moved aside, and the gateways this
      // coordinator holds are written to a new one: nothing it loaded is lost.
      const entries = readEntries(
        hasGateways ? "running-with-gateways" : "running-without-gateways",
      );
      if (!hasGateways && !entries.length) return null;
      const current = currentStateText === null ? undefined : stateDigest(currentStateText);
      const onDisk = entries.find((existing) => existing.stateSha256 === current);
      if (onDisk && !onDisk.committed) visibleStateOnDisk();
      const base = onDisk ? { ...onDisk, committed: true } : latestCommitted(entries);
      const next: GatewayRevisionEntry = {
        ...entry,
        stateSha256: stateDigest(stateText),
        committed: false,
      };
      writeEntries(base ? [base, next] : [next]);
      return () => writeEntries([{ ...next, committed: true }]);
    },
  };
}
