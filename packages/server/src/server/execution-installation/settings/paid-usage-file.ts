import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { SettingsBackup } from "./service.js";
import {
  InstallationPaidUsageSchema,
  type InstallationPaidUsage,
  type InstallationSettings,
  type InstallationSettingsSnapshot,
} from "@getpaseo/protocol/installation-settings";

/**
 * COMPAT(paidUsage): added 2026-12-11. A coordinator from before the setting parses `state.json`
 * (and its backups) strictly and refuses to start with an unknown settings key. So `state.json`
 * never holds `paidUsage`: the journal moves it into `paid-usage.json` beside it on every write
 * and puts it back on read, and the settings service never sees the difference. Older
 * coordinators never read that file, so after a rollback and a later upgrade the owner's last
 * choice comes back. (The same pattern as `account-order-moves.json`.)
 */
export const PAID_USAGE_SETTINGS_FILE = "paid-usage.json";

const HeldPaidUsageValuesSchema = z.strictObject({
  /** The canonical settings' value; null while there are none or they carry no value. */
  settings: InstallationPaidUsageSchema.nullable(),
  /** Each conflict candidate's value, by environment. */
  candidates: z.record(z.string().min(1), InstallationPaidUsageSchema),
});
type HeldPaidUsageValues = z.infer<typeof HeldPaidUsageValuesSchema>;

const HeldPaidUsageSchema = HeldPaidUsageValuesSchema.extend({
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
  previous: HeldPaidUsageValuesSchema.optional(),
}).strict();
export type HeldPaidUsage = z.infer<typeof HeldPaidUsageSchema>;

export const NO_HELD_PAID_USAGE: HeldPaidUsage = { version: 1, settings: null, candidates: {} };

function without(settings: InstallationSettings): {
  rest: InstallationSettings;
  paid: InstallationPaidUsage | null;
} {
  const { paidUsage, ...rest } = settings;
  return { rest, paid: paidUsage ?? null };
}

export function paidUsageStateDigest(stateText: string): string {
  return createHash("sha256").update(stateText).digest("hex");
}

/**
 * The values that belong to `state.json` as it is now. A committed write, or one whose
 * `state.json` text is exactly what it was written with, holds; any other uncommitted write
 * belongs to a save that never reached `state.json`, so its previous values hold. A file from
 * before this marking is current.
 */
export function committedPaidUsage(held: HeldPaidUsage, stateText: string): HeldPaidUsage {
  if (held.stateDigest === undefined || held.committed === true) return held;
  if (held.stateDigest === paidUsageStateDigest(stateText)) return held;
  return { version: 1, ...(held.previous ?? { settings: null, candidates: {} }) };
}

/**
 * `state.json`'s snapshot without the setting, and the setting to keep beside it, with the
 * committed values as its previous ones. The journal adds the digest and the commit mark.
 */
export function splitPaidUsage(
  snapshot: InstallationSettingsSnapshot,
  committed: HeldPaidUsage = NO_HELD_PAID_USAGE,
): {
  state: InstallationSettingsSnapshot;
  held: HeldPaidUsage;
} {
  const previous: HeldPaidUsageValues = {
    settings: committed.settings,
    candidates: committed.candidates,
  };
  const held: HeldPaidUsage = { version: 1, settings: null, candidates: {}, previous };
  const state = structuredClone(snapshot);
  if (state.settings) {
    const { rest, paid } = without(state.settings);
    state.settings = rest;
    held.settings = paid;
  }
  if (state.conflicts) {
    for (const [environment, candidate] of Object.entries(state.conflicts.candidates)) {
      const { rest, paid } = without(candidate);
      state.conflicts.candidates[environment] = rest;
      if (paid) held.candidates[environment] = paid;
    }
  }
  return { state, held };
}

/**
 * Enforces the latched Wait value on any settings or conflict candidates that do not already carry
 * an explicit `paidUsage` choice, preventing in-memory fallback to `UNSET_PAID_USAGE` while
 * `paid-usage.json` is unreadable.
 */
export function applyLatchedPaidUsage(
  snapshot: InstallationSettingsSnapshot,
): InstallationSettingsSnapshot {
  const latched = structuredClone(snapshot);
  if (latched.settings && latched.settings.paidUsage === undefined) {
    latched.settings.paidUsage = structuredClone(LATCHED_PAID_USAGE.settings!);
  }
  if (latched.conflicts) {
    for (const candidate of Object.values(latched.conflicts.candidates)) {
      if (candidate.paidUsage === undefined) {
        candidate.paidUsage = structuredClone(LATCHED_PAID_USAGE.settings!);
      }
    }
  }
  return latched;
}

/** Puts the kept setting back into a snapshot read from `state.json`. */
export function mergePaidUsage(
  snapshot: InstallationSettingsSnapshot,
  held: HeldPaidUsage,
  options?: { latched?: boolean },
): InstallationSettingsSnapshot {
  const merged = structuredClone(snapshot);
  if (merged.settings && held.settings) merged.settings.paidUsage = held.settings;
  if (merged.conflicts) {
    for (const [environment, paid] of Object.entries(held.candidates)) {
      const candidate = merged.conflicts.candidates[environment];
      if (candidate) candidate.paidUsage = paid;
    }
  }
  return options?.latched ? applyLatchedPaidUsage(merged) : merged;
}

export function holdsPaidUsage(held: HeldPaidUsage): boolean {
  return held.settings !== null || Object.keys(held.candidates).length > 0;
}

/**
 * The kept setting; none when the file is missing (a fresh install or an upgrade, where the
 * default applies); "unreadable" when it exists but cannot be read (damaged, or written by a later
 * version), which must never fall back to the default (see LATCHED_PAID_USAGE).
 */
export function parseHeldPaidUsage(text: string | null): HeldPaidUsage | "unreadable" {
  if (text === null) return NO_HELD_PAID_USAGE;
  try {
    const parsed = HeldPaidUsageSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : "unreadable";
  } catch {
    return "unreadable";
  }
}

/**
 * What the coordinator holds while its paid-usage.json is unreadable: Wait, so nothing goes past
 * a plan by itself. The file is kept as it is until the owner saves another choice.
 */
export const LATCHED_PAID_USAGE: HeldPaidUsage = {
  version: 1,
  settings: { mode: "wait", accounts: {} },
  candidates: {},
};

/** True when a write would only store the latched Wait again (the owner chose nothing new). */
export function onlyLatchedPaidUsage(held: HeldPaidUsage): boolean {
  const settingsOk =
    held.settings === null || isDeepStrictEqual(held.settings, LATCHED_PAID_USAGE.settings);
  const candidatesOk = Object.values(held.candidates).every((candidate) =>
    isDeepStrictEqual(candidate, LATCHED_PAID_USAGE.settings),
  );
  return settingsOk && candidatesOk;
}

/** A backup as an older coordinator can read it: no setting anywhere in it. */
export function withoutPaidUsage(backup: SettingsBackup): SettingsBackup {
  const observations = Object.fromEntries(
    Object.entries(backup.observations).map(([environment, settings]) => {
      const { paidUsage: _dropped, ...rest } = settings;
      return [environment, rest];
    }),
  );
  return { ...backup, previous: splitPaidUsage(backup.previous).state, observations };
}
