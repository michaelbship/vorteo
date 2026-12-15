import { createHash } from "node:crypto";
import { z } from "zod";
import type { SettingsBackup } from "./service.js";
import {
  InstallationAccountOrderMovesSchema,
  type InstallationAccountOrderMoves,
  type InstallationSettings,
  type InstallationSettingsSnapshot,
} from "@getpaseo/protocol/installation-settings";

/**
 * COMPAT(accountOrderMoves): added 2026-12-10. A coordinator from before the setting parses
 * `state.json` (and its backups) strictly and refuses to start with an unknown settings key. So
 * `state.json` never holds `accountOrderMoves`: the journal moves it into
 * `account-order-moves.json` beside it on every write and puts it back on read, and the settings
 * service never sees the difference. Older coordinators never read that file. Nothing else
 * refers to the setting, so an older release's edits to `state.json` cannot make it stale; after
 * a rollback and a later upgrade the owner's last choice comes back.
 */
export const ACCOUNT_ORDER_MOVES_SETTINGS_FILE = "account-order-moves.json";

const HeldValuesSchema = z.strictObject({
  /** The canonical settings' value; null while there are none or they carry no value. */
  settings: InstallationAccountOrderMovesSchema.nullable(),
  /** Each conflict candidate's value, by environment. */
  candidates: z.record(z.string().min(1), InstallationAccountOrderMovesSchema),
});
type HeldValues = z.infer<typeof HeldValuesSchema>;

const HeldMovesSchema = HeldValuesSchema.extend({
  version: z.literal(1),
  /**
   * SHA-256 of the exact `state.json` text these values were written with. The file is written
   * first; until `committed` is set, the values hold only if `state.json` is that text.
   */
  stateDigest: z
    .string()
    .regex(/^[0-9a-f]{64}$/u)
    .optional(),
  /** Set once `state.json` was written; later edits by an older coordinator keep the values. */
  committed: z.boolean().optional(),
  /** The values that held before this write. */
  previous: HeldValuesSchema.optional(),
}).strict();
export type HeldAccountOrderMoves = z.infer<typeof HeldMovesSchema>;

export const NO_HELD_MOVES: HeldAccountOrderMoves = { version: 1, settings: null, candidates: {} };

function without(settings: InstallationSettings): {
  rest: InstallationSettings;
  moves: InstallationAccountOrderMoves | null;
} {
  const { accountOrderMoves, ...rest } = settings;
  return { rest, moves: accountOrderMoves ?? null };
}

export function accountOrderStateDigest(stateText: string): string {
  return createHash("sha256").update(stateText).digest("hex");
}

/**
 * The values that belong to `state.json` as it is now. A committed write, or one whose
 * `state.json` text is exactly what it was written with, holds; any other uncommitted write
 * belongs to a save that never reached `state.json`, even when an older coordinator has since
 * reused its revision, so its previous values hold. A file from before this marking is current.
 */
export function committedAccountOrderMoves(
  held: HeldAccountOrderMoves,
  stateText: string,
): HeldAccountOrderMoves {
  if (held.stateDigest === undefined || held.committed === true) return held;
  if (held.stateDigest === accountOrderStateDigest(stateText)) return held;
  return { version: 1, ...(held.previous ?? { settings: null, candidates: {} }) };
}

/**
 * `state.json`'s snapshot without the setting, and the setting to keep beside it, with the
 * committed values as its previous ones. The journal adds the digest and the commit mark.
 */
export function splitAccountOrderMoves(
  snapshot: InstallationSettingsSnapshot,
  committed: HeldAccountOrderMoves = NO_HELD_MOVES,
): {
  state: InstallationSettingsSnapshot;
  held: HeldAccountOrderMoves;
} {
  const previous: HeldValues = { settings: committed.settings, candidates: committed.candidates };
  const held: HeldAccountOrderMoves = {
    version: 1,
    settings: null,
    candidates: {},
    previous,
  };
  const state = structuredClone(snapshot);
  if (state.settings) {
    const { rest, moves } = without(state.settings);
    state.settings = rest;
    held.settings = moves;
  }
  if (state.conflicts) {
    for (const [environment, candidate] of Object.entries(state.conflicts.candidates)) {
      const { rest, moves } = without(candidate);
      state.conflicts.candidates[environment] = rest;
      if (moves) held.candidates[environment] = moves;
    }
  }
  return { state, held };
}

/** Puts the kept setting back into a snapshot read from `state.json`. */
export function mergeAccountOrderMoves(
  snapshot: InstallationSettingsSnapshot,
  held: HeldAccountOrderMoves,
): InstallationSettingsSnapshot {
  const merged = structuredClone(snapshot);
  if (merged.settings && held.settings) merged.settings.accountOrderMoves = held.settings;
  if (merged.conflicts) {
    for (const [environment, moves] of Object.entries(held.candidates)) {
      const candidate = merged.conflicts.candidates[environment];
      if (candidate) candidate.accountOrderMoves = moves;
    }
  }
  return merged;
}

export function holdsAccountOrderMoves(held: HeldAccountOrderMoves): boolean {
  return held.settings !== null || Object.keys(held.candidates).length > 0;
}

/** The kept setting, or none when the file is missing or unreadable. */
export function parseHeldAccountOrderMoves(text: string | null): HeldAccountOrderMoves {
  if (text === null) return NO_HELD_MOVES;
  try {
    const parsed = HeldMovesSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : NO_HELD_MOVES;
  } catch {
    return NO_HELD_MOVES;
  }
}

/** A backup as an older coordinator can read it: no setting anywhere in it. */
export function withoutAccountOrderMoves(backup: SettingsBackup): SettingsBackup {
  const observations = Object.fromEntries(
    Object.entries(backup.observations).map(([environment, settings]) => {
      const { accountOrderMoves: _dropped, ...rest } = settings;
      return [environment, rest];
    }),
  );
  return { ...backup, previous: splitAccountOrderMoves(backup.previous).state, observations };
}
