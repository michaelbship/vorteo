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

const HeldMovesSchema = z.strictObject({
  version: z.literal(1),
  /** The canonical settings' value; null while there are none or they carry no value. */
  settings: InstallationAccountOrderMovesSchema.nullable(),
  /** Each conflict candidate's value, by environment. */
  candidates: z.record(z.string().min(1), InstallationAccountOrderMovesSchema),
});
export type HeldAccountOrderMoves = z.infer<typeof HeldMovesSchema>;

export const NO_HELD_MOVES: HeldAccountOrderMoves = { version: 1, settings: null, candidates: {} };

function without(settings: InstallationSettings): {
  rest: InstallationSettings;
  moves: InstallationAccountOrderMoves | null;
} {
  const { accountOrderMoves, ...rest } = settings;
  return { rest, moves: accountOrderMoves ?? null };
}

/** `state.json`'s snapshot without the setting, and the setting to keep beside it. */
export function splitAccountOrderMoves(snapshot: InstallationSettingsSnapshot): {
  state: InstallationSettingsSnapshot;
  held: HeldAccountOrderMoves;
} {
  const held: HeldAccountOrderMoves = { version: 1, settings: null, candidates: {} };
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
