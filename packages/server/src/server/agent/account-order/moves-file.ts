import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  InstallationAccountOrderMovesSchema,
  UNSET_ACCOUNT_ORDER_MOVES,
  type InstallationAccountOrderMoves,
} from "@getpaseo/protocol/installation-settings";
import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import { writePrivateFileAtomicSync } from "../../private-files.js";

/**
 * COMPAT(accountOrderMoves): added 2026-12-10. The daemon's copy of the shared "Move in order"
 * setting lives beside config.json, never inside it: a daemon from before the setting validates
 * config.json strictly and would refuse to start with an unknown key. It never reads this file,
 * so a rollback needs no preparation, and the coordinator projects the setting again after an
 * upgrade.
 */
export const ACCOUNT_ORDER_MOVES_FILE = "account-order-moves.json";

/** The stored setting, or off when there is none or it cannot be read. */
export async function readAccountOrderMovesFile(
  paseoHome: string,
): Promise<InstallationAccountOrderMoves> {
  try {
    const parsed = InstallationAccountOrderMovesSchema.safeParse(
      JSON.parse(await readFile(path.join(paseoHome, ACCOUNT_ORDER_MOVES_FILE), "utf8")),
    );
    if (parsed.success) return parsed.data;
  } catch {
    // Missing or unreadable: moves stay off until the coordinator projects the setting.
  }
  return { ...UNSET_ACCOUNT_ORDER_MOVES };
}

/** Written synchronously inside the config store's write, before the live config changes. */
export function writeAccountOrderMovesFile(
  paseoHome: string,
  moves: InstallationAccountOrderMoves,
): void {
  const valid = InstallationAccountOrderMovesSchema.parse(moves);
  writePrivateFileAtomicSync(
    path.join(paseoHome, ACCOUNT_ORDER_MOVES_FILE),
    `${JSON.stringify({ enabled: valid.enabled, afterLast: valid.afterLast }, null, 2)}\n`,
  );
}

/**
 * The setting a daemon starts with. A daemon under a coordinator starts with moves off and moves
 * threads only once the coordinator has projected the setting again in this run, together with
 * the order: config.json and this file are written one after the other, and a stop between the
 * two must never let the new order run under the old switch, or the reverse. A daemon without a
 * coordinator keeps its saved value.
 */
export function startupAccountOrderMoves(
  saved: InstallationAccountOrderMoves,
  managedByCoordinator: boolean,
): InstallationAccountOrderMoves {
  return managedByCoordinator ? { ...saved, enabled: false } : saved;
}

/** The saved setting as this daemon starts with it; see `startupAccountOrderMoves`. */
export async function readStartupAccountOrderMoves(
  paseoHome: string,
  config: Pick<MutableDaemonConfig, "sharedProviderPreferences">,
): Promise<InstallationAccountOrderMoves> {
  return startupAccountOrderMoves(
    await readAccountOrderMovesFile(paseoHome),
    Boolean(config.sharedProviderPreferences?.installation),
  );
}
