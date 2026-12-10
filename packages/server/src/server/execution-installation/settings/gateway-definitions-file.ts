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
 * connection is null (an older coordinator asks the owner to choose), and the lists leave the
 * gateway out. On read a setting gets its gateway references back only if `state.json` still
 * holds exactly what was written for it; an older release's own edit always wins.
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

function mergeSettings(stored: InstallationSettings, split: SplitSettings): InstallationSettings {
  const merged = structuredClone(stored) as InstallationSettings & Record<string, unknown>;
  merged.providerDefinitions = mergeList(stored.providerDefinitions, split);
  const restored = split.gateways.filter((gateway) =>
    merged.providerDefinitions?.some((entry) => isDeepStrictEqual(entry, gateway)),
  );
  // Names of gateways that did not come back: a reference to one stays out.
  const missing = new Set(
    [...gatewayNames(split.gateways)].filter((name) => !gatewayNames(restored).has(name)),
  );
  for (const reference of split.references) {
    if (!isDeepStrictEqual(readPath(merged, reference.path), reference.written)) continue;
    writePath(
      merged,
      reference.path,
      structuredClone(heldValue(reference.path, reference.original, missing)),
    );
  }
  // A metadata exclusion must name a metadata provider; keep only gateway names still listed.
  const names = gatewayNames(restored);
  const metadata = new Set(merged.metadataGeneration.providers.map((entry) => entry.provider));
  for (const exclusions of Object.values(merged.resourceExclusions))
    exclusions.metadataProviderIds = exclusions.metadataProviderIds.filter(
      (id) => !names.has(id) || metadata.has(id),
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
}

export function createGatewayDefinitionsStore(io: GatewayDefinitionsFileIo) {
  const readEntries = (): GatewayRevisionEntry[] => {
    const text = io.read();
    return text === null ? [] : GatewayDefinitionsFileSchema.parse(JSON.parse(text)).entries;
  };
  const writeEntries = (entries: GatewayRevisionEntry[]) =>
    io.write(JSON.stringify(GatewayDefinitionsFileSchema.parse({ version: 1, entries }), null, 2));
  const latestCommitted = (entries: readonly GatewayRevisionEntry[]) =>
    entries.filter((entry) => entry.committed).sort((a, b) => b.revision - a.revision)[0];
  return {
    /**
     * The entry for this `state.json` text. An entry split from exactly this text applies, and
     * is marked committed if it was not yet. Otherwise an older coordinator wrote `state.json`
     * since the last committed entry, and that entry applies if it is not newer than the state.
     * An entry whose `state.json` never reached the disk never applies.
     */
    // KNOWN-LIMITATION(gateway-definitions-revision-match): when an older coordinator wrote state.json, the last committed entry is matched by revision only, so after a re-enrollment on the older release that saved past that revision the stored gateways and references come back into the new catalog, and a save committed in the instant before a crash, followed by a rollback before the new coordinator starts again, is not put back; accepted because re-enrollment is a deliberate reset and the crash window is between two synced writes; to close: carry a lineage id in state.json once every supported coordinator accepts one.
    entryFor(stateText: string, revision: number): GatewayRevisionEntry | undefined {
      const entries = readEntries();
      const digest = stateDigest(stateText);
      const exact = entries.find((entry) => entry.stateSha256 === digest);
      if (exact) {
        if (!exact.committed) writeEntries([{ ...exact, committed: true }]);
        return exact;
      }
      const committed = latestCommitted(entries);
      return committed && committed.revision <= revision ? committed : undefined;
    },
    /**
     * Before `state.json` is written: record the entry as not yet committed, beside the last
     * committed one. Returns a function to call once `state.json` is on disk, or null when no
     * gateway was ever saved and nothing needs writing.
     */
    prepare(
      entry: PendingEntry,
      stateText: string,
      currentStateText: string | null,
    ): (() => void) | null {
      const entries = readEntries();
      const hasGateways = entry.settings !== undefined || entry.candidates !== undefined;
      if (!hasGateways && !entries.length) return null;
      const current = currentStateText === null ? undefined : stateDigest(currentStateText);
      const onDisk = entries.find((existing) => existing.stateSha256 === current);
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
