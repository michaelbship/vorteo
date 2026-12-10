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
 * parses `state.json` strictly and refuses an `accountSetup` whose provider is `gateway`, so it
 * would not start after a rollback. Gateway definitions, saved or removed, therefore live in
 * `gateway-definitions.json` beside it, which older coordinators never read. The journal splits
 * them out on every write and puts them back on read, so the settings service never sees the
 * difference.
 */
export const GATEWAY_DEFINITIONS_FILE = "gateway-definitions.json";

const isGateway = (definition: InstallationProvider) =>
  definition.accountSetup?.provider === "gateway";

/** One provider list's gateways and the order of the whole list they were taken from. */
const SplitListSchema = z.strictObject({
  order: z.array(z.string().min(1)),
  gateways: z.array(InstallationProviderSchema),
});
type SplitList = z.infer<typeof SplitListSchema>;

const RevisionEntrySchema = z.strictObject({
  revision: z.number().int().nonnegative(),
  settings: SplitListSchema.optional(),
  candidates: z.record(z.string().min(1), SplitListSchema).optional(),
});
type RevisionEntry = z.infer<typeof RevisionEntrySchema>;

/**
 * The current revision and the one before it. `state.json` is written after this file, so a
 * crash between the two leaves `state.json` one revision behind, and the earlier entry still
 * matches it.
 */
const GatewayDefinitionsFileSchema = z.strictObject({
  version: z.literal(1),
  entries: z.array(RevisionEntrySchema).max(2),
});

function splitList(list: readonly InstallationProvider[] | undefined): {
  kept: InstallationProvider[] | undefined;
  split: SplitList | undefined;
} {
  if (!list?.some(isGateway)) return { kept: list ? [...list] : list, split: undefined };
  return {
    kept: list.filter((definition) => !isGateway(definition)),
    split: {
      order: list.map((definition) => definition.id),
      gateways: list.filter(isGateway).map((definition) => structuredClone(definition)),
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
  split: SplitList | undefined,
): InstallationProvider[] | undefined {
  if (!split?.gateways.length) return kept ? [...kept] : kept;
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

function withDefinitions(
  settings: InstallationSettings,
  definitions: InstallationProvider[] | undefined,
): InstallationSettings {
  const next = { ...settings };
  if (definitions === undefined) delete next.providerDefinitions;
  else next.providerDefinitions = definitions;
  return next;
}

/** Split a snapshot into what `state.json` holds and this revision's gateway entry. */
export function splitGatewayDefinitions(snapshot: InstallationSettingsSnapshot): {
  state: InstallationSettingsSnapshot;
  entry: RevisionEntry;
} {
  const entry: RevisionEntry = { revision: snapshot.revision };
  let state = snapshot;
  if (snapshot.settings) {
    const { kept, split } = splitList(snapshot.settings.providerDefinitions);
    if (split) {
      entry.settings = split;
      state = {
        ...snapshot,
        settings: withDefinitions(snapshot.settings, kept),
      };
    }
  } else if (snapshot.conflicts) {
    const candidates: Record<string, InstallationSettings> = {};
    for (const [serverId, candidate] of Object.entries(snapshot.conflicts.candidates)) {
      const { kept, split } = splitList(candidate.providerDefinitions);
      candidates[serverId] = split ? withDefinitions(candidate, kept) : candidate;
      if (split) (entry.candidates ??= {})[serverId] = split;
    }
    if (entry.candidates)
      state = {
        ...snapshot,
        conflicts: { ...snapshot.conflicts, candidates },
      } as typeof snapshot;
  }
  return { state, entry };
}

/** Put a revision's gateways back into a snapshot read from `state.json`. */
export function mergeGatewayDefinitions(
  snapshot: InstallationSettingsSnapshot,
  entry: RevisionEntry | undefined,
): InstallationSettingsSnapshot {
  if (!entry) return snapshot;
  if (snapshot.settings) {
    if (!entry.settings) return snapshot;
    return {
      ...snapshot,
      settings: withDefinitions(
        snapshot.settings,
        mergeList(snapshot.settings.providerDefinitions, entry.settings),
      ),
    };
  }
  if (snapshot.conflicts && entry.candidates) {
    const candidates = { ...snapshot.conflicts.candidates };
    for (const [serverId, split] of Object.entries(entry.candidates)) {
      const candidate = candidates[serverId];
      if (candidate)
        candidates[serverId] = withDefinitions(
          candidate,
          mergeList(candidate.providerDefinitions, split),
        );
    }
    return {
      ...snapshot,
      conflicts: { ...snapshot.conflicts, candidates },
    } as typeof snapshot;
  }
  // KNOWN-LIMITATION(gateway-definitions-reset-state): if an older coordinator left the shared settings empty or switched them between settled and conflicted, the stored gateways are not put back and the next write drops them; accepted because an older coordinator only resets that state on a fresh enrollment, which also discards every other setting; to close: keep unmatched entries in the file and offer them back in the owner's Settings.
  return snapshot;
}

/** The file's text, or null when it does not exist. The journal owns the file IO. */
export interface GatewayDefinitionsFileIo {
  read(): string | null;
  write(text: string): void;
}

export function createGatewayDefinitionsStore(io: GatewayDefinitionsFileIo) {
  const readEntries = (): RevisionEntry[] => {
    const text = io.read();
    return text === null ? [] : GatewayDefinitionsFileSchema.parse(JSON.parse(text)).entries;
  };
  return {
    /**
     * The newest entry not newer than `state.json`. After a rollback an older coordinator moves
     * `state.json` ahead, and the last gateways written before it still apply.
     */
    entryFor(revision: number): RevisionEntry | undefined {
      return readEntries()
        .filter((entry) => entry.revision <= revision)
        .sort((left, right) => right.revision - left.revision)[0];
    },
    /**
     * Written before `state.json`. Nothing is written while no gateway was ever saved. Returns
     * whether the file was written.
     */
    write(entry: RevisionEntry): boolean {
      const previous = readEntries();
      const hasGateways = entry.settings !== undefined || entry.candidates !== undefined;
      if (!hasGateways && !previous.length) return false;
      const earlier = previous
        .filter((existing) => existing.revision < entry.revision)
        .sort((left, right) => right.revision - left.revision)[0];
      const entries = earlier ? [earlier, entry] : [entry];
      io.write(
        JSON.stringify(GatewayDefinitionsFileSchema.parse({ version: 1, entries }), null, 2),
      );
      return true;
    },
  };
}
